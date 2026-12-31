#!/usr/bin/env python3
"""Persistent async Edge-TTS synthesis daemon for EchoLab.

Eliminates per-click Python process cold-starts (~150-500ms) AND IPv6 blackhole
timeouts (~4-10s on dual-stack networks) by keeping a single asyncio event loop
with an IPv4-first aiohttp.TCPConnector + DNS cache (with automatic fallback to
dual-stack if an IPv6-only network is encountered).

Protocol:
  - Binds to 127.0.0.1 on an ephemeral port (port 0) and prints a single JSON
    readiness line to stdout: {"ok": true, "port": <int>}
  - GET  /health     -> {"ok": true}
  - POST /synthesize -> JSON {text, voice, rate, proxy?} -> raw audio/mpeg bytes
"""
from __future__ import annotations

import asyncio
import json
import os
import signal
import socket
import ssl
import sys
from typing import Optional

import aiohttp
from aiohttp import web
import edge_tts


class EdgeTtsEngine:
    def __init__(self) -> None:
        self._ipv4_connector: Optional[aiohttp.TCPConnector] = None
        self._any_connector: Optional[aiohttp.TCPConnector] = None
        self._ssl_ctx: Optional[ssl.SSLContext] = None

    def _get_ssl_ctx(self) -> ssl.SSLContext:
        if self._ssl_ctx is None:
            self._ssl_ctx = ssl.create_default_context()
        return self._ssl_ctx

    def _get_connector(self, ipv4_only: bool) -> aiohttp.TCPConnector:
        # force_close=True is critical for WebSocket upgrades in aiohttp so
        # upgraded/closed WS transports are never returned to a keep-alive pool,
        # while ttl_dns_cache=600 keeps DNS resolution cached in memory (0ms).
        if ipv4_only:
            if self._ipv4_connector is None or self._ipv4_connector.closed:
                self._ipv4_connector = aiohttp.TCPConnector(
                    family=socket.AF_INET,
                    ttl_dns_cache=600,
                    force_close=True,
                    limit=16,
                )
            return self._ipv4_connector
        if self._any_connector is None or self._any_connector.closed:
            self._any_connector = aiohttp.TCPConnector(
                family=socket.AF_UNSPEC,
                ttl_dns_cache=600,
                force_close=True,
                limit=16,
            )
        return self._any_connector

    async def close(self) -> None:
        for conn in (self._ipv4_connector, self._any_connector):
            if conn is not None and not conn.closed:
                await conn.close()

    async def _run_once(
        self,
        text: str,
        voice: str,
        rate: str,
        proxy: Optional[str],
        ipv4_only: bool,
    ) -> bytes:
        connector = self._get_connector(ipv4_only=ipv4_only)
        kwargs = {
            "text": text,
            "voice": voice,
            "rate": rate,
            "connector": connector,
            "connect_timeout": 5,
            "receive_timeout": 12,
        }
        if proxy:
            kwargs["proxy"] = proxy
        comm = edge_tts.Communicate(**kwargs)
        chunks: list[bytes] = []
        async for chunk in comm.stream():
            if chunk.get("type") == "audio" and chunk.get("data"):
                chunks.append(chunk["data"])
        return b"".join(chunks)

    async def synthesize(
        self,
        text: str,
        voice: str,
        rate: str,
        proxy: Optional[str] = None,
    ) -> bytes:
        # IPv4-first eliminates 4-10s IPv6 Happy-Eyeballs stall on dual-stack ISPs;
        # transparently falls back to AF_UNSPEC if the host is IPv6-only.
        try:
            audio = await self._run_once(text, voice, rate, proxy, ipv4_only=True)
            if len(audio) > 256:
                return audio
        except Exception:
            pass
        audio = await self._run_once(text, voice, rate, proxy, ipv4_only=False)
        if len(audio) <= 256:
            raise RuntimeError("Empty audio received from Edge TTS")
        return audio


async def run_server() -> None:
    engine = EdgeTtsEngine()

    async def handle_health(_request: web.Request) -> web.Response:
        return web.json_response({"ok": True})

    async def handle_synthesize(request: web.Request) -> web.Response:
        try:
            body = await request.json()
        except Exception:
            return web.json_response({"ok": False, "error": "Invalid JSON body"}, status=400)

        text = " ".join(str(body.get("text") or "").split()).strip()
        if not text or len(text) > 1000:
            return web.json_response(
                {"ok": False, "error": "Text must be 1..1000 chars"},
                status=400,
            )

        voice = str(body.get("voice") or "en-US-AndrewNeural").strip()
        rate = str(body.get("rate") or "+0%").strip()
        proxy = str(body.get("proxy") or "").strip() or None

        try:
            mp3 = await engine.synthesize(text=text, voice=voice, rate=rate, proxy=proxy)
            return web.Response(body=mp3, content_type="audio/mpeg")
        except Exception as exc:
            return web.json_response({"ok": False, "error": str(exc)}, status=502)

    app = web.Application(client_max_size=256 * 1024)
    app.router.add_get("/health", handle_health)
    app.router.add_post("/synthesize", handle_synthesize)

    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    site = web.TCPSite(runner, host="127.0.0.1", port=0)
    await site.start()

    # Extract OS-assigned ephemeral loopback port
    sockets = site._server.sockets if site._server else []
    if not sockets:
        raise RuntimeError("Failed to bind loopback socket")
    port = int(sockets[0].getsockname()[1])

    sys.stdout.write(json.dumps({"ok": True, "port": port}) + "\n")
    sys.stdout.flush()

    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop_event.set)
        except NotImplementedError:
            pass

    # Also watch stdin EOF so daemon exits cleanly if parent Vite process dies
    async def watch_stdin() -> None:
        try:
            await loop.run_in_executor(None, sys.stdin.read)
        except Exception:
            pass
        stop_event.set()

    watcher = asyncio.create_task(watch_stdin())
    await stop_event.wait()
    watcher.cancel()
    await runner.cleanup()
    await engine.close()


if __name__ == "__main__":
    os.environ.setdefault("PYTHONUNBUFFERED", "1")
    asyncio.run(run_server())
