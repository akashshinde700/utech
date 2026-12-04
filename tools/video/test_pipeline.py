"""Small stdlib tests for video timeline, OmniVoice requests, SRT and chapter selection."""
from __future__ import annotations

import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent

def load_module(filename: str, name: str):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

# Put the helper directory on the import path for scripts imported by path.
import sys
sys.path.insert(0, str(HERE))
utils = load_module("pipeline_utils.py", "pipeline_utils_test")
prepare = load_module("prepare_omnivoice.py", "prepare_omnivoice_test")
split = load_module("split_chapters.py", "split_chapters_test")
capture = load_module("capture.py", "capture_test")


class VideoPipelineTests(unittest.TestCase):
    def setUp(self):
        self.timeline = {
            "captions": [
                {"id": "caption-001", "chapterId": "09-vendor-flow", "text": "Vendor ka order taiyar hai.", "startMs": 1200, "endMs": 5200},
                {"id": "caption-002", "chapterId": "10-dispatch-invoice", "text": "Invoice ready.", "startMs": 8000, "endMs": 11000},
            ],
            "chapters": [
                {"id": "08-jobwork", "startMs": 0, "endMs": 1200},
                {"id": "09-vendor-flow", "startMs": 1200, "endMs": 8000},
                {"id": "10-dispatch-invoice", "startMs": 8000, "endMs": 12000},
                {"id": "13-complete-reports", "startMs": 12000, "endMs": 16000},
            ],
        }

    def test_srt_is_unicode_and_chapter_offset_is_applied(self):
        srt = utils.build_srt(self.timeline["captions"], {"caption-001": "Vendor ka order taiyaar hai — GST सहित."}, offset_ms=1200, end_ms=8000)
        self.assertIn("00:00:00,000 --> 00:00:04,000", srt)
        self.assertIn("GST सहित.", srt)
        self.assertNotIn("caption-002", srt)

    def test_omnivoice_rows_use_reviewed_text_and_voice_parameters(self):
        rows = prepare.rows_from_timeline(
            self.timeline,
            overrides={"caption-001": "विक्रेता का ऑर्डर तैयार है।"},
            language_id="hi",
            speed=0.95,
            ref_audio=Path("/tmp/voice.wav"),
            ref_text="नमस्ते।",
        )
        self.assertEqual(rows[0]["text"], "विक्रेता का ऑर्डर तैयार है।")
        self.assertEqual(rows[0]["language_id"], "hi")
        self.assertEqual(rows[0]["speed"], 0.95)
        self.assertEqual(rows[0]["ref_audio"], "/tmp/voice.wav")
        self.assertEqual(rows[0]["ref_text"], "नमस्ते।")
        self.assertEqual(rows[1]["text"], "Invoice ready.")

    def test_synthesis_requires_an_explicit_language_and_voice_mode(self):
        rows = prepare.rows_from_timeline(self.timeline, language_id=None)
        self.assertNotIn("language_id", rows[0])
        with self.assertRaisesRegex(ValueError, "Choose --language-id"):
            prepare.validate_synthesis_options(
                language_id=None, auto_voice=True, ref_audio=None, instruct=None
            )
        with self.assertRaisesRegex(ValueError, "Choose a voice mode"):
            prepare.validate_synthesis_options(
                language_id="hi", auto_voice=False, ref_audio=None, instruct=None
            )
        prepare.validate_synthesis_options(
            language_id="hi", auto_voice=True, ref_audio=None, instruct=None
        )

    def test_part_nine_and_later_chapters_are_selected(self):
        selected = [
            chapter for chapter in self.timeline["chapters"]
            if split.chapter_number(chapter["id"]) is not None
            and split.chapter_number(chapter["id"]) >= 9
        ]
        self.assertEqual([chapter["id"] for chapter in selected], [
            "09-vendor-flow", "10-dispatch-invoice", "13-complete-reports"
        ])
        self.assertEqual(split.chapter_number("01b-metal-calculator"), 1)
        self.assertIsNone(split.chapter_number("setup-only"))

    def test_render_requires_verified_playwright_actual_screen_evidence(self):
        with self.assertRaises(SystemExit):
            utils.require_actual_screens(self.timeline)
        self.timeline["actualScreens"] = True
        with self.assertRaisesRegex(SystemExit, "no captured-screen evidence"):
            utils.require_actual_screens(self.timeline)

        self.timeline["capture"] = {"source": "Playwright recording of the running UTech ERP UI"}
        self.timeline["chapters"] = [self.timeline["chapters"][1]]
        screenshot = "parts-09-onward/full-video/screenshots/09-vendor-flow.png"
        self.timeline["screenshots"] = [{"chapterId": "09-vendor-flow", "path": screenshot}]
        with tempfile.TemporaryDirectory() as directory:
            screen_root = Path(directory)
            with self.assertRaisesRegex(SystemExit, "no verified, non-empty live-screen PNG"):
                utils.require_actual_screens(self.timeline, video_output_dir=screen_root)
            png = screen_root / screenshot
            png.parent.mkdir(parents=True)
            png.write_bytes(b"real-browser-screen")
            utils.require_actual_screens(self.timeline, video_output_dir=screen_root)

    def test_part_nine_capture_uses_a_separate_output_folder(self):
        self.assertEqual(capture.capture_run_dir(1), capture.OUTPUT_DIR)
        self.assertEqual(
            capture.capture_run_dir(9),
            capture.OUTPUT_DIR / "parts-09-onward",
        )
        self.assertEqual(
            capture.capture_run_dir(9, "video-output/reviewed-09-onward"),
            capture.OUTPUT_DIR / "reviewed-09-onward",
        )
        with self.assertRaisesRegex(ValueError, "inside"):
            capture.capture_run_dir(9, "../outside")
        with self.assertRaisesRegex(ValueError, "new subdirectory"):
            capture.capture_run_dir(9, "video-output")

    def test_capture_guard_ignores_empty_timeline_but_protects_populated_outputs(self):
        with tempfile.TemporaryDirectory() as directory:
            run_dir = Path(directory) / "parts-09-onward"
            run_dir.mkdir()
            timeline = run_dir / "full-timeline.json"
            timeline.write_text(
                json.dumps({"actualScreens": True, "chapters": [], "captions": [], "screenshots": []}),
                encoding="utf-8",
            )
            self.assertEqual(capture.existing_capture_artifacts(run_dir), [])
            timeline.write_text(
                json.dumps({"chapters": [{"id": "09-vendor-flow"}]}),
                encoding="utf-8",
            )
            self.assertEqual(capture.existing_capture_artifacts(run_dir), [timeline])

    def test_invalid_timeline_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "bad.json"
            path.write_text(json.dumps({"captions": [{"id": "x", "text": "y", "startMs": 10, "endMs": 0}]}))
            with self.assertRaises(SystemExit):
                utils.load_timeline(path)


if __name__ == "__main__":
    unittest.main()
