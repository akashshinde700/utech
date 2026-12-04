#!/usr/bin/env python3
"""Split a narrated actual-screen walkthrough into chapter MP4s (default: chapter 09 onward)."""
from __future__ import annotations

import argparse
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

from pipeline_utils import load_script_overrides, load_timeline, require_actual_screens, write_srt
from render_walkthrough import ffprobe_duration, recorded_video, repo_path

REPO_ROOT = Path(__file__).resolve().parents[2]


def chapter_number(chapter_id: str) -> int | None:
    match = re.match(r"^(\d{2})[a-z]?-", chapter_id)
    return int(match.group(1)) if match else None


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--timeline", default=str(REPO_ROOT / "video-output" / "full-timeline.json"))
    parser.add_argument("--video", help="Final narrated MP4/WebM; defaults to timeline.baseVideo or latest screen capture")
    parser.add_argument("--script", help="Optional reviewed narration JSON used for the sidecar SRT text")
    parser.add_argument("--from-chapter", type=int, default=9, help="First numeric chapter to export; default 9")
    parser.add_argument("--output-dir", default=str(REPO_ROOT / "video-output" / "parts-09-onward"))
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--ffprobe", default="ffprobe")
    args = parser.parse_args()

    timeline_path = repo_path(args.timeline)
    timeline = load_timeline(timeline_path)
    default_vo = REPO_ROOT / "video-output"
    screen_dir = default_vo if timeline_path.is_relative_to(default_vo) else timeline_path.parent
    require_actual_screens(timeline, video_output_dir=screen_dir)
    video_path = recorded_video(timeline, args.video)
    output_dir = repo_path(args.output_dir)
    overrides = load_script_overrides(repo_path(args.script) if args.script else None)
    ffmpeg = shutil.which(args.ffmpeg)
    ffprobe = shutil.which(args.ffprobe)
    if not ffmpeg or not ffprobe:
        raise SystemExit("FFmpeg and ffprobe are required. Install FFmpeg and ensure both are on PATH.")
    video_duration_ms = round(ffprobe_duration(video_path, ffprobe) * 1000)

    selected: list[dict[str, Any]] = []
    for chapter in timeline.get("chapters", []):
        number = chapter_number(str(chapter.get("id", "")))
        if number is None or number < args.from_chapter:
            continue
        start_ms = int(chapter.get("startMs", -1))
        end_ms = int(chapter.get("endMs", -1))
        if start_ms < 0 or end_ms <= start_ms:
            raise SystemExit(f"Chapter has invalid start/end: {chapter}")
        if start_ms >= video_duration_ms:
            continue
        chapter = dict(chapter)
        chapter["startMs"] = start_ms
        chapter["endMs"] = min(end_ms, video_duration_ms)
        selected.append(chapter)

    if not selected:
        raise SystemExit(f"No chapters numbered {args.from_chapter:02d} or later were found in the timeline.")
    output_dir.mkdir(parents=True, exist_ok=True)
    captions = timeline["captions"]

    for chapter in selected:
        chapter_id = str(chapter["id"])
        start_ms = chapter["startMs"]
        end_ms = chapter["endMs"]
        duration_ms = end_ms - start_ms
        output = output_dir / f"part-{chapter_id}.mp4"
        srt = output.with_suffix(".srt")
        command = [
            ffmpeg, "-y",
            "-ss", f"{start_ms / 1000:.3f}", "-t", f"{duration_ms / 1000:.3f}",
            "-i", str(video_path),
            "-map", "0:v:0", "-map", "0:a?",
            "-c:v", "libx264", "-preset", "fast", "-crf", "20", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart",
            str(output),
        ]
        print(f"Export {chapter_id}: {output}")
        result = subprocess.run(command, cwd=REPO_ROOT, check=False)
        if result.returncode:
            return result.returncode
        chapter_cues = [
            cue for cue in captions
            if int(cue["startMs"]) < end_ms and int(cue["endMs"]) > start_ms
            and str(cue.get("chapterId")) == chapter_id
        ]
        write_srt(srt, chapter_cues, overrides, offset_ms=start_ms, end_ms=end_ms)

    print(f"Exported {len(selected)} actual-screen chapter(s) from chapter {args.from_chapter:02d} onward to {output_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
