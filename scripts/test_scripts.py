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


class TestSelfHealingYoutubeAuth(unittest.TestCase):
    def test_auto_mode_recovers_via_browser_session_when_anonymous_hits_signin(self) -> None:
        """Auto mode tries anonymous first and self-heals via local browser session on bot/auth gate."""
        calls: list[tuple[str, str | None]] = []

        orig_invoke = auto_import._invoke_ytdlp_once
        orig_browsers = auto_import.detect_installed_browsers
        orig_default_file = auto_import.find_default_cookies_file
        try:
            auto_import.find_default_cookies_file = lambda: None
            auto_import.detect_installed_browsers = lambda: ["chrome", "safari"]

            def fake_invoke(vid, tmpdir, proxy, js_rt, base_cmd, auth_mode, auth_value):
                calls.append((auth_mode, auth_value))
                if auth_mode == "anonymous":
                    return {}, None, "ERROR: [youtube] Sign in to confirm you're not a bot."
                if auth_mode == "browser" and auth_value == "chrome":
                    return {"title": "Recovered Video"}, "/tmp/fake.en.vtt", ""
                return {}, None, "unexpected"

            auto_import._invoke_ytdlp_once = fake_invoke
            with tempfile.TemporaryDirectory() as tmp:
                info, vtt = auto_import.run_ytdlp("owfR2IAV-dk", tmp, None, "auto", None)

            self.assertEqual(vtt, "/tmp/fake.en.vtt")
            self.assertEqual(info["title"], "Recovered Video")
            self.assertEqual(calls, [("anonymous", None), ("browser", "chrome")])
        finally:
            auto_import._invoke_ytdlp_once = orig_invoke
            auto_import.detect_installed_browsers = orig_browsers
            auto_import.find_default_cookies_file = orig_default_file

    def test_preserves_youtube_auth_error_when_fallback_browser_hits_permission_denied(self) -> None:
        """Safari TCC PermissionError must never mask the real YouTube sign-in requirement."""
        orig_invoke = auto_import._invoke_ytdlp_once
        orig_browsers = auto_import.detect_installed_browsers
        orig_default_file = auto_import.find_default_cookies_file
        try:
            auto_import.find_default_cookies_file = lambda: None
            auto_import.detect_installed_browsers = lambda: ["safari"]

            def fake_invoke(vid, tmpdir, proxy, js_rt, base_cmd, auth_mode, auth_value):
                if auth_mode == "anonymous":
                    return {}, None, "ERROR: [youtube] Sign in to confirm you're not a bot."
                return {}, None, "ERROR: [Errno 1] Operation not permitted: Cookies.binarycookies"

            auto_import._invoke_ytdlp_once = fake_invoke
            with tempfile.TemporaryDirectory() as tmp:
                with self.assertRaises(RuntimeError) as ctx:
                    auto_import.run_ytdlp("owfR2IAV-dk", tmp, None, "auto", None)
            self.assertIn("Sign in to confirm", str(ctx.exception))
        finally:
            auto_import._invoke_ytdlp_once = orig_invoke
            auto_import.detect_installed_browsers = orig_browsers
            auto_import.find_default_cookies_file = orig_default_file

    def test_vtt_parser_decodes_html_entities_and_strips_speaker_chevrons(self):
        vtt = (
            "WEBVTT\n\n"
            "00:00:01.000 --> 00:00:04.000\n"
            "&gt;&gt; It&#39;s &quot;AI &amp; Safety&quot;.\n"
        )
        with tempfile.NamedTemporaryFile("w", suffix=".vtt", delete=False, encoding="utf-8") as f:
            f.write(vtt)
            path = f.name
        try:
            segs = auto_import.parse_vtt_file(path, "TIME", [])
            self.assertEqual(len(segs), 1)
            self.assertEqual(segs[0]["text"], 'It\'s "AI & Safety".')
        finally:
            os.unlink(path)


if __name__ == "__main__":
    unittest.main()
