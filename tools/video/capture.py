#!/usr/bin/env python3
"""Launch an isolated local ERP demo, record real UI screens, and shut it down."""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from urllib.error import URLError
from urllib.parse import urlparse
from urllib.request import urlopen

from make_demo_drawings import generate_drawings

REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = REPO_ROOT / "utech-repo" / "backend"
FRONTEND_DIR = REPO_ROOT / "utech-repo" / "frontend"
RECORDER = REPO_ROOT / "video-output" / "record-full-flow.mjs"
OUTPUT_DIR = REPO_ROOT / "video-output"


def tail(path: Path, lines: int = 50) -> str:
    try:
        return "\n".join(path.read_text(encoding="utf-8", errors="replace").splitlines()[-lines:])
    except OSError:
        return "(log unavailable)"


def check_prerequisites(node: str) -> None:
    missing = []
    for path in (
        BACKEND_DIR / "node_modules" / "express" / "package.json",
        FRONTEND_DIR / "node_modules" / "vite" / "package.json",
        FRONTEND_DIR / "node_modules" / "@playwright" / "test" / "package.json",
        FRONTEND_DIR / "node_modules" / "@sparticuz" / "chromium" / "package.json",
    ):
        if not path.is_file():
            missing.append(path.relative_to(REPO_ROOT).as_posix())
    if not Path(node).is_file() and shutil.which(node) is None:
        raise SystemExit("Node.js was not found on PATH.")
    if not RECORDER.is_file():
        raise SystemExit(f"Recorder not found: {RECORDER}")
    browser_path = os.environ.get("E2E_CHROME_PATH")
    if browser_path and not Path(browser_path).expanduser().is_file():
        raise SystemExit(f"E2E_CHROME_PATH does not point to a browser executable: {browser_path}")
    if os.name == "nt" and not browser_path:
        raise SystemExit("On Windows, set E2E_CHROME_PATH to your installed Chrome/Chromium executable before capture.")
    if missing:
        raise SystemExit(
            "Install the project dependencies first:\n"
            "  (cd utech-repo/backend && npm ci)\n"
            "  (cd utech-repo/frontend && npm ci)\n"
            "Missing: " + ", ".join(missing)
        )


def local_port(url: str, label: str) -> int:
    parsed = urlparse(url)
    if parsed.scheme != "http" or not parsed.hostname:
        raise SystemExit(f"{label} must be an absolute local HTTP URL: {url}")
    if parsed.hostname not in ("127.0.0.1", "localhost", "::1"):
        raise SystemExit(f"{label} must point to this machine's loopback interface for safe demo capture: {url}")
    if parsed.path not in ("", "/") or parsed.query or parsed.fragment:
        raise SystemExit(f"{label} must not contain a path, query or fragment: {url}")
    return parsed.port or 80


def wait_for_url(url: str, process: subprocess.Popen[bytes], label: str, log_path: Path, timeout: int = 120) -> None:
    deadline = time.monotonic() + timeout
    last_error: Exception | None = None
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"{label} exited with code {process.returncode}.\n{tail(log_path)}")
        try:
            with urlopen(url, timeout=3) as response:
                if 200 <= response.status < 500:
                    print(f"{label} ready: {url}")
                    return
        except (URLError, TimeoutError, OSError) as exc:
            last_error = exc
        time.sleep(1)
    raise RuntimeError(f"Timed out waiting for {label} at {url}: {last_error}\n{tail(log_path)}")


def stop_process(process: subprocess.Popen[bytes] | None, label: str) -> None:
    if process is None or process.poll() is not None:
        return
    print(f"Stopping {label}...")
    process.terminate()
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=5)


def stream_recorder(node: str, env: dict[str, str]) -> int:
    process = subprocess.Popen(
        [node, str(RECORDER)],
        cwd=REPO_ROOT,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        bufsize=1,
    )
    assert process.stdout is not None
    try:
        for line in process.stdout:
            print(line, end="", flush=True)
        return process.wait()
    except KeyboardInterrupt:
        stop_process(process, "screen recorder")
        return 130


def capture_run_dir(from_chapter: int, output_dir: str | Path | None = None) -> Path:
    """Keep a capture isolated from existing footage, including when overridden."""
    if output_dir is not None:
        candidate = Path(output_dir).expanduser()
        if not candidate.is_absolute():
            candidate = REPO_ROOT / candidate
        candidate = candidate.resolve()
        root = OUTPUT_DIR.resolve()
        try:
            relative = candidate.relative_to(root)
        except ValueError as exc:
            raise ValueError(f"--output-dir must stay inside {root}") from exc
        if not relative.parts:
            raise ValueError("--output-dir must be a new subdirectory inside video-output/")
        return candidate
    if from_chapter == 1:
        return OUTPUT_DIR
    return OUTPUT_DIR / f"parts-{from_chapter:02d}-onward"


def existing_capture_artifacts(run_dir: Path) -> list[Path]:
    """Return outputs in this run's target folder that a capture could replace."""
    artifacts: list[Path] = []
    video_dir = run_dir / "full-video"
    for path in video_dir.glob("*"):
        if path.is_file() and path.suffix.lower() in {".mp4", ".webm"} and path.stat().st_size > 0:
            artifacts.append(path)
    screenshots = video_dir / "screenshots"
    if screenshots.is_dir():
        artifacts.extend(path for path in screenshots.glob("*.png") if path.stat().st_size > 0)

    timeline_path = run_dir / "full-timeline.json"
    if timeline_path.is_file():
        try:
            timeline = json.loads(timeline_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            timeline = {}
        if isinstance(timeline, dict) and (
            timeline.get("captions") or timeline.get("screenshots") or timeline.get("chapters")
        ):
            artifacts.append(timeline_path)
    return artifacts


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api", default=os.environ.get("REC_API", "http://127.0.0.1:4109"), help="loopback URL for the disposable demo API")
    parser.add_argument("--ui", default=os.environ.get("REC_UI", "http://127.0.0.1:5190"), help="loopback URL for the local Vite UI")
    parser.add_argument("--no-voiceover", action="store_true", help="use short caption holds instead of TTS-safe pacing")
    parser.add_argument("--speech-wpm", type=int, default=int(os.environ.get("REC_SPEECH_WPM", "135")))
    parser.add_argument("--voice-padding-ms", type=int, default=int(os.environ.get("REC_VOICE_PADDING_MS", "700")))
    parser.add_argument("--startup-timeout", type=int, default=120, help="seconds to wait for each local service")
    parser.add_argument(
        "--from-chapter",
        type=int,
        default=int(os.environ.get("REC_FROM_CHAPTER", "9")),
        help="first numbered chapter to record; earlier chapters only prepare demo data (default: 9)",
    )
    parser.add_argument(
        "--output-dir",
        help="isolated output subdirectory below video-output/ (use a fresh folder to preserve previous captures)",
    )
    parser.add_argument(
        "--overwrite-existing",
        action="store_true",
        help="allow a new capture to replace the timeline, recording, and chapter screenshots in its output directory",
    )
    args = parser.parse_args()
    if args.speech_wpm <= 0 or args.voice_padding_ms < 0 or args.startup_timeout <= 0:
        parser.error("speech WPM/startup timeout must be positive and voice padding cannot be negative")
    if not 1 <= args.from_chapter <= 13:
        parser.error("--from-chapter must be between 1 and 13")
    try:
        run_dir = capture_run_dir(args.from_chapter, args.output_dir)
    except ValueError as exc:
        parser.error(str(exc))
    existing = existing_capture_artifacts(run_dir)
    if existing and not args.overwrite_existing:
        sample = "\n".join(f"  - {path.relative_to(REPO_ROOT).as_posix()}" for path in existing[:6])
        raise SystemExit(
            "Existing actual-screen capture assets were found. Refusing to replace the current recording, "
            "timeline, or screenshots. Use --overwrite-existing only if you intentionally want a fresh "
            f"capture.\n{sample}"
        )

    node = shutil.which("node")
    if not node:
        raise SystemExit("Node.js was not found on PATH.")
    check_prerequisites(node)

    api_url = args.api.rstrip("/")
    ui_url = args.ui.rstrip("/")
    api_port = local_port(api_url, "REC_API")
    ui_port = local_port(ui_url, "REC_UI")
    if api_port == ui_port:
        raise SystemExit("REC_API and REC_UI must use different ports")

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    run_dir.mkdir(parents=True, exist_ok=True)
    logs_dir = run_dir / "run-logs"
    logs_dir.mkdir(parents=True, exist_ok=True)
    backend_log = logs_dir / "backend.log"
    frontend_log = logs_dir / "frontend.log"
    drawings = generate_drawings(run_dir / "sample-pdfs")
    print("Generated disposable sample PDFs:", ", ".join(path.name for path in drawings))

    api_env = os.environ.copy()
    api_env.update({
        "USE_IN_MEMORY_DB": "1",
        "NODE_ENV": "test",
        "PORT": str(api_port),
        "COMPANY_STATE_CODE": "27",
        "JWT_SECRET": "local-video-demo-only-change-before-any-real-deployment",
        "SMTP_HOST": "",
        "SMTP_USER": "",
        "SMTP_PASS": "",
    })
    frontend_env = os.environ.copy()
    frontend_env["NODE_ENV"] = "development"
    frontend_env["API_PROXY_TARGET"] = api_url

    rec_env = os.environ.copy()
    rec_env.update({
        "REC_API": api_url,
        "REC_UI": ui_url,
        "REC_FROM_CHAPTER": str(args.from_chapter),
        "REC_OUTPUT_DIR": str(run_dir),
        "REC_VOICEOVER": "0" if args.no_voiceover else "1",
        "REC_OVERWRITE": "1" if args.overwrite_existing else "0",
        "REC_SPEECH_WPM": str(args.speech_wpm),
        "REC_VOICE_PADDING_MS": str(args.voice_padding_ms),
    })

    api_process: subprocess.Popen[bytes] | None = None
    frontend_process: subprocess.Popen[bytes] | None = None
    try:
        with backend_log.open("wb") as log_file:
            api_process = subprocess.Popen(
                [node, "src/server.js"],
                cwd=BACKEND_DIR,
                env=api_env,
                stdout=log_file,
                stderr=subprocess.STDOUT,
            )
        wait_for_url(f"{api_url}/health", api_process, "in-memory API", backend_log, args.startup_timeout)

        vite_bin = FRONTEND_DIR / "node_modules" / "vite" / "bin" / "vite.js"
        ui_host = urlparse(ui_url).hostname or "127.0.0.1"
        with frontend_log.open("wb") as log_file:
            frontend_process = subprocess.Popen(
                [node, str(vite_bin), "--host", ui_host, "--port", str(ui_port), "--strictPort"],
                cwd=FRONTEND_DIR,
                env=frontend_env,
                stdout=log_file,
                stderr=subprocess.STDOUT,
            )
        wait_for_url(ui_url, frontend_process, "Vite UI", frontend_log, args.startup_timeout)

        print("Recording the running ERP UI (real browser screens, disposable in-memory data).")
        return_code = stream_recorder(node, rec_env)
        if return_code:
            print(f"Recorder exited with code {return_code}.")
            print("--- backend log ---\n" + tail(backend_log))
            print("--- frontend log ---\n" + tail(frontend_log))
            return return_code
        print(f"Capture complete. Review {run_dir / 'full-timeline.json'} and its actual screenshots before narration/rendering.")
        return 0
    except KeyboardInterrupt:
        print("Capture interrupted.")
        return 130
    except Exception as exc:
        print(f"Capture failed: {exc}", file=sys.stderr)
        return 1
    finally:
        stop_process(frontend_process, "Vite UI")
        stop_process(api_process, "in-memory API")


if __name__ == "__main__":
    raise SystemExit(main())
