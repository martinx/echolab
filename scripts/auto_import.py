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


def infer_accent(title: str, channel: str, desc: str) -> str:
    blob = f"{title} {channel} {desc}".lower()
    indian_hints = [
        "gaurav sen", "arpit bhayani", "take u forward", "striver", "kunal kushwaha",
        "codehelp", "love babbar", "sanket singh", "keerti purswani", "sudocode",
        "india", "bengaluru", "bangalore", "hyderabad", "iit",
    ]
    eu_uk_hints = ["dhh", "david heinemeier hansson", "bbc", "london", "cambridge", "oxford", "computerphile"]
    if any(k in blob for k in indian_hints):
        return "Indian Tech (IN)"
    if any(k in blob for k in eu_uk_hints):
        return "EU / US Tech"
    return "US Tech"


def infer_tags(title: str, channel: str, raw_tags: list[str]) -> list[str]:
    blob = f"{title} {channel} {' '.join(raw_tags)}".lower()
    candidates = [
        ("Ruby & Rails", ["rails", "ruby", "dhh", "37signals", "basecamp"]),
        ("System Design", ["system design", "distributed", "architecture", "scalab", "load balanc", "sharding"]),
        ("AI Agents", ["claude", "agent", "llm", "gpt", "ai", "anthropic", "openai", "prompt", "vibe coding"]),
        ("Databases", ["postgres", "mysql", "database", "sql", "index", "mvcc", "redis", "cache"]),
        ("Linux & DevOps", ["linux", "kubernetes", "k8s", "docker", "aws", "cloud", "ci/cd", "devops", "omarchy"]),
        ("Backend", ["backend", "api", "microservice", "kafka", "rabbitmq", "queue", "grpc", "rust", "java", "erlang"]),
        ("Frontend", ["react", "typescript", "javascript", "frontend", "css", "browser"]),
    ]
    tags = [name for name, kws in candidates if any(k in blob for k in kws)]
    return tags[:4] if tags else ["Tech Talk"]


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
    raw = open(path, encoding="utf-8", errors="ignore").read().replace("\r\n", "\n")
    blocks = re.split(r"\n{2,}", raw)
    cues = []

    def to_sec(t: str) -> int:
        t = t.strip().replace(",", ".").split(".")[0]
        parts = [int(p) for p in t.split(":")]
        if len(parts) == 3:
            return parts[0] * 3600 + parts[1] * 60 + parts[2]
        if len(parts) == 2:
            return parts[0] * 60 + parts[1]
        return parts[0]

    for b in blocks:
        lines = [l.strip() for l in b.split("\n") if l.strip()]
        t_idx = next((i for i, l in enumerate(lines) if "-->" in l), -1)
        if t_idx == -1:
            continue
        start_s, end_s = [p.strip().split(" ")[0] for p in lines[t_idx].split("-->")[:2]]
        start = to_sec(start_s)
        end = max(start + 1, to_sec(end_s))
        body = " ".join(lines[t_idx + 1:])
        body = re.sub(r"<[^>]+>", "", body)
        body = html.unescape(re.sub(r"\s+", " ", body)).strip()
        if not body:
            continue
        if cues and (cues[-1]["text"] == body or body.startswith(cues[-1]["text"])):
            cues[-1]["text"] = body
            cues[-1]["end"] = end
            continue
        cues.append({"start": start, "end": end, "text": body})

    merged = []
    for c in cues:
        if (
            merged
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

    def chapter_for(sec: int) -> str:
        if not chapters:
            return "Main Talk"
        cur = chapters[0].get("title", "Main Talk")
        for ch in chapters:
            if sec >= int(ch.get("start_time", 0)):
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


def run_ytdlp(
    vid: str, tmpdir: str, proxy: str | None, cookies_browser: str | None, cookies_file: str | None
) -> tuple[dict, str | None]:
    url = f"https://www.youtube.com/watch?v={vid}"
    js_rt = detect_js_runtime()

    cmd = [
        "uvx", "yt-dlp",
        "--skip-download",
        "--write-info-json",
        "--write-sub",
        "--write-auto-sub",
        "--sub-lang", "en.*,en",
        "--sub-format", "vtt",
        "--output", os.path.join(tmpdir, "%(id)s.%(ext)s"),
    ]
    if js_rt:
        cmd.extend(["--js-runtimes", js_rt])
    if proxy:
        cmd.extend(["--proxy", proxy])
    if cookies_file and os.path.exists(os.path.expanduser(cookies_file)):
        cmd.extend(["--cookies", os.path.expanduser(cookies_file)])
    elif cookies_browser and cookies_browser != "none":
        cmd.extend(["--cookies-from-browser", cookies_browser])
    cmd.append(url)

    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=90)
    info_path = os.path.join(tmpdir, f"{vid}.info.json")
    info = {}
    if os.path.exists(info_path):
        info = json.loads(open(info_path, encoding="utf-8").read())

    vtts = sorted(
        [os.path.join(tmpdir, f) for f in os.listdir(tmpdir) if f.endswith(".vtt")],
        key=lambda p: (0 if p.endswith(".en.vtt") else 1, len(p)),
    )
    if vtts:
        return info, vtts[0]

    if proc.returncode != 0 and not info:
        err_lines = [l for l in (proc.stderr or proc.stdout or "").splitlines() if "ERROR:" in l]
        tail = err_lines[-1] if err_lines else "yt-dlp 无法获取该视频字幕"
        raise RuntimeError(tail)
    return info, None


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
) -> tuple[dict, dict]:
    accent = infer_accent(title, speakers, desc)
    tags = infer_tags(title, speakers, raw_tags)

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

    os.makedirs(DATA_DIR, exist_ok=True)
    with open(os.path.join(DATA_DIR, f"{vid}.json"), "w", encoding="utf-8") as f:
        json.dump(dataset, f, ensure_ascii=False, indent=2)

    cat_path = os.path.join(DATA_DIR, "videos.json")
    catalog = {"videos": []}
    if os.path.exists(cat_path):
        catalog = json.loads(open(cat_path, encoding="utf-8").read())
    videos = [v for v in catalog.get("videos", []) if v.get("id") != vid]
    videos.insert(0, meta)
    with open(cat_path, "w", encoding="utf-8") as f:
        json.dump({"videos": videos}, f, ensure_ascii=False, indent=2)

    return meta, dataset


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("url_or_id")
    parser.add_argument("--proxy", default="")
    parser.add_argument("--cookies", default="none")
    parser.add_argument("--cookies-file", default="")
    parser.add_argument("--slice-sec", type=int, default=120)
    args = parser.parse_args()

    vid = extract_video_id(args.url_or_id)
    proxy = args.proxy.strip() or None
    cookies_browser = args.cookies.strip() or "none"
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
                    )
                    # Point recommendedStartSlice to first non-Introduction slice
                    for idx, sl in enumerate(ds["slices"]):
                        if sl["chapter"].lower() != "introduction":
                            meta["recommendedStartSlice"] = idx
                            break
                    # Persist updated recommendedStartSlice in catalog
                    cat = json.loads(open(cat_path, encoding="utf-8").read())
                    for v in cat["videos"]:
                        if v["id"] == vid:
                            v["recommendedStartSlice"] = meta["recommendedStartSlice"]
                    with open(cat_path, "w", encoding="utf-8") as f:
                        json.dump(cat, f, ensure_ascii=False, indent=2)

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
            if "Sign in to confirm" in msg:
                friendly = (
                    "YouTube 要求登录验证才能自动下载该视频字幕。解决方法（任选其一）："
                    "① 在「⚙ 设置 → 视频自动导入」中填入你导出的 youtube-cookies.txt 路径；"
                    "② 或展开下方「手动粘贴字幕」直接粘贴即可（30秒搞定）。"
                )
            else:
                friendly = f"自动抓取字幕失败：{msg}。可展开下方手动粘贴字幕，或在设置里配置代理 / cookies.txt。"
            print(json.dumps({"ok": False, "error": friendly}, ensure_ascii=False))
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
            duration_override=int(info.get("duration") or 0),
            segments=segments,
            slice_sec=args.slice_sec,
        )
        print(json.dumps({"ok": True, "source": "yt-dlp", "meta": meta, "dataset": ds}, ensure_ascii=False))


if __name__ == "__main__":
    main()
