"""Shared helpers for the UTech actual-screen video workflow (stdlib only)."""
from __future__ import annotations

import json
import textwrap
from pathlib import Path
from typing import Any, Iterable


def load_timeline(path: Path) -> dict[str, Any]:
    try:
        timeline = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise SystemExit(f"Timeline not found: {path}\nRun video-output/record-full-flow.mjs first.") from exc
    except json.JSONDecodeError as exc:
        raise SystemExit(f"Timeline is not valid JSON: {path}: {exc}") from exc

    if not isinstance(timeline, dict):
        raise SystemExit(f"Timeline must be a JSON object: {path}")
    captions = timeline.get("captions")
    if not isinstance(captions, list) or not captions:
        raise SystemExit(
            "Timeline has no caption timings. Re-run the current recorder; "
            "it writes timeline.captions for voiceover and subtitles."
        )

    seen: set[str] = set()
    for index, cue in enumerate(captions, start=1):
        if not isinstance(cue, dict):
            raise SystemExit(f"Caption #{index} must be an object")
        cue_id = str(cue.get("id", "")).strip()
        text = str(cue.get("text", "")).strip()
        if not cue_id or not text:
            raise SystemExit(f"Caption #{index} is missing its id or text")
        if cue_id in seen:
            raise SystemExit(f"Duplicate caption id in timeline: {cue_id}")
        seen.add(cue_id)
        try:
            start_ms = int(cue["startMs"])
            end_ms = int(cue["endMs"])
        except (KeyError, TypeError, ValueError) as exc:
            raise SystemExit(f"Caption {cue_id} has invalid startMs/endMs") from exc
        if start_ms < 0 or end_ms <= start_ms:
            raise SystemExit(f"Caption {cue_id} has an invalid time range: {start_ms}–{end_ms}")
    return timeline


def require_actual_screens(
    timeline: dict[str, Any],
    *,
    video_output_dir: Path | None = None,
) -> None:
    if timeline.get("actualScreens") is not True:
        raise SystemExit(
            "This video workflow accepts only Playwright timelines marked actualScreens=true. "
            "Capture the running ERP UI with video-output/record-full-flow.mjs first."
        )
    capture = timeline.get("capture")
    chapters = timeline.get("chapters")
    screenshots = timeline.get("screenshots")
    source = str(capture.get("source", "")).lower() if isinstance(capture, dict) else ""
    if (
        "playwright" not in source
        or "utech erp ui" not in source
        or not isinstance(chapters, list)
        or not chapters
        or not isinstance(screenshots, list)
        or not screenshots
    ):
        raise SystemExit(
            "Timeline is marked actualScreens=true but has no captured-screen evidence. "
            "Require a completed Playwright capture with chapter timings and screenshots from the live ERP UI."
        )

    chapter_ids: set[str] = set()
    for chapter in chapters:
        if not isinstance(chapter, dict):
            raise SystemExit("Actual-screen timeline contains an invalid chapter entry")
        chapter_id = str(chapter.get("id", "")).strip()
        try:
            start_ms = int(chapter["startMs"])
            end_ms = int(chapter["endMs"])
        except (KeyError, TypeError, ValueError) as exc:
            raise SystemExit(f"Actual-screen chapter {chapter_id or '(unnamed)'} has invalid timing") from exc
        if not chapter_id or start_ms < 0 or end_ms <= start_ms:
            raise SystemExit(f"Actual-screen chapter {chapter_id or '(unnamed)'} has invalid timing")
        chapter_ids.add(chapter_id)

    screen_root = (video_output_dir or (Path(__file__).resolve().parents[2] / "video-output")).resolve()
    verified: set[str] = set()
    for screen in screenshots:
        if not isinstance(screen, dict):
            continue
        chapter_id = str(screen.get("chapterId", "")).strip()
        raw_path = str(screen.get("path", "")).strip()
        if chapter_id not in chapter_ids or not raw_path:
            continue
        path = Path(raw_path).expanduser()
        candidate = path.resolve() if path.is_absolute() else (screen_root / path).resolve()
        try:
            candidate.relative_to(screen_root)
        except ValueError:
            continue
        if candidate.is_file() and candidate.stat().st_size > 0:
            verified.add(chapter_id)

    missing = sorted(chapter_ids - verified)
    if missing:
        raise SystemExit(
            "Timeline has no verified, non-empty live-screen PNG for chapter(s): "
            + ", ".join(missing)
            + ". Capture those chapters before rendering or splitting."
        )


def load_script_overrides(path: Path | None) -> dict[str, str]:
    if path is None:
        return {}
    try:
        value = json.loads(path.read_text(encoding="utf-8-sig"))
    except FileNotFoundError as exc:
        raise SystemExit(f"Narration script not found: {path}") from exc
    except json.JSONDecodeError as exc:
        raise SystemExit(f"Narration script is not valid JSON: {path}: {exc}") from exc

    if isinstance(value, dict) and isinstance(value.get("captions"), list):
        value = value["captions"]
    if isinstance(value, dict):
        rows: Iterable[tuple[Any, Any]] = value.items()
    elif isinstance(value, list):
        rows = ((row.get("id"), row.get("text")) for row in value if isinstance(row, dict))
    else:
        raise SystemExit("Narration script must be an id-to-text object or a list of {id, text} rows")

    overrides: dict[str, str] = {}
    for cue_id, text in rows:
        cue_id = str(cue_id or "").strip()
        text = str(text or "").strip()
        if not cue_id or not text:
            raise SystemExit("Narration script contains an empty id or text")
        if cue_id in overrides:
            raise SystemExit(f"Duplicate narration id: {cue_id}")
        overrides[cue_id] = text
    return overrides


def format_srt_timestamp(milliseconds: int) -> str:
    milliseconds = max(0, int(milliseconds))
    hours, remainder = divmod(milliseconds, 3_600_000)
    minutes, remainder = divmod(remainder, 60_000)
    seconds, millis = divmod(remainder, 1_000)
    return f"{hours:02d}:{minutes:02d}:{seconds:02d},{millis:03d}"


def srt_text(cue: dict[str, Any], overrides: dict[str, str] | None = None) -> str:
    overrides = overrides or {}
    text = str(overrides.get(str(cue["id"]), cue["text"]))
    text = " ".join(text.replace("\r", " ").replace("\n", " ").split())
    return "\n".join(textwrap.wrap(text, width=72, break_long_words=False, break_on_hyphens=False))


def build_srt(
    captions: list[dict[str, Any]],
    overrides: dict[str, str] | None = None,
    *,
    offset_ms: int = 0,
    end_ms: int | None = None,
) -> str:
    blocks: list[str] = []
    for cue in captions:
        start = int(cue["startMs"])
        end = int(cue["endMs"])
        if end_ms is not None and start >= end_ms:
            continue
        clipped_start = max(start, offset_ms)
        clipped_end = min(end, end_ms) if end_ms is not None else end
        if clipped_end <= clipped_start:
            continue
        text = srt_text(cue, overrides)
        if not text:
            continue
        blocks.append(
            f"{len(blocks) + 1}\n"
            f"{format_srt_timestamp(clipped_start - offset_ms)} --> "
            f"{format_srt_timestamp(clipped_end - offset_ms)}\n"
            f"{text}"
        )
    return "\n\n".join(blocks) + ("\n" if blocks else "")


def write_srt(
    path: Path,
    captions: list[dict[str, Any]],
    overrides: dict[str, str] | None = None,
    *,
    offset_ms: int = 0,
    end_ms: int | None = None,
) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        build_srt(captions, overrides, offset_ms=offset_ms, end_ms=end_ms),
        encoding="utf-8",
    )
