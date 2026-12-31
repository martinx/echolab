from __future__ import annotations

import json
import multiprocessing
import os
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import auto_import  # noqa: E402
import catalog_store  # noqa: E402


def _concurrent_upsert_worker(data_dir_str: str, video_id: str, title: str) -> None:
    data_dir = Path(data_dir_str)
    meta = {
        "id": video_id,
        "youtubeId": video_id,
        "title": title,
        "speakers": "Speaker",
        "accent": "US English",
        "durationTs": "01:00",
        "sliceCount": 1,
        "segmentCount": 1,
        "expressionCount": 0,
        "tags": ["General Tech"],
        "recommendedStartSlice": 0,
    }
    dataset = {
        "id": video_id,
        "youtubeId": video_id,
        "title": title,
        "speakers": "Speaker",
        "accent": "US English",
        "durationSec": 60,
        "durationTs": "01:00",
        "segmentCount": 1,
        "sliceCount": 1,
        "expressionCount": 0,
        "chapters": [],
        "slices": [],
        "segments": [],
        "expressions": [],
    }
    catalog_store.upsert_video_and_dataset(data_dir_str, meta, dataset)


class TestCatalogStore(unittest.TestCase):
    def test_concurrent_cross_process_upserts_do_not_lose_videos(self) -> None:
        """P0-01 regression: concurrent writers sharing videos.json must preserve ALL videos."""
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            # Seed initial video
            _concurrent_upsert_worker(tmp, "seedVideo01", "Seed Video")

            ctx = multiprocessing.get_context("spawn")
            procs = [
                ctx.Process(
                    target=_concurrent_upsert_worker,
                    args=(tmp, f"vidWorker{i:02d}", f"Worker Video {i}"),
                )
                for i in range(6)
            ]
            for p in procs:
                p.start()
            for p in procs:
                p.join(timeout=15)
                self.assertEqual(p.exitcode, 0)

            catalog = json.loads((data_dir / "videos.json").read_text(encoding="utf-8"))
            ids = {v["id"] for v in catalog["videos"]}
            expected = {"seedVideo01"} | {f"vidWorker{i:02d}" for i in range(6)}
            self.assertEqual(ids, expected)

    def test_rebuild_catalog_from_datasets_recovers_missing_videos_json(self) -> None:
        """P0-01 recovery: rebuild_catalog_from_datasets reconstructs videos.json from datasets."""
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            _concurrent_upsert_worker(tmp, "vidAlpha111", "Alpha Talk")
            _concurrent_upsert_worker(tmp, "vidBeta2222", "Beta Talk")
            # Simulate catastrophic deletion of videos.json
            (data_dir / "videos.json").unlink()

            rebuilt = catalog_store.rebuild_catalog_from_datasets(tmp)["videos"]
            ids = {v["id"] for v in rebuilt}
            self.assertEqual(ids, {"vidAlpha111", "vidBeta2222"})
            disk = json.loads((data_dir / "videos.json").read_text(encoding="utf-8"))
            self.assertEqual({v["id"] for v in disk["videos"]}, {"vidAlpha111", "vidBeta2222"})


class TestVttSubtitleParsing(unittest.TestCase):
    def test_preserves_milliseconds_and_does_not_merge_distant_identical_cues(self) -> None:
        """P1-01 exact reproducer: distant identical cues must NOT collapse into [1, 21]."""
        vtt = (
            "WEBVTT\n\n"
            "00:00:01.900 --> 00:00:02.450\n"
            "Test.\n\n"
            "00:00:20.300 --> 00:00:21.120\n"
            "Test.\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "sample.vtt"
            p.write_text(vtt, encoding="utf-8")
            cues = auto_import.parse_vtt_file(str(p), "Speaker", [])

        self.assertEqual(len(cues), 2)
        self.assertAlmostEqual(cues[0]["start"], 1.9, places=3)
        self.assertAlmostEqual(cues[0]["end"], 2.45, places=3)
        self.assertAlmostEqual(cues[1]["start"], 20.3, places=3)
        self.assertAlmostEqual(cues[1]["end"], 21.12, places=3)

    def test_merges_overlapping_rolling_youtube_captions(self) -> None:
        """P1-01 rolling captions with gap <= 1.5s still deduplicate cleanly."""
        vtt = (
            "WEBVTT\n\n"
            "00:00:05.000 --> 00:00:06.200\n"
            "under the hood\n\n"
            "00:00:06.250 --> 00:00:07.800\n"
            "under the hood we scale fast\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "rolling.vtt"
            p.write_text(vtt, encoding="utf-8")
            cues = auto_import.parse_vtt_file(str(p), "Speaker", [])

        self.assertEqual(len(cues), 1)
        self.assertAlmostEqual(cues[0]["start"], 5.0, places=3)
        self.assertAlmostEqual(cues[0]["end"], 7.8, places=3)
        self.assertEqual(cues[0]["text"], "under the hood we scale fast")


class TestMetadataRules(unittest.TestCase):
    def test_externalized_metadata_rules_load_and_fallback(self) -> None:
        rules = auto_import.load_metadata_rules()
        self.assertIsInstance(rules, dict)
        tags = auto_import.infer_tags("Scaling Kubernetes & Redis Distributed Systems", "TechConf", [])
        self.assertTrue(len(tags) >= 1)
        fallback = auto_import.infer_tags("Completely Unrelated Poetry Reading", "UnknownChannel", [])
        self.assertEqual(fallback, [rules.get("defaultTag", "Podcast & Talk")])


if __name__ == "__main__":
    unittest.main()
