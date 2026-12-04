#!/usr/bin/env python3
"""Mix OmniVoice WAVs with the actual Playwright screen recording and write SRT."""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import wave
from pathlib import Path
from typing import Any

from pipeline_utils import load_script_overrides, load_timeline, require_actual_screens, write_srt

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_TIMELINE = REPO_ROOT / "video-output" / "full-timeline.json"
DEFAULT_AUDIO_DIR = REPO_ROOT / "video-output" / "narration" / "audio"
DEFAULT_OUTPUT = REPO_ROOT / "video-output" / "utech-erp-training.mp4"


def repo_path(value: str | Path) -> Path:
    path = Path(value).expanduser()
    return path.resolve() if path.is_absolute() else (REPO_ROOT / path).resolve()


def recorded_video(timeline: dict[str, Any], explicit: str | None) -> Path:
    candidates: list[Path] = []
    if explicit:
        candidates.append(repo_path(explicit))
    base_video = timeline.get("baseVideo")
    if isinstance(base_video, str) and base_video:
        # Paths saved on Windows will not resolve in Linux/WSL; try the local recording folder next.
        candidate = Path(base_video).expanduser()
        if candidate.is_absolute():
            candidates.append(candidate)
        else:
            candidates.append(repo_path(candidate))
    for candidate in candidates:
        if candidate.is_file():
            return candidate.resolve()

    full_video_dir = REPO_ROOT / "video-output" / "full-video"
    recordings = [*full_video_dir.glob("*.webm"), *full_video_dir.glob("*.mp4")]
    if recordings:
        return max(recordings, key=lambda path: path.stat().st_mtime).resolve()
    attempted = "\n".join(f"  - {path}" for path in candidates) or "  - timeline.baseVideo"
    raise SystemExit(
        "Actual screen recording not found. Pass --video or run the Playwright recorder first.\n"
        f"Tried:\n{attempted}"
    )


def ffprobe_duration(path: Path, ffprobe: str) -> float:
    result = subprocess.run(
        [ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "json", str(path)],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode:
        raise SystemExit(f"ffprobe failed for {path}: {result.stderr.strip()}")
    try:
        duration = float(json.loads(result.stdout)["format"]["duration"])
    except (KeyError, ValueError, json.JSONDecodeError) as exc:
        raise SystemExit(f"Could not read media duration from {path}") from exc
    if duration <= 0:
        raise SystemExit(f"Invalid video duration for {path}: {duration}")
    return duration


def wav_duration(path: Path) -> float:
    try:
        with wave.open(str(path), "rb") as wav:
            if wav.getframerate() <= 0:
                raise ValueError("invalid sample rate")
            return wav.getnframes() / wav.getframerate()
    except (wave.Error, OSError, ValueError) as exc:
        raise SystemExit(f"Expected an uncompressed OmniVoice WAV file at {path}: {exc}") from exc


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--timeline", default=str(DEFAULT_TIMELINE), help="full-timeline.json from the actual-screen recorder")
    parser.add_argument("--video", help="Recorded WebM/MP4; defaults to timeline.baseVideo or latest full-video capture")
    parser.add_argument("--audio-dir", default=str(DEFAULT_AUDIO_DIR), help="Folder containing caption-id.wav OmniVoice files")
    parser.add_argument("--script", help="Optional reviewed narration JSON; used for the sidecar SRT text")
    parser.add_argument("--output", default=str(DEFAULT_OUTPUT), help="Final MP4 path")
    parser.add_argument("--srt", help="SRT path (default: same basename as --output)")
    parser.add_argument("--ffmpeg", default="ffmpeg", help="FFmpeg executable")
    parser.add_argument("--ffprobe", default="ffprobe", help="ffprobe executable")
    parser.add_argument("--max-overflow-ms", type=int, default=150, help="Allowed tiny TTS duration tolerance beyond each displayed caption")
    parser.add_argument("--copy-video", action="store_true", help="Stream-copy input H.264 video instead of re-encoding")
    args = parser.parse_args()

    timeline_path = repo_path(args.timeline)
    timeline = load_timeline(timeline_path)
    default_vo = REPO_ROOT / "video-output"
    screen_dir = default_vo if timeline_path.is_relative_to(default_vo) else timeline_path.parent
    require_actual_screens(timeline, video_output_dir=screen_dir)
    video_path = recorded_video(timeline, args.video)
    audio_dir = repo_path(args.audio_dir)
    output_path = repo_path(args.output)
    if output_path == video_path:
        raise SystemExit("Output MP4 must not overwrite the original actual-screen recording.")
    srt_path = repo_path(args.srt) if args.srt else output_path.with_suffix(".srt")
    overrides = load_script_overrides(repo_path(args.script) if args.script else None)

    ffmpeg = shutil.which(args.ffmpeg)
    ffprobe = shutil.which(args.ffprobe)
    if not ffmpeg or not ffprobe:
        raise SystemExit("FFmpeg and ffprobe are required. Install FFmpeg and ensure both are on PATH.")

    captions = timeline["captions"]
    audio_inputs: list[tuple[dict[str, Any], Path]] = []
    missing: list[str] = []
    overflow: list[str] = []
    for cue in captions:
        wav_path = audio_dir / f"{cue['id']}.wav"
        if not wav_path.is_file():
            missing.append(str(wav_path))
            continue
        duration_ms = round(wav_duration(wav_path) * 1000)
        window_ms = int(cue["endMs"]) - int(cue["startMs"])
        if duration_ms > window_ms + args.max_overflow_ms:
            overflow.append(f"{cue['id']}: audio {duration_ms} ms, caption window {window_ms} ms")
        audio_inputs.append((cue, wav_path))
    if missing:
        preview = "\n".join(f"  - {item}" for item in missing[:8])
        suffix = f"\n  ... and {len(missing) - 8} more" if len(missing) > 8 else ""
        raise SystemExit(
            f"Missing {len(missing)} OmniVoice WAV file(s):\n{preview}{suffix}\n"
            "Generate them with tools/video/prepare_omnivoice.py --run."
        )
    if overflow:
        details = "\n".join(f"  - {item}" for item in overflow[:12])
        raise SystemExit(
            "Some voice clips do not fit their on-screen caption windows:\n"
            f"{details}\n"
            "Re-record with REC_VOICEOVER=1 (and, if needed, a lower REC_SPEECH_WPM) "
            "or increase the affected caption waits before synthesis."
        )
    if not audio_inputs:
        raise SystemExit("No narration WAVs were found.")

    video_duration = ffprobe_duration(video_path, ffprobe)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    write_srt(srt_path, captions, overrides)

    filters: list[str] = []
    labels: list[str] = []
    for offset, (cue, _wav_path) in enumerate(audio_inputs, start=1):
        delay_ms = max(0, int(cue["startMs"]))
        label = f"voice{offset}"
        filters.append(f"[{offset}:a]aresample=48000,pan=stereo|c0=c0|c1=c0,adelay=delays={delay_ms}:all=1,volume=1.0[{label}]")
        labels.append(f"[{label}]")
    filters.append(
        "".join(labels)
        + f"amix=inputs={len(labels)}:duration=longest:dropout_transition=0:normalize=0,"
        + f"alimiter=limit=0.95,apad,atrim=duration={video_duration:.3f}[mix]"
    )

    command = [ffmpeg, "-y", "-i", str(video_path)]
    for _cue, wav_path in audio_inputs:
        command += ["-i", str(wav_path)]
    video_codec = ["-c:v", "copy"] if args.copy_video else ["-c:v", "libx264", "-preset", "fast", "-crf", "20", "-pix_fmt", "yuv420p"]
    command += [
        "-filter_complex", ";".join(filters),
        "-map", "0:v:0", "-map", "[mix]",
        *video_codec,
        "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
        "-t", f"{video_duration:.3f}", "-movflags", "+faststart",
        "-metadata", "title=UTech ERP actual-screen walkthrough",
        "-metadata", "comment=Screen capture recorded from the UTech ERP UI; narrated with OmniVoice",
        str(output_path),
    ]
    print(f"Input screen recording: {video_path}")
    print(f"Narration tracks: {len(audio_inputs)}")
    print(f"Video length: {video_duration:.2f}s")
    print(f"Writing MP4: {output_path}")
    print(f"Writing SRT: {srt_path}")
    return subprocess.run(command, cwd=REPO_ROOT, check=False).returncode


if __name__ == "__main__":
    raise SystemExit(main())
