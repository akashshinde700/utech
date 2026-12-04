#!/usr/bin/env python3
"""Prepare or run OmniVoice batch TTS for a captured UTech walkthrough.

This uses the official `omnivoice-infer-batch` CLI from k2-fsa/OmniVoice.
No model weights or reference-voice recordings are vendored into this repo.
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

from pipeline_utils import load_script_overrides, load_timeline

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_TIMELINE = REPO_ROOT / "video-output" / "full-timeline.json"
DEFAULT_OUTPUT = REPO_ROOT / "video-output" / "narration"


def repo_path(value: str | Path) -> Path:
    path = Path(value).expanduser()
    return path.resolve() if path.is_absolute() else (REPO_ROOT / path).resolve()


def rows_from_timeline(
    timeline: dict[str, Any],
    *,
    overrides: dict[str, str] | None = None,
    language_id: str | None = None,
    speed: float | None = 1.0,
    ref_audio: Path | None = None,
    ref_text: str | None = None,
    instruct: str | None = None,
) -> list[dict[str, Any]]:
    overrides = overrides or {}
    rows: list[dict[str, Any]] = []
    for cue in timeline["captions"]:
        cue_id = str(cue["id"])
        text = str(overrides.get(cue_id, cue["text"])).strip()
        if not text:
            raise SystemExit(f"Narration text is blank for {cue_id}")
        row: dict[str, Any] = {"id": cue_id, "text": text}
        if language_id:
            row["language_id"] = language_id
        if speed is not None:
            row["speed"] = speed
        if ref_audio:
            row["ref_audio"] = str(ref_audio)
            if ref_text:
                row["ref_text"] = ref_text
        if instruct:
            row["instruct"] = instruct
        rows.append(row)
    return rows


def validate_synthesis_options(
    *,
    language_id: str | None,
    auto_voice: bool,
    ref_audio: str | None,
    instruct: str | None,
) -> None:
    if not language_id:
        raise ValueError("Choose --language-id before synthesis; do not infer a narration language.")
    if not (auto_voice or ref_audio or instruct):
        raise ValueError("Choose a voice mode: --auto-voice, --instruct, or --ref-audio.")


def export_editable_script(timeline: dict[str, Any], output: Path) -> None:
    rows = [
        {
            "id": cue["id"],
            "chapterId": cue.get("chapterId"),
            "startMs": cue["startMs"],
            "endMs": cue["endMs"],
            "text": cue["text"],
        }
        for cue in timeline["captions"]
    ]
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps({"captions": rows}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--timeline", default=str(DEFAULT_TIMELINE), help="full-timeline.json from the actual-screen recorder")
    parser.add_argument("--script", help="Optional reviewed JSON narration script; keys/rows use caption ids")
    parser.add_argument("--export-script", help="Write an editable narration JSON copied from the captured captions, then exit")
    parser.add_argument("--output-dir", default=str(DEFAULT_OUTPUT), help="OmniVoice output folder (WAVs are written below audio/)")
    parser.add_argument("--model", default="k2-fsa/OmniVoice", help="OmniVoice model id or local checkpoint directory")
    parser.add_argument("--language-id", help="OmniVoice language id; required for synthesis (e.g. Hindi `hi`)")
    parser.add_argument("--speed", type=float, default=1.0, help="OmniVoice speech speed multiplier")
    parser.add_argument("--batch-size", type=int, default=1, help="OmniVoice batch size; 1 is the safer GPU-memory default")
    voice = parser.add_mutually_exclusive_group()
    voice.add_argument("--auto-voice", action="store_true", help="explicitly select OmniVoice's automatic voice")
    voice.add_argument("--ref-audio", help="3–10 second reference clip for cloning your own/consenting speaker's voice")
    voice.add_argument("--instruct", help="OmniVoice voice-design instruction (e.g. gender, accent, delivery)")
    parser.add_argument("--ref-text", help="Transcript of --ref-audio; optional if OmniVoice Whisper auto-transcription is desired")
    parser.add_argument("--run", action="store_true", help="After preparing JSONL, invoke omnivoice-infer-batch")
    args = parser.parse_args()

    if args.speed <= 0:
        parser.error("--speed must be greater than zero")
    if args.batch_size < 1:
        parser.error("--batch-size must be at least 1")
    if args.ref_text and not args.ref_audio:
        parser.error("--ref-text requires --ref-audio")

    timeline_path = repo_path(args.timeline)
    timeline = load_timeline(timeline_path)
    if args.export_script:
        export_editable_script(timeline, repo_path(args.export_script))
        print(f"Editable narration script written: {repo_path(args.export_script)}")
        return 0

    if args.run:
        try:
            validate_synthesis_options(
                language_id=args.language_id,
                auto_voice=args.auto_voice,
                ref_audio=args.ref_audio,
                instruct=args.instruct,
            )
        except ValueError as exc:
            parser.error(str(exc))

    script_path = repo_path(args.script) if args.script else None
    overrides = load_script_overrides(script_path)
    known_ids = {str(cue["id"]) for cue in timeline["captions"]}
    unknown_ids = sorted(set(overrides) - known_ids)
    if unknown_ids:
        parser.error("Narration script has IDs that are absent from this recording: " + ", ".join(unknown_ids))

    ref_audio = repo_path(args.ref_audio) if args.ref_audio else None
    if ref_audio and not ref_audio.is_file():
        parser.error(f"Reference voice audio does not exist: {ref_audio}")

    output_dir = repo_path(args.output_dir)
    audio_dir = output_dir / "audio"
    audio_dir.mkdir(parents=True, exist_ok=True)
    rows = rows_from_timeline(
        timeline,
        overrides=overrides,
        language_id=args.language_id,
        speed=args.speed,
        ref_audio=ref_audio,
        ref_text=args.ref_text,
        instruct=args.instruct,
    )
    requests_path = output_dir / "requests.jsonl"
    requests_path.write_text(
        "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows),
        encoding="utf-8",
    )
    print(f"Prepared {len(rows)} OmniVoice utterances: {requests_path}")
    print(f"Expected WAV pattern: {audio_dir / 'caption-001.wav'}")

    if not args.run:
        print("Review the JSONL, install OmniVoice, then rerun with --run to synthesize audio.")
        return 0

    executable = shutil.which("omnivoice-infer-batch")
    if not executable:
        print(
            "omnivoice-infer-batch was not found. Install the official OmniVoice package "
            "in your model environment (see tools/video/README.md).",
            file=sys.stderr,
        )
        return 2
    command = [
        executable,
        "--model", args.model,
        "--test_list", str(requests_path),
        "--res_dir", str(audio_dir),
        "--batch_size", str(args.batch_size),
    ]
    print("Running official OmniVoice CLI:", " ".join(command))
    return subprocess.run(command, cwd=REPO_ROOT, check=False).returncode


if __name__ == "__main__":
    raise SystemExit(main())
