#!/usr/bin/env python3
from __future__ import annotations

"""Auto-import a YouTube video by URL or 11-char ID into EchoLab Shadowing Studio.

Given ONLY a YouTube URL or 11-char video ID, automatically:
1. Fetches YouTube oEmbed metadata (works without cookies).
2. If it's a Lex Fridman Podcast episode, discovers and fetches the official
   human-edited, chapter-indexed transcript from lexfridman.com (zero bot checks!).
3. Otherwise downloads English subtitles via yt-dlp (with auto-detected Node/Bun
   JS runtime, optional proxy, optional cookies.txt or browser cookies) or
   youtube-transcript-api fallback.
4. Auto-infers accent & topic tags, splits into ~N-second slices, indexes idioms
   & phrasal verbs, saves `public/data/<id>.json` and updates `public/data/videos.json`.
"""
import argparse
import collections
import html
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
STUDIO_DIR = os.path.normpath(os.path.join(SCRIPT_DIR, ".."))
DATA_DIR = os.path.join(STUDIO_DIR, "public", "data")

sys.path.insert(0, SCRIPT_DIR)
from build_dataset import (  # noqa: E402
    EXPRESSION_LEXICON,
    clean_text,
    sec_to_ts,
    split_into_sentences,
    ts_to_sec,
)
from catalog_store import update_catalog_locked, upsert_video_and_dataset  # noqa: E402


def extract_video_id(raw: str) -> str:
    s = raw.strip()
    if re.fullmatch(r"[A-Za-z0-9_-]{11}", s):
        return s
    for pat in [
        r"[?&]v=([A-Za-z0-9_-]{11})",
        r"youtu\.be/([A-Za-z0-9_-]{11})",
        r"/(?:embed|shorts)/([A-Za-z0-9_-]{11})",
    ]:
        m = re.search(pat, s)
        if m:
            return m.group(1)
    raise ValueError(f"无法识别有效的 YouTube 视频链接或 ID: {raw}")


def load_metadata_rules() -> dict:
    rules_path = os.path.join(STUDIO_DIR, "lexicon", "metadata-rules.json")
    try:
        with open(rules_path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {
            "defaultAccent": "US / International English",
            "defaultTag": "Podcast & Talk",
            "accentRules": [],
            "topicRules": [],
        }


def infer_accent(title: str, channel: str, desc: str) -> str:
    rules = load_metadata_rules()
    blob = f" {title} {channel} {desc} ".lower()
    for rule in rules.get("accentRules", []):
        kws = rule.get("keywords", [])
        if any(str(k).lower() in blob for k in kws):
            return str(rule.get("label") or rules.get("defaultAccent", "US / International English"))
    return str(rules.get("defaultAccent", "US / International English"))


def infer_tags(
    title: str, channel: str, raw_tags: list[str], categories: list[str] | None = None
) -> list[str]:
    rules = load_metadata_rules()
    blob = f"{title} {channel} {' '.join(raw_tags)} {' '.join(categories or [])}".lower()
    matched: list[str] = []
    for rule in rules.get("topicRules", []):
        tag = str(rule.get("tag") or "").strip()
        kws = rule.get("keywords", [])
        if tag and any(str(k).lower() in blob for k in kws):
            if tag not in matched:
                matched.append(tag)
        if len(matched) >= 4:
            break

    # Supplement from YouTube native categories / clean short raw_tags when rule matches are sparse
    if len(matched) < 3:
        for cat in (categories or []) + raw_tags:
            cleaned = re.sub(r"\s+", " ", str(cat or "")).strip()
            if 2 <= len(cleaned) <= 24 and cleaned.lower() not in {m.lower() for m in matched}:
                if cleaned.lower() not in {"people & blogs", "entertainment", "howto & style"}:
                    matched.append(cleaned)
            if len(matched) >= 4:
                break

    if not matched:
        matched = [str(rules.get("defaultTag", "Podcast & Talk"))]
    return matched[:4]


def infer_metadata_with_llm(
    title: str,
    speakers: str,
    desc: str,
    sample_sentences: list[str],
    ai_base_url: str,
    ai_model: str,
    ai_api_key: str,
) -> dict | None:
    """Use configured local Ollama or OpenAI-compatible LLM to infer accurate speakers, accent, and topic tags."""
    if not ai_base_url or not ai_model:
        return None
    base = ai_base_url.strip().rstrip("/")
    is_ollama = bool(re.search(r"127\.0\.0\.1:11434|localhost:11434", base, re.I))
    is_thinking = bool(re.search(r"qwen3|deepseek-r1|qwq", ai_model, re.I))

    excerpt = " ".join(sample_sentences[:8])[:900]
    prompt = (
        f"Title: {title}\n"
        f"Channel / Speaker hint: {speakers}\n"
        f"Description: {desc[:300]}\n"
        f"Transcript sample: {excerpt}\n\n"
        "Return ONLY a JSON object with keys:\n"
        '{\n'
        '  "speakers": "clean comma-separated speaker names",\n'
        '  "accent": "concise English accent label, e.g. US English, British English, Indian English, Australian English, EU / US English",\n'
        '  "tags": ["3 to 4 concise topic tags in English (1-3 words each) covering the real domain of this video"]\n'
        '}'
    )
    messages = [
        {"role": "system", "content": "You classify audio/video transcripts accurately. Reply ONLY with valid JSON."},
        {"role": "user", "content": prompt},
    ]

    try:
        if is_ollama and is_thinking:
            url = re.sub(r"/v1$", "", base, flags=re.I) + "/api/chat"
            payload = {
                "model": ai_model,
                "messages": messages,
                "stream": False,
                "think": False,
                "format": "json",
                "options": {"temperature": 0.1},
            }
            headers = {"Content-Type": "application/json"}
        else:
            url = f"{base}/chat/completions"
            payload = {
                "model": ai_model,
                "messages": messages,
                "temperature": 0.1,
                "stream": False,
                "response_format": {"type": "json_object"},
            }
            headers = {"Content-Type": "application/json"}
            if ai_api_key:
                headers["Authorization"] = f"Bearer {ai_api_key.strip()}"

        req = urllib.request.Request(
            url, data=json.dumps(payload).encode("utf-8"), headers=headers, method="POST"
        )
        with urllib.request.urlopen(req, timeout=25) as resp:
            raw_json = json.loads(resp.read().decode("utf-8", errors="ignore"))

        if is_ollama and is_thinking:
            content = (raw_json.get("message") or {}).get("content") or ""
        else:
            choices = raw_json.get("choices") or []
            content = ((choices[0].get("message") or {}).get("content") or "") if choices else ""

        content = re.sub(r"<think>[\s\S]*?</think>", "", content, flags=re.I).strip()
        m = re.search(r"\{[\s\S]*\}", content)
        if not m:
            return None
        parsed = json.loads(m.group(0))
        if not isinstance(parsed, dict):
            return None
        return parsed
    except Exception:
        return None


def http_get(url: str, proxy: str | None, timeout: int = 15) -> str:
    handlers = []
    if proxy:
        handlers.append(urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
    opener = urllib.request.build_opener(*handlers)
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"})
    with opener.open(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="ignore")


def fetch_oembed(vid: str, proxy: str | None) -> dict:
    url = f"https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v={vid}&format=json"
    return json.loads(http_get(url, proxy, timeout=10))


def discover_lex_transcript_html(vid: str, title: str, proxy: str | None) -> str | None:
    """Find and VERIFY the official lexfridman.com/*-transcript HTML containing `vid`."""
    candidates: list[str] = []

    def add_candidates(urls: list[str]) -> None:
        for u in urls:
            clean = u.rstrip("/")
            if clean not in candidates:
                candidates.append(clean)

    # 1. Search podcast index around exact video ID (prefer URLs AFTER vid in the same card)
    try:
        index_html = http_get("https://lexfridman.com/podcast", proxy, timeout=15)
        pos = index_html.find(vid)
        if pos != -1:
            after = index_html[pos:pos + 2000]
            before = index_html[max(0, pos - 1200):pos]
            add_candidates(re.findall(r"https://lexfridman\.com/[a-z0-9-]+-transcript/?", after, re.I))
            add_candidates(re.findall(r"https://lexfridman\.com/[a-z0-9-]+-transcript/?", before, re.I))
    except Exception:
        pass

    # 2. Search WordPress sitemap scored by title keywords (e.g. "dhh", "boris")
    try:
        sitemap = http_get("https://lexfridman.com/page-sitemap.xml", proxy, timeout=15)
        all_urls = re.findall(r"https://lexfridman\.com/[a-z0-9-]+-transcript/?", sitemap, re.I)
        title_tokens = [
            w for w in re.findall(r"[a-z0-9]{2,}", title.lower())
            if w not in {"lex", "fridman", "podcast", "and", "the", "future", "with", "of", "on", "in"}
        ]
        scored = []
        for u in all_urls:
            slug = u.lower()
            score = sum(1 for t in title_tokens if t in slug)
            if score > 0:
                scored.append((score, u))
        scored.sort(reverse=True)
        add_candidates([u for _, u in scored[:8]])
    except Exception:
        pass

    # 3. Strict verification: ONLY accept a transcript page that actually embeds `vid`
    for u in candidates[:10]:
        try:
            page = http_get(u, proxy, timeout=15)
            if vid in page:
                return page
        except Exception:
            continue

    return None


def parse_lex_transcript_html(raw: str) -> tuple[list[dict], list[str]]:
    token_re = re.compile(
        r'<h2[^>]*>.*?<span[^>]*>(.*?)</span>.*?</h2>'
        r'|<div class="ts-segment">\s*'
        r'<span class="ts-name">(.*?)</span>\s*'
        r'<span class="ts-timestamp"><a href="([^"]+)">\(([^)]+)\)</a>\s*</span>\s*'
        r'<span class="ts-text">(.*?)</span>\s*</div>',
        re.S,
    )

    raw_items = []
    speakers_order = []
    cur_chapter = "Introduction"
    for m in token_re.finditer(raw):
        if m.group(1) is not None:
            cur_chapter = clean_text(m.group(1))
        else:
            spk = clean_text(m.group(2))
            if spk and spk not in speakers_order:
                speakers_order.append(spk)
            raw_items.append({
                "chapter": cur_chapter,
                "speaker": spk,
                "start": ts_to_sec(clean_text(m.group(4))),
                "text": clean_text(m.group(5)),
            })

    segments = []
    seg_id = 0
    for idx, item in enumerate(raw_items):
        nxt_start = raw_items[idx + 1]["start"] if idx + 1 < len(raw_items) else item["start"] + 25
        end = max(item["start"] + 2, nxt_start)
        for s_start, s_end, s_text in split_into_sentences(item["text"], item["start"], end):
            segments.append({
                "id": f"s{seg_id:04d}",
                "chapter": item["chapter"],
                "speaker": item["speaker"],
                "start": s_start,
                "end": s_end,
                "ts": sec_to_ts(s_start),
                "text": s_text,
                "expressions": [],
            })
            seg_id += 1
    return segments, speakers_order


def parse_vtt_file(path: str, speaker: str, chapters: list[dict]) -> list[dict]:
    with open(path, encoding="utf-8", errors="ignore") as f:
        raw = f.read().replace("\r\n", "\n")
    blocks = re.split(r"\n{2,}", raw)
    cues = []

    def to_sec(t: str) -> float:
        t = t.strip().replace(",", ".")
        parts = t.split(":")
        try:
            if len(parts) == 3:
                val = int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])
            elif len(parts) == 2:
                val = int(parts[0]) * 60 + float(parts[1])
            else:
                val = float(parts[0])
            return round(max(0.0, val), 3)
        except ValueError:
            return 0.0

    for b in blocks:
        lines = [l.strip() for l in b.split("\n") if l.strip()]
        t_idx = next((i for i, l in enumerate(lines) if "-->" in l), -1)
        if t_idx == -1:
            continue
        start_s, end_s = [p.strip().split(" ")[0] for p in lines[t_idx].split("-->")[:2]]
        start = to_sec(start_s)
        raw_end = to_sec(end_s)
        end = round(max(start + 0.1, raw_end), 3)
        body = " ".join(lines[t_idx + 1:])
        body = html.unescape(html.unescape(body))
        body = re.sub(r"<[^>]+>", " ", body)
        body = re.sub(r"(^|\s)>>+\s*", " ", body)
        body = re.sub(r"\s+", " ", body).strip()
        if not body:
            continue
        # Only merge identical/rolling auto-caption cues when temporally adjacent (gap <= 1.5s)
        if (
            cues
            and (start - cues[-1]["end"]) <= 1.5
            and (cues[-1]["text"] == body or body.startswith(cues[-1]["text"]))
        ):
            cues[-1]["text"] = body
            cues[-1]["end"] = max(cues[-1]["end"], end)
            continue
        cues.append({"start": start, "end": end, "text": body})

    merged = []
    for c in cues:
        if (
            merged
            and (c["start"] - merged[-1]["end"]) <= 1.5
            and (c["start"] - merged[-1]["start"]) <= 11
            and len(merged[-1]["text"]) < 120
            and not re.search(r"[.!?]$", merged[-1]["text"])
        ):
            prev = merged[-1]["text"]
            if c["text"] not in prev:
                merged[-1]["text"] = f"{prev} {c['text']}".strip()
            merged[-1]["end"] = max(merged[-1]["end"], c["end"])
        else:
            merged.append(dict(c))

    def chapter_for(sec: float) -> str:
        if not chapters:
            return "Main Talk"
        cur = chapters[0].get("title", "Main Talk")
        for ch in chapters:
            if sec >= float(ch.get("start_time", 0)):
                cur = ch.get("title", cur)
        return cur

    segments = []
    seg_idx = 0
    for item in merged:
        chap = chapter_for(item["start"])
        for s_start, s_end, s_text in split_into_sentences(item["text"], item["start"], item["end"]):
            segments.append({
                "id": f"s{seg_idx:04d}",
                "chapter": chap,
                "speaker": speaker,
                "start": s_start,
                "end": s_end,
                "ts": sec_to_ts(s_start),
                "text": s_text,
                "expressions": [],
            })
            seg_idx += 1
    return segments


def detect_js_runtime() -> str | None:
    for name, candidates in [
        ("node", ["/opt/homebrew/bin/node", "/usr/local/bin/node"]),
        ("bun", [os.path.expanduser("~/.bun/bin/bun"), "/opt/homebrew/bin/bun"]),
        ("deno", [os.path.expanduser("~/.deno/bin/deno"), "/opt/homebrew/bin/deno"]),
    ]:
        found = shutil.which(name) or next((c for c in candidates if os.path.exists(c)), None)
        if found:
            return f"{name}:{found}"
    return None


def is_auth_required_error(text: str) -> bool:
    low = (text or "").lower()
    return any(
        needle in low
        for needle in (
            "sign in to confirm",
            "confirm you're not a bot",
            "confirm you’re not a bot",
            "login_required",
            "use --cookies-from-browser",
            "authentication",
        )
    )


def find_default_cookies_file() -> str | None:
    candidates = [
        os.path.join(STUDIO_DIR, "data", "youtube-cookies.txt"),
        os.path.expanduser("~/.config/echolab/youtube-cookies.txt"),
        os.path.join(STUDIO_DIR, "youtube-cookies.txt"),
        os.path.join(STUDIO_DIR, "cookies.txt"),
        os.path.expanduser("~/Downloads/youtube-cookies.txt"),
        os.path.expanduser("~/Downloads/www.youtube.com_cookies.txt"),
    ]
    for p in candidates:
        if os.path.isfile(p) and os.path.getsize(p) > 32:
            return p
    return None


def detect_installed_browsers() -> list[str]:
    """Detect locally installed desktop browsers whose profile is readable by this process.

    On macOS, TCC Privacy restricts reading Chrome/Edge/Safari cookie directories unless the
    terminal app has Full Disk Access. Filtering by `os.access(..., os.R_OK)` avoids triggering
    misleading `Operation not permitted: Safari/Cookies.binarycookies` errors.
    """
    home = os.path.expanduser("~")
    if sys.platform == "darwin":
        candidates = [
            ("chrome", os.path.join(home, "Library/Application Support/Google/Chrome/Default/Cookies")),
            (
                f"chrome:{os.path.join(home, 'Library/Application Support/Arc/User Data')}",
                os.path.join(home, "Library/Application Support/Arc/User Data/Default/Cookies"),
            ),
            ("edge", os.path.join(home, "Library/Application Support/Microsoft Edge/Default/Cookies")),
            (
                "brave",
                os.path.join(
                    home, "Library/Application Support/BraveSoftware/Brave-Browser/Default/Cookies"
                ),
            ),
            ("firefox", os.path.join(home, "Library/Application Support/Firefox/Profiles")),
            (
                "safari",
                os.path.join(
                    home, "Library/Containers/com.apple.Safari/Data/Library/Cookies/Cookies.binarycookies"
                ),
            ),
        ]
    elif sys.platform.startswith("linux"):
        candidates = [
            ("chrome", os.path.join(home, ".config/google-chrome")),
            ("chromium", os.path.join(home, ".config/chromium")),
            ("brave", os.path.join(home, ".config/BraveSoftware/Brave-Browser")),
            ("edge", os.path.join(home, ".config/microsoft-edge")),
            ("firefox", os.path.join(home, ".mozilla/firefox")),
        ]
    else:
        local = os.environ.get("LOCALAPPDATA", "")
        roaming = os.environ.get("APPDATA", "")
        candidates = [
            ("chrome", os.path.join(local, "Google", "Chrome", "User Data")),
            ("edge", os.path.join(local, "Microsoft", "Edge", "User Data")),
            ("brave", os.path.join(local, "BraveSoftware", "Brave-Browser", "User Data")),
            ("firefox", os.path.join(roaming, "Mozilla", "Firefox", "Profiles")),
        ]
    readable: list[str] = []
    for name, check_path in candidates:
        if check_path and os.path.exists(check_path) and os.access(check_path, os.R_OK):
            readable.append(name)
    return readable


def _invoke_ytdlp_once(
    vid: str,
    tmpdir: str,
    proxy: str | None,
    js_rt: str | None,
    base_cmd: list[str],
    auth_mode: str,
    auth_value: str | None,
) -> tuple[dict, str | None, str]:
    # Clean previous attempt outputs in tmpdir
    for f in os.listdir(tmpdir):
        try:
            os.unlink(os.path.join(tmpdir, f))
        except OSError:
            pass

    url = f"https://www.youtube.com/watch?v={vid}"
    cmd = [
        *base_cmd,
        "--skip-download",
        "--write-info-json",
        "--write-sub",
        "--write-auto-sub",
        "--sub-lang", "en.*,en",
        "--sub-format", "vtt",
        "--output", os.path.join(tmpdir, "%(id)s.%(ext)s"),
    ]
    if js_rt:
        cmd.extend(["--js-runtimes", js_rt, "--remote-components", "ejs:github"])
    if proxy:
        cmd.extend(["--proxy", proxy])
    if auth_mode == "cookies_file" and auth_value:
        cmd.extend(["--cookies", auth_value])
    elif auth_mode == "browser" and auth_value:
        cmd.extend(["--cookies-from-browser", auth_value])
    cmd.append(url)

    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    info_path = os.path.join(tmpdir, f"{vid}.info.json")
    info = {}
    if os.path.exists(info_path):
        with open(info_path, encoding="utf-8") as f:
            info = json.load(f)

    vtts = sorted(
        [os.path.join(tmpdir, f) for f in os.listdir(tmpdir) if f.endswith(".vtt")],
        key=lambda p: (0 if p.endswith(".en.vtt") else 1, len(p)),
    )
    if vtts:
        return info, vtts[0], ""

    raw_err = (proc.stderr or proc.stdout or "").strip()
    err_lines = [l for l in raw_err.splitlines() if "ERROR:" in l]
    tail = err_lines[-1] if err_lines else (raw_err[-240:] if raw_err else "yt-dlp 无法获取该视频字幕")
    return info, None, tail


def run_ytdlp(
    vid: str, tmpdir: str, proxy: str | None, cookies_browser: str | None, cookies_file: str | None
) -> tuple[dict, str | None]:
    js_rt = detect_js_runtime()
    ytdlp_bin = shutil.which("yt-dlp")
    base_cmd = [ytdlp_bin] if ytdlp_bin else ["uvx", "yt-dlp"]

    mode = (cookies_browser or "auto").strip().lower()
    explicit_file = os.path.expanduser(cookies_file) if cookies_file else ""
    if explicit_file and not os.path.isfile(explicit_file):
        explicit_file = ""

    attempts: list[tuple[str, str | None]] = []
    if explicit_file:
        attempts.append(("cookies_file", explicit_file))
    elif mode in ("disabled", "none"):
        attempts.append(("anonymous", None))
    elif mode != "auto":
        attempts.append(("browser", mode))
        attempts.append(("anonymous", None))
    else:
        # Auto self-healing mode (default):
        # 1. Reuse default local cookies file if already present
        # 2. Try clean anonymous fetch first (zero browser access on residential IPs)
        # 3. If YouTube requires sign-in on this IP, automatically reuse logged-in local browser session
        default_file = find_default_cookies_file()
        if default_file:
            attempts.append(("cookies_file", default_file))
        attempts.append(("anonymous", None))
        for b in detect_installed_browsers():
            attempts.append(("browser", b))

    last_err = ""
    auth_err = ""
    last_info: dict = {}
    auth_blocked = False

    for auth_mode, auth_val in attempts:
        try:
            info, vtt_path, err = _invoke_ytdlp_once(
                vid=vid,
                tmpdir=tmpdir,
                proxy=proxy,
                js_rt=js_rt,
                base_cmd=base_cmd,
                auth_mode=auth_mode,
                auth_value=auth_val,
            )
        except subprocess.TimeoutExpired:
            last_err = f"yt-dlp ({auth_mode}) 超时"
            continue

        if vtt_path:
            return info, vtt_path
        if info:
            last_info = info
        if err:
            last_err = err
            if is_auth_required_error(err):
                auth_blocked = True
                if not auth_err:
                    auth_err = err
                continue
            # If video literally has no subtitles even with valid metadata, no need to try other browsers
            if info and not auth_blocked:
                return info, None

    if last_info and not auth_blocked:
        return last_info, None
    # Preserve the real YouTube auth error instead of letting a later OS permission error mask it
    raise RuntimeError(auth_err or last_err or "yt-dlp 无法获取该视频字幕")


def build_and_save(
    vid: str,
    title: str,
    speakers: str,
    desc: str,
    raw_tags: list[str],
    duration_override: int,
    segments: list[dict],
    slice_sec: int,
    recommended_start_slice: int = 0,
    categories: list[str] | None = None,
    ai_base_url: str = "",
    ai_model: str = "",
    ai_api_key: str = "",
) -> tuple[dict, dict]:
    llm_meta = infer_metadata_with_llm(
        title=title,
        speakers=speakers,
        desc=desc,
        sample_sentences=[s.get("text", "") for s in segments[:8]],
        ai_base_url=ai_base_url,
        ai_model=ai_model,
        ai_api_key=ai_api_key,
    )

    if llm_meta and isinstance(llm_meta.get("speakers"), str) and llm_meta["speakers"].strip():
        speakers = llm_meta["speakers"].strip()
    if llm_meta and isinstance(llm_meta.get("accent"), str) and llm_meta["accent"].strip():
        accent = llm_meta["accent"].strip()
    else:
        accent = infer_accent(title, speakers, desc)

    if llm_meta and isinstance(llm_meta.get("tags"), list):
        llm_tags = [str(t).strip() for t in llm_meta["tags"] if str(t).strip()][:4]
        tags = llm_tags if llm_tags else infer_tags(title, speakers, raw_tags, categories)
    else:
        tags = infer_tags(title, speakers, raw_tags, categories)

    expr_stats = collections.OrderedDict()
    compiled = [
        (term, cat, zh, en, re.compile(r"\b" + re.escape(term) + r"\b", re.I))
        for term, cat, zh, en in EXPRESSION_LEXICON
    ]
    for seg in segments:
        found = []
        for term, cat, zh, en, rx in compiled:
            if rx.search(seg["text"]):
                found.append(term)
                if term not in expr_stats:
                    expr_stats[term] = {
                        "term": term, "category": cat, "zh": zh, "en": en, "count": 0, "occurrences": []
                    }
                expr_stats[term]["count"] += 1
                expr_stats[term]["occurrences"].append({
                    "segId": seg["id"], "ts": seg["ts"], "start": seg["start"],
                    "speaker": seg["speaker"], "chapter": seg["chapter"], "text": seg["text"],
                })
        seg["expressions"] = found

    slices = []
    sl_idx = 0
    i = 0
    while i < len(segments):
        chap = segments[i]["chapter"]
        sl_start = segments[i]["start"]
        ids = []
        while i < len(segments) and segments[i]["chapter"] == chap:
            ids.append(segments[i]["id"])
            sl_end = segments[i]["end"]
            i += 1
            if sl_end - sl_start >= max(60, slice_sec - 5) and len(ids) >= 4:
                break
        if (
            slices
            and slices[-1]["chapter"] == chap
            and len(ids) <= 3
            and (segments[i - 1]["end"] - slices[-1]["start"]) <= slice_sec + 60
        ):
            slices[-1]["segmentIds"].extend(ids)
            slices[-1]["end"] = segments[i - 1]["end"]
            slices[-1]["endTs"] = sec_to_ts(slices[-1]["end"])
            slices[-1]["durationSec"] = slices[-1]["end"] - slices[-1]["start"]
        else:
            sl_end = segments[i - 1]["end"]
            slices.append({
                "id": f"slice-{sl_idx:02d}",
                "index": sl_idx,
                "chapter": chap if chap != "Main Talk" else f"Part {sl_idx + 1}",
                "start": sl_start,
                "end": sl_end,
                "startTs": sec_to_ts(sl_start),
                "endTs": sec_to_ts(sl_end),
                "durationSec": max(1, sl_end - sl_start),
                "segmentIds": ids,
            })
            sl_idx += 1

    expressions_list = sorted(expr_stats.values(), key=lambda x: (-x["count"], x["term"]))
    total_dur = int(duration_override or (segments[-1]["end"] if segments else 0))

    dataset = {
        "id": vid,
        "youtubeId": vid,
        "title": title,
        "speakers": speakers,
        "accent": accent,
        "durationSec": total_dur,
        "durationTs": sec_to_ts(total_dur),
        "segmentCount": len(segments),
        "sliceCount": len(slices),
        "expressionCount": len(expressions_list),
        "slices": slices,
        "segments": segments,
        "expressions": expressions_list,
    }
    meta = {
        "id": vid,
        "youtubeId": vid,
        "title": title,
        "speakers": speakers,
        "accent": accent,
        "durationTs": dataset["durationTs"],
        "sliceCount": len(slices),
        "segmentCount": len(segments),
        "expressionCount": len(expressions_list),
        "tags": tags,
        "recommendedStartSlice": recommended_start_slice,
    }

    upsert_video_and_dataset(DATA_DIR, meta, dataset)
    return meta, dataset


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("url_or_id")
    parser.add_argument("--proxy", default="")
    parser.add_argument("--cookies", default="auto")
    parser.add_argument("--cookies-file", default="")
    parser.add_argument("--slice-sec", type=int, default=120)
    parser.add_argument("--ai-base-url", default="")
    parser.add_argument("--ai-model", default="")
    args = parser.parse_args()
    ai_api_key = os.environ.get("ECHOLAB_AI_API_KEY", "").strip()

    vid = extract_video_id(args.url_or_id)
    proxy = args.proxy.strip() or None
    cookies_browser = args.cookies.strip() or "auto"
    cookies_file = args.cookies_file.strip() or None

    # Fast path if already imported
    existing_path = os.path.join(DATA_DIR, f"{vid}.json")
    cat_path = os.path.join(DATA_DIR, "videos.json")
    if os.path.exists(existing_path) and os.path.exists(cat_path):
        ds = json.loads(open(existing_path, encoding="utf-8").read())
        cat = json.loads(open(cat_path, encoding="utf-8").read())
        meta = next((v for v in cat.get("videos", []) if v.get("id") == vid), None)
        if meta:
            print(json.dumps({"ok": True, "cached": True, "meta": meta, "dataset": ds}, ensure_ascii=False))
            return

    # Step 1: Lightweight oEmbed metadata (no cookies required!)
    oembed = {}
    try:
        oembed = fetch_oembed(vid, proxy)
    except Exception:
        oembed = {}

    title = oembed.get("title") or f"YouTube Video {vid}"
    author = oembed.get("author_name") or "Speaker"

    # Step 2: Official Lex Fridman transcript path (zero YouTube bot checks, verified by video ID!)
    if "lex fridman" in author.lower() or "lex fridman" in title.lower():
        raw_html = discover_lex_transcript_html(vid, title, proxy)
        if raw_html:
            try:
                segments, speakers_list = parse_lex_transcript_html(raw_html)
                if segments:
                    speakers_str = ", ".join(speakers_list) if speakers_list else author
                    # Skip Intro chapter if present
                    rec_slice = 0
                    meta, ds = build_and_save(
                        vid=vid,
                        title=title,
                        speakers=speakers_str,
                        desc=title,
                        raw_tags=[],
                        duration_override=0,
                        segments=segments,
                        slice_sec=args.slice_sec,
                        recommended_start_slice=rec_slice,
                        ai_base_url=args.ai_base_url,
                        ai_model=args.ai_model,
                        ai_api_key=ai_api_key,
                    )
                    # Point recommendedStartSlice to first non-Introduction slice
                    for idx, sl in enumerate(ds["slices"]):
                        if sl["chapter"].lower() != "introduction":
                            meta["recommendedStartSlice"] = idx
                            break
                    # Persist updated recommendedStartSlice atomically under catalog lock
                    def _patch_rec(cat: dict) -> dict:
                        for v in cat.get("videos", []):
                            if v.get("id") == vid:
                                v["recommendedStartSlice"] = meta["recommendedStartSlice"]
                        return cat

                    update_catalog_locked(DATA_DIR, _patch_rec)

                    print(json.dumps({"ok": True, "source": "lexfridman", "meta": meta, "dataset": ds}, ensure_ascii=False))
                    return
            except Exception:
                pass

    # Step 3: General YouTube path via yt-dlp (with Node/Bun JS runtime + optional cookies.txt / browser)
    with tempfile.TemporaryDirectory() as tmpdir:
        try:
            info, vtt_path = run_ytdlp(vid, tmpdir, proxy, cookies_browser, cookies_file)
        except Exception as e:
            msg = str(e)
            if is_auth_required_error(msg):
                friendly = (
                    "YouTube 要求登录后才能读取该视频字幕（已为你自动填好标题与频道），请按下方任一向导完成导入。"
                )
            else:
                friendly = f"自动抓取字幕失败：{msg}。系统已为你填好标题与频道，可直接展开下方手动粘贴字幕。"
            print(
                json.dumps(
                    {
                        "ok": False,
                        "needsAuth": is_auth_required_error(msg),
                        "suggestedMeta": {"title": title, "speakers": author},
                        "error": friendly,
                    },
                    ensure_ascii=False,
                )
            )
            sys.exit(1)

        if not vtt_path:
            print(json.dumps({"ok": False, "error": "该视频暂无可用的英文字幕，请展开下方手动粘贴字幕。"}, ensure_ascii=False))
            sys.exit(1)

        final_title = info.get("title") or title
        final_speaker = info.get("channel") or info.get("uploader") or author
        chapters = info.get("chapters") or []
        segments = parse_vtt_file(vtt_path, final_speaker, chapters)
        if not segments:
            print(json.dumps({"ok": False, "error": "字幕内容为空，请展开下方手动粘贴字幕。"}, ensure_ascii=False))
            sys.exit(1)

        meta, ds = build_and_save(
            vid=vid,
            title=final_title,
            speakers=final_speaker,
            desc=info.get("description") or "",
            raw_tags=info.get("tags") or [],
            categories=info.get("categories") or [],
            duration_override=int(info.get("duration") or 0),
            segments=segments,
            slice_sec=args.slice_sec,
            ai_base_url=args.ai_base_url,
            ai_model=args.ai_model,
            ai_api_key=ai_api_key,
        )
        print(json.dumps({"ok": True, "source": "yt-dlp", "meta": meta, "dataset": ds}, ensure_ascii=False))


if __name__ == "__main__":
    main()
