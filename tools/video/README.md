# UTech actual-screen training video pipeline

This workflow continues the UTech walkthrough from the **real application UI**. By default, Playwright runs earlier workflow steps only in an unrecorded disposable demo context so later transactions have real data, then starts recording at chapter 09. It does not replace completed footage from chapters 01–08. Each recorded chapter includes an unedited PNG from the live app; the final render uses the browser capture, not drawn or synthesized ERP screens. Use `--from-chapter 1` only when you intentionally want a fresh full course. The Python helpers use only the standard library and require Python 3.10+.

## What's in this repo now

- [`video-output/record-full-flow.mjs`](../../video-output/record-full-flow.mjs) — browser-driven capture of the actual UTech ERP, including the later vendor, dispatch, returns, portal and reports chapters.
- `tools-brag` — pinned Brag Agent Skill submodule, used for storyboarding a short promo/teaser from the real screens. The Brag skill defaults to no narration; leave its `--voice` option off so the long-form narration comes from OmniVoice instead of Brag's built-in Kokoro path.
- `prepare_omnivoice.py` — turns the captured caption/narration timeline into the official OmniVoice batch JSONL and optionally invokes `omnivoice-infer-batch`.
- `render_walkthrough.py` — aligns those WAVs to the real browser recording, writes an MP4 and a sidecar SRT.
- `split_chapters.py` — exports chapter MP4/SRT files; by default it exports chapter 09 onward.

Generated recordings, model files, narration WAVs and renders belong in ignored `video-output/`/`brag-output/` folders, not Git. Do not commit voice references or model checkpoints.

## Capture the real ERP screens

Use only the disposable in-memory demo database for this recorder. Do not point it at a production database or a real ERP server.

Install the repo's npm dependencies once:

```bash
cd utech-repo/backend && npm ci
cd ../frontend && npm ci
```

Start the two local processes in separate terminals from the repo root:

```bash
# Terminal 1 — isolated in-memory demo API (auto-seeds demo data)
cd utech-repo/backend
USE_IN_MEMORY_DB=1 NODE_ENV=test PORT=4109 COMPANY_STATE_CODE=27 SMTP_HOST= SMTP_USER= SMTP_PASS= npm start
```

```bash
# Terminal 2 — UI, proxying /api to the demo API
cd utech-repo/frontend
API_PROXY_TARGET=http://127.0.0.1:4109 npm run dev -- --host 0.0.0.0 --port 5190 --strictPort
```

Then, from the repository root, capture only chapter 09 onward. The one-command runner starts and stops an isolated in-memory API/UI, runs the earlier business flow without recording it (to create realistic transactions), and generates the sample drawing PDFs automatically. A fresh continuation folder protects existing recordings; use `--output-dir` to choose another new folder under `video-output/`:

```bash
python tools/video/capture.py --from-chapter 9 --output-dir video-output/reviewed-09-onward --no-voiceover
```

Omit `--output-dir` to use the standard `video-output/parts-09-onward/` folder. To capture a different continuation point, use `--from-chapter 10` (or another numbered chapter). The runner refuses to reuse a populated output folder unless `--overwrite-existing` is explicitly supplied; do not use that option for a review recapture that should preserve previous footage.

Or keep the two services in separate terminals, generate the required sample drawings, and run the recorder directly:

```bash
python tools/video/make_demo_drawings.py
# Optional: use a locally installed Chrome/Chromium instead of the packaged Linux browser.
# E2E_CHROME_PATH=/path/to/chrome
REC_FROM_CHAPTER=9 REC_VOICEOVER=1 node video-output/record-full-flow.mjs
```

On Windows, point Playwright at the installed browser (the bundled `@sparticuz/chromium` binary is Linux-only), then run the capture:

```powershell
$env:E2E_CHROME_PATH = "$env:ProgramFiles\Google\Chrome\Application\chrome.exe"
python tools/video/capture.py
```

On PowerShell, use `$env:REC_VOICEOVER = '1'` to call the recorder directly. The recorder honors `REC_API` and `REC_UI`; defaults are `http://127.0.0.1:4109` and `http://127.0.0.1:5190`. On Linux, it extracts the bundled Chromium AL2023 compatibility libraries before launch and links an `ffmpeg` found on `PATH` into Playwright's versioned video cache; no separate browser-library install is required.

A chapter-09 continuation writes into the isolated `video-output/parts-09-onward/` folder: a `.webm`, `full-timeline.json`, `full-setup.json`, and actual UI screenshots under `full-video/screenshots/`. Existing course files and the root-level timeline are left untouched. Chapters 01–08 are exercised only in an unrecorded setup context; the continuation timeline, screenshots and video contain only chapters 09–13. `REC_VOICEOVER=1` lengthens each visible caption to leave a natural speaking window. Tune it with `REC_SPEECH_WPM` (default 135; lower means more time) and `REC_VOICE_PADDING_MS` (default 700). The runner intentionally refuses non-loopback API/UI URLs and always sets the backend to the disposable in-memory test database.

## Generate narration with OmniVoice

Install OmniVoice in its own Python environment from [k2-fsa/OmniVoice](https://github.com/k2-fsa/OmniVoice). Follow its README to install the PyTorch build matching your GPU/OS first, then install the repo package. Choose the narration language and voice mode explicitly before synthesis; the example below uses Hindi (`hi`) only as an example, not as a project default:

```bash
pip install git+https://github.com/k2-fsa/OmniVoice.git@4d5ed0f0621507e8aebd4560bde316549e85c553
```

The OmniVoice model weights are downloaded by OmniVoice at runtime and are **not** stored in this repo. For best Hindi pronunciation, export and review the narration in Devanagari before synthesis (and before capturing screenshots, wait for toast notifications to dismiss, use clean demo names without raw timestamps, and verify each chapter screenshot lands on its intended page):

```bash
python tools/video/prepare_omnivoice.py \
  --timeline video-output/parts-09-onward/full-timeline.json \
  --export-script video-output/parts-09-onward/narration-script.json
```

Edit the exported `text` values if you want polished spoken Hindi (the UI captions remain unchanged). Then generate the batch manifest and WAVs:

```bash
python tools/video/prepare_omnivoice.py \
  --timeline video-output/parts-09-onward/full-timeline.json \
  --script video-output/parts-09-onward/narration-script.json \
  --language-id hi \
  --auto-voice \
  --speed 1.0 \
  --output-dir video-output/parts-09-onward/narration \
  --run
```

For synthesis, choose exactly one voice mode: `--auto-voice`, `--instruct`, or `--ref-audio`. To clone a voice, supply a short reference owned by you or used with the speaker's informed permission, plus its transcript when available:

```bash
python tools/video/prepare_omnivoice.py \
  --timeline video-output/parts-09-onward/full-timeline.json \
  --script video-output/parts-09-onward/narration-script.json \
  --language-id hi --speed 1.0 \
  --ref-audio video-output/my-consented-voice.wav \
  --ref-text "Reference transcript in the same language." \
  --run
```

No reference audio or model weights are included. Voice cloning must be authorized; do not clone someone else's voice without consent.

## Render the final MP4 and SRT

Install FFmpeg (both `ffmpeg` and `ffprobe` must be on `PATH`), then run:

```bash
python tools/video/render_walkthrough.py \
  --timeline video-output/parts-09-onward/full-timeline.json \
  --audio-dir video-output/parts-09-onward/narration/audio \
  --script video-output/parts-09-onward/narration-script.json \
  --output video-output/parts-09-onward/utech-erp-part-09-onward.mp4
```

The renderer checks every narration file and verifies that each clip fits its recorded caption window before mixing; it will not silently cut off speech. If it reports overflow, re-record with `REC_VOICEOVER=1` and a lower `REC_SPEECH_WPM`, then re-synthesize. The SRT is written beside the MP4.

Export the later chapters (chapter 09 through the end) as separate actual-screen parts:

```bash
python tools/video/split_chapters.py \
  --timeline video-output/parts-09-onward/full-timeline.json \
  --video video-output/parts-09-onward/utech-erp-part-09-onward.mp4 \
  --script video-output/parts-09-onward/narration-script.json \
  --from-chapter 9
```

Outputs are `video-output/parts-09-onward/part-09-vendor-flow.mp4` through `part-13-complete-reports.mp4` with matching SRTs. To match a different numbering in an existing training series, change `--from-chapter` or adjust the chapter mapping in the timeline before splitting.

## Brag: make a short promo from those real screens

Brag is an Agent Skill, not a Python TTS library. Its pinned source is in `tools-brag/`. Initialize the pinned submodule, then install/enable `tools-brag/skills/brag/` in your coding agent:

```bash
git submodule update --init --recursive tools-brag
```

Invoke the skill from the repo and explicitly direct it to use the Playwright PNGs/recording as the visual source:

```text
/brag --tone polished --format landscape --duration 20
Use only real UTech ERP browser screenshots and screen-capture clips in video-output/parts-09-onward/full-video/ as product visuals. Do not redraw or invent UI. Keep Brag's own voice off; any narration is a separate OmniVoice track with language and voice chosen explicitly.
```

The Brag skill's own requirements are Node.js 22+, FFmpeg and Hyperframes CLI; the ERP capture itself uses the repo's Node 20.19+ app dependencies. Brag's short teaser can be rendered into `brag-output/`; the long training walkthrough remains the screen recording mixed with the separately selected OmniVoice narration by `render_walkthrough.py`. This keeps the tools in their intended roles: Brag for the story/teaser, OmniVoice for narration, and Playwright for authentic screens.

## Preserve completed parts when continuing

The normal `--from-chapter 9` run records only chapters 09–13 into `video-output/parts-09-onward/`; it plays chapters 01–08 in a disposable, unrecorded context only to seed their dependent transactions. Existing MP4s, audio and the root-level `full-timeline.json` are not read as output targets or replaced. Keep the user's completed files untouched and treat Google Drive v3 exports as references to verify, not as evidence that this workspace has already produced the new continuation. The chapter splitter requires a populated Playwright timeline with captured-screen evidence; do not mark mockups or static title cards as `actualScreens`.

`capture.py` and the direct recorder refuse to overwrite assets inside the selected run folder. `--overwrite-existing` / `REC_OVERWRITE=1` are explicit opt-ins for replacing that folder's current capture only. The root-level `utech-erp-full-walkthrough.mp4` is never used as an output target.
