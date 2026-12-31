#!/usr/bin/env python3
"""Re-index all locally imported video datasets in public/data/*.json using the
latest merged lexicon (Layer 1 packs/*.json + Layer 2 user-discovered.json).
"""
from __future__ import annotations

import json
import os
import re
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
STUDIO_DIR = os.path.normpath(os.path.join(SCRIPT_DIR, ".."))
DATA_DIR = os.path.join(STUDIO_DIR, "public", "data")

sys.path.insert(0, SCRIPT_DIR)
from build_dataset import load_merged_lexicon  # noqa: E402
from catalog_store import atomic_write_json, catalog_lock, read_catalog_unlocked  # noqa: E402


def reindex_all() -> dict:
    lexicon = load_merged_lexicon()
    compiled = [
        (term, cat, zh, en, re.compile(r"\b" + re.escape(term) + r"\b", re.IGNORECASE))
        for term, cat, zh, en in lexicon
    ]

    catalog_path = os.path.join(DATA_DIR, "videos.json")
    if not os.path.isfile(catalog_path):
        return {"ok": True, "lexiconCount": len(lexicon), "videosUpdated": 0, "summary": "暂无已导入视频"}

    with catalog_lock(DATA_DIR):
        catalog = read_catalog_unlocked(DATA_DIR)
        videos = catalog.get("videos", [])
        details = []
        updated = 0

        for meta in videos:
            vid = meta.get("id")
            if not vid:
                continue
            ds_path = os.path.join(DATA_DIR, f"{vid}.json")
            if not os.path.isfile(ds_path):
                continue

            with open(ds_path, "r", encoding="utf-8") as f:
                ds = json.load(f)

            expr_map = {}
            for seg in ds.get("segments", []):
                text = seg.get("text", "")
                found = []
                for term, cat, zh, en, rx in compiled:
                    if rx.search(text):
                        found.append(term)
                        if term not in expr_map:
                            expr_map[term] = {
                                "term": term,
                                "category": cat,
                                "zh": zh,
                                "en": en,
                                "count": 0,
                                "occurrences": [],
                            }
                        expr_map[term]["count"] += 1
                        expr_map[term]["occurrences"].append(
                            {
                                "segId": seg["id"],
                                "ts": seg["ts"],
                                "start": seg["start"],
                                "speaker": seg["speaker"],
                                "chapter": seg["chapter"],
                                "text": text,
                            }
                        )
                seg["expressions"] = found

            exprs = sorted(expr_map.values(), key=lambda x: (-x["count"], x["term"]))
            ds["expressions"] = exprs
            ds["expressionCount"] = len(exprs)
            meta["expressionCount"] = len(exprs)

            atomic_write_json(ds_path, ds)

            seg_map = {s["id"]: s for s in ds.get("segments", [])}
            slices = ds.get("slices", [])
            covered = sum(
                1 for sl in slices if any(seg_map.get(sid, {}).get("expressions") for sid in sl.get("segmentIds", []))
            )
            details.append(f"{vid}: {len(exprs)} 条习语（覆盖 {covered}/{len(slices)} 切分）")
            updated += 1

        atomic_write_json(catalog_path, catalog)

    return {
        "ok": True,
        "lexiconCount": len(lexicon),
        "videosUpdated": updated,
        "summary": f"已用 {len(lexicon)} 条词库重扫 {updated} 部视频：" + "；".join(details),
    }


if __name__ == "__main__":
    print(json.dumps(reindex_all(), ensure_ascii=False))
