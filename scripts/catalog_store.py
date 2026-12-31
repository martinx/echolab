#!/usr/bin/env python3
"""Concurrency-safe, atomic JSON catalog and dataset persistence for EchoLab.

Guarantees:
1. Cross-process file lock (.catalog.lock) around every read-modify-write on videos.json.
2. Atomic write (unique temp file in same directory + os.replace) so crashes never leave truncated JSON.
3. Merge-by-video-ID semantics so concurrent imports/reindexes/edits never overwrite each other.
4. `rebuild_catalog()` recovery helper to reconstruct videos.json from existing dataset files.
"""
from __future__ import annotations

import contextlib
import json
import os
import tempfile
from typing import Any, Callable

try:
    import fcntl
except ImportError:  # Windows fallback
    fcntl = None  # type: ignore[assignment]


def atomic_write_json(target_path: str, payload: Any) -> None:
    parent = os.path.dirname(os.path.abspath(target_path))
    os.makedirs(parent, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(prefix=".tmp-", suffix=".json", dir=parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, target_path)
    except Exception:
        try:
            if os.path.exists(tmp_path):
                os.unlink(tmp_path)
        except OSError:
            pass
        raise


@contextlib.contextmanager
def catalog_lock(data_dir: str):
    os.makedirs(data_dir, exist_ok=True)
    lock_path = os.path.join(data_dir, ".catalog.lock")
    lock_file = open(lock_path, "a+", encoding="utf-8")
    try:
        if fcntl is not None:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
        yield
    finally:
        try:
            if fcntl is not None:
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)
        finally:
            lock_file.close()


def read_catalog_unlocked(data_dir: str) -> dict:
    cat_path = os.path.join(data_dir, "videos.json")
    if not os.path.isfile(cat_path):
        return {"videos": []}
    try:
        with open(cat_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict) and isinstance(data.get("videos"), list):
            return data
    except Exception:
        pass
    return {"videos": []}


def upsert_video_and_dataset(data_dir: str, meta: dict, dataset: dict) -> dict:
    """Atomically write `<id>.json` and merge `meta` into `videos.json` under an exclusive lock."""
    vid = str(meta.get("id") or "").strip()
    if not vid:
        raise ValueError("Missing video id")
    ds_path = os.path.join(data_dir, f"{vid}.json")
    cat_path = os.path.join(data_dir, "videos.json")
    with catalog_lock(data_dir):
        atomic_write_json(ds_path, dataset)
        cat = read_catalog_unlocked(data_dir)
        videos = [v for v in cat.get("videos", []) if v.get("id") != vid]
        videos.insert(0, meta)
        next_cat = {"videos": videos}
        atomic_write_json(cat_path, next_cat)
        return next_cat


def update_catalog_locked(data_dir: str, mutator: Callable[[dict], dict]) -> dict:
    """Run `mutator(catalog)` inside an exclusive lock and atomically persist videos.json."""
    cat_path = os.path.join(data_dir, "videos.json")
    with catalog_lock(data_dir):
        cat = read_catalog_unlocked(data_dir)
        next_cat = mutator(cat)
        atomic_write_json(cat_path, next_cat)
        return next_cat


def rebuild_catalog_from_datasets(data_dir: str) -> dict:
    """Recovery utility: reconstruct videos.json from all `<id>.json` dataset files in `data_dir`."""
    cat_path = os.path.join(data_dir, "videos.json")
    with catalog_lock(data_dir):
        existing = read_catalog_unlocked(data_dir)
        existing_map = {v.get("id"): v for v in existing.get("videos", []) if isinstance(v, dict)}
        rebuilt = []
        for fname in sorted(os.listdir(data_dir)):
            if not fname.endswith(".json") or fname == "videos.json" or fname.startswith("."):
                continue
            fpath = os.path.join(data_dir, fname)
            try:
                with open(fpath, "r", encoding="utf-8") as f:
                    ds = json.load(f)
                if not isinstance(ds, dict) or not ds.get("id") or not isinstance(ds.get("segments"), list):
                    continue
                vid = ds["id"]
                prev = existing_map.get(vid, {})
                rebuilt.append(
                    {
                        "id": vid,
                        "youtubeId": ds.get("youtubeId", vid),
                        "title": ds.get("title", prev.get("title", vid)),
                        "speakers": ds.get("speakers", prev.get("speakers", "Speaker")),
                        "accent": ds.get("accent", prev.get("accent", "US / International English")),
                        "durationTs": ds.get("durationTs", prev.get("durationTs", "00:00")),
                        "sliceCount": ds.get("sliceCount", len(ds.get("slices", []))),
                        "segmentCount": ds.get("segmentCount", len(ds.get("segments", []))),
                        "expressionCount": ds.get("expressionCount", len(ds.get("expressions", []))),
                        "tags": prev.get("tags", ["Podcast & Talk"]),
                        "recommendedStartSlice": prev.get("recommendedStartSlice", 0),
                    }
                )
            except Exception:
                continue
        next_cat = {"videos": rebuilt}
        atomic_write_json(cat_path, next_cat)
        return next_cat
