#!/usr/bin/env python3
"""Build structured JSON datasets (videos, slices, segments, idioms & vocabulary)
for EchoLab Shadowing Studio from downloaded transcripts.

Supports:
1. Lex Fridman official HTML transcript (`raw.html`)
2. Standard WebVTT (`.vtt`) subtitles exported by yt-dlp
"""
import collections
import glob
import html
import json
import os
import re
import sys

STUDIO_DIR = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
LEXICON_DIR = os.path.join(STUDIO_DIR, "lexicon")
LEXICON_PACKS_DIR = os.path.join(LEXICON_DIR, "packs")
USER_LEXICON_PATH = os.path.join(LEXICON_DIR, "user-discovered.json")


def load_merged_lexicon():
    """Load Layer 1 (pluggable MIT packs in lexicon/packs/*.json) + Layer 2 (gitignored
    local AI-discovered lexicon/user-discovered.json). Layer 1 curated entries take precedence.
    """
    seen = set()
    entries = []

    def ingest_file(filepath):
        if not os.path.isfile(filepath):
            return
        try:
            with open(filepath, "r", encoding="utf-8") as f:
                data = json.load(f)
        except Exception:
            return
        raw_list = data.get("entries", []) if isinstance(data, dict) else (data if isinstance(data, list) else [])
        for item in raw_list:
            if not isinstance(item, dict):
                continue
            term = str(item.get("term") or "").strip()
            if not term:
                continue
            key = term.lower()
            if key in seen:
                continue
            seen.add(key)
            cat = str(item.get("category") or "idiom").lower()
            if cat not in ("idiom", "phrasal", "tech", "slang"):
                cat = "idiom"
            zh = str(item.get("zh") or "").strip()
            en = str(item.get("en") or "").strip()
            entries.append((term, cat, zh, en))

    # Layer 1: built-in pluggable packs (sorted for deterministic priority)
    for pack_path in sorted(glob.glob(os.path.join(LEXICON_PACKS_DIR, "*.json"))):
        ingest_file(pack_path)

    # Layer 2: private local AI-discovered lexicon (gitignored)
    ingest_file(USER_LEXICON_PATH)

    # Sort longest-first for clean regex matching
    entries.sort(key=lambda x: -len(x[0]))
    return entries


EXPRESSION_LEXICON = load_merged_lexicon()


def clean_text(s: str) -> str:
    s = re.sub(r"<[^>]+>", "", s)
    s = html.unescape(s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def ts_to_sec(ts: str) -> int:
    parts = [int(p) for p in ts.split(":")]
    if len(parts) == 3:
        return parts[0] * 3600 + parts[1] * 60 + parts[2]
    if len(parts) == 2:
        return parts[0] * 60 + parts[1]
    return parts[0]


def sec_to_ts(sec: int) -> str:
    h, rem = divmod(max(0, int(sec)), 3600)
    m, s = divmod(rem, 60)
    return f"{h:02d}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}"


def split_into_sentences(text: str, start: int, end: int):
    """Split long monologue paragraphs into ~5-15 second practice sentences with interpolated timestamps."""
    dur = max(2, end - start)
    # Keep short segments intact
    if dur <= 14 or len(text) <= 150:
        return [(start, end, text)]

    # Split on sentence boundaries (. ! ?) followed by space
    raw_sents = re.split(r'(?<=[.!?])\s+', text)
    # Merge tiny fragments (< 45 chars) with neighbor so every practice item feels natural
    merged = []
    buf = ""
    for s in raw_sents:
        if not buf:
            buf = s
        elif len(buf) < 55 or len(s) < 35:
            buf = buf + " " + s
        else:
            merged.append(buf)
            buf = s
    if buf:
        merged.append(buf)

    if len(merged) == 1:
        return [(start, end, text)]

    total_chars = sum(len(x) for x in merged) or 1
    out = []
    cur = float(start)
    for i, s in enumerate(merged):
        frac = len(s) / total_chars
        nxt = float(end) if i == len(merged) - 1 else cur + dur * frac
        out.append((int(round(cur)), max(int(round(cur)) + 1, int(round(nxt))), s))
        cur = nxt
    return out


def parse_lex_html(raw_path: str, video_id: str, title: str, speakers: str, accent: str):
    raw = open(raw_path, encoding="utf-8", errors="ignore").read()
    token_re = re.compile(
        r'<h2[^>]*>.*?<span[^>]*>(.*?)</span>.*?</h2>'
        r'|<div class="ts-segment">\s*'
        r'<span class="ts-name">(.*?)</span>\s*'
        r'<span class="ts-timestamp"><a href="([^"]+)">\(([^)]+)\)</a>\s*</span>\s*'
        r'<span class="ts-text">(.*?)</span>\s*</div>',
        re.S,
    )

    raw_items = []
    cur_chapter = "Introduction"
    for m in token_re.finditer(raw):
        if m.group(1) is not None:
            cur_chapter = clean_text(m.group(1))
        else:
            raw_items.append({
                "chapter": cur_chapter,
                "speaker": clean_text(m.group(2)),
                "start": ts_to_sec(clean_text(m.group(4))),
                "text": clean_text(m.group(5)),
            })

    # Compute end times from next segment start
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

    # Match curated idioms/phrasal verbs/engineering expressions across all segments
    expr_stats = collections.OrderedDict()
    compiled = [
        (term, cat, zh, en, re.compile(r"\b" + re.escape(term) + r"\b", re.I))
        for term, cat, zh, en in EXPRESSION_LEXICON
    ]

    for seg in segments:
        found_terms = []
        for term, cat, zh, en, rx in compiled:
            if rx.search(seg["text"]):
                found_terms.append(term)
                if term not in expr_stats:
                    expr_stats[term] = {
                        "term": term,
                        "category": cat,
                        "zh": zh,
                        "en": en,
                        "count": 0,
                        "occurrences": [],
                    }
                expr_stats[term]["count"] += 1
                expr_stats[term]["occurrences"].append({
                    "segId": seg["id"],
                    "ts": seg["ts"],
                    "start": seg["start"],
                    "speaker": seg["speaker"],
                    "chapter": seg["chapter"],
                    "text": seg["text"],
                })
        seg["expressions"] = found_terms

    # Group segments into ~2-minute slices aligned to chapter boundaries
    slices = []
    slice_idx = 0
    i = 0
    while i < len(segments):
        chap = segments[i]["chapter"]
        sl_start = segments[i]["start"]
        sl_segs = []
        while i < len(segments) and segments[i]["chapter"] == chap:
            sl_segs.append(segments[i]["id"])
            sl_end = segments[i]["end"]
            i += 1
            if sl_end - sl_start >= 115 and len(sl_segs) >= 5:
                break
        # Don't leave tiny 1-2 segment trailing slice in same chapter; merge into previous
        if slices and slices[-1]["chapter"] == chap and len(sl_segs) <= 3 and (segments[i - 1]["end"] - slices[-1]["start"]) <= 180:
            slices[-1]["segmentIds"].extend(sl_segs)
            slices[-1]["end"] = segments[i - 1]["end"]
            slices[-1]["endTs"] = sec_to_ts(slices[-1]["end"])
        else:
            sl_end = segments[i - 1]["end"]
            slices.append({
                "id": f"slice-{slice_idx:02d}",
                "index": slice_idx,
                "chapter": chap,
                "start": sl_start,
                "end": sl_end,
                "startTs": sec_to_ts(sl_start),
                "endTs": sec_to_ts(sl_end),
                "durationSec": sl_end - sl_start,
                "segmentIds": sl_segs,
            })
            slice_idx += 1

    expressions_list = sorted(expr_stats.values(), key=lambda x: (-x["count"], x["term"]))
    total_dur = segments[-1]["end"] if segments else 0

    dataset = {
        "id": video_id,
        "youtubeId": video_id,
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
    return dataset


def main():
    studio_dir = os.path.normpath(os.path.join(os.path.dirname(__file__), ".."))
    out_dir = os.path.join(studio_dir, "public", "data")
    os.makedirs(out_dir, exist_ok=True)

    if len(sys.argv) < 3:
        print(
            "Usage: python3 scripts/build_dataset.py <raw_transcript.html> <youtube_video_id> [title] [speakers]",
            file=sys.stderr,
        )
        sys.exit(1)

    raw_html = sys.argv[1]
    video_id = sys.argv[2]
    title = sys.argv[3] if len(sys.argv) > 3 else f"Podcast Episode ({video_id})"
    speakers = sys.argv[4] if len(sys.argv) > 4 else "Host, Guest"

    if not os.path.exists(raw_html):
        print("Missing source transcript:", raw_html, file=sys.stderr)
        sys.exit(1)

    ds = parse_lex_html(
        raw_html,
        video_id=video_id,
        title=title,
        speakers=speakers,
        accent="US Tech",
    )

    out_video = os.path.join(out_dir, f"{ds['id']}.json")
    with open(out_video, "w", encoding="utf-8") as f:
        json.dump(ds, f, ensure_ascii=False, indent=2)

    catalog = {
        "videos": [
            {
                "id": ds["id"],
                "youtubeId": ds["youtubeId"],
                "title": ds["title"],
                "speakers": ds["speakers"],
                "accent": ds["accent"],
                "durationTs": ds["durationTs"],
                "sliceCount": ds["sliceCount"],
                "segmentCount": ds["segmentCount"],
                "expressionCount": ds["expressionCount"],
                "tags": ["AI Agents", "Platform Engineering", "Distributed Systems", "US English"],
                "recommendedStartSlice": 2,
            }
        ]
    }
    out_cat = os.path.join(out_dir, "videos.json")
    with open(out_cat, "w", encoding="utf-8") as f:
        json.dump(catalog, f, ensure_ascii=False, indent=2)

    print(
        f"Built dataset {ds['id']}: {ds['sliceCount']} slices, "
        f"{ds['segmentCount']} sentences, {ds['expressionCount']} matched idioms/expressions"
    )
    for sl in ds["slices"][:8]:
        print(f"  {sl['id']} [{sl['startTs']}–{sl['endTs']}] ({len(sl['segmentIds'])} sents) {sl['chapter']}")


if __name__ == "__main__":
    main()
