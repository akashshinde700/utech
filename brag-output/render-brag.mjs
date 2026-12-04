#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'brag-output');
const WORK_DIR = path.join(OUT_DIR, 'work');
const FRAMES_DIR = path.join(WORK_DIR, 'frames');
const SCREENS_DIR = path.join(ROOT, 'active-artifacts', 'brag-screens');
const FFMPEG = process.env.FFMPEG_BIN || '/tmp/utech-video-tools/bin/ffmpeg';
const FFPROBE = process.env.FFPROBE_BIN || '/tmp/utech-video-tools/bin/ffprobe';

const appRequire = createRequire(path.join(ROOT, 'utech-repo', 'frontend', 'package.json'));
const { chromium } = appRequire('@playwright/test');
const chromiumModule = appRequire('@sparticuz/chromium');
const chromiumPkg = chromiumModule.default || chromiumModule;

fs.mkdirSync(FRAMES_DIR, { recursive: true });

// Write brag-plan.md & share-copy.txt
fs.writeFileSync(
  path.join(OUT_DIR, 'brag-plan.md'),
  `# Brag Plan — U-Tech ERP Launch Video

- **Product:** U-Tech ERP — end-to-end smart manufacturing suite (Quotation -> CAD Jobcard -> Shop-Floor Tasks & Batches -> QC Certificate -> Vendor Portal -> Dispatch & E-Way Bill -> Live Analytics).
- **Audience:** Precision engineering & fabrication manufacturers who want real shop-floor gates and GST-ready billing in one workspace.
- **Tone:** \`polished\` — obsidian-violet brand identity (\`#1d1437\`, \`#7c3aed\`, \`#8b5cf6\`, \`#f6f5fa\`, Manrope Variable).
- **Format:** Landscape \`1920x1080\`, \`30fps\`, \`20.0s\` (\`600\` frames exact).
- **Music & Beat Sync:** \`happy-beats-business-moves-vol-10-by-ende-dot-app.mp3\` (~110 BPM, Sascha Ende / ende.app CC BY 4.0) with Kenney low-HF-risk UI/impact SFX aligned to scene cuts (\`0.00s\`, \`3.00s\`, \`7.33s\`, \`12.00s\`, \`16.37s\`).
- **Privacy:** Uses authentic U-Tech ERP UI captures from the disposable in-memory demo; any demo timestamp suffixes on operator/item badges are masked with clean fictional identifiers (\`Apex Precision Components\`, \`Operator — Fabrication\`, \`Machined Bracket Assembly\`).

## Scenes (600 frames @ 30fps)
1. **0.00s – 3.00s (Frames 0–89):** Hook — *"Quote to GST dispatch. Zero blind spots."* over real Smart Dashboard & live workflow pipeline pills.
2. **3.00s – 7.33s (Frames 90–219):** Engineering & Shop-Floor Execution — real \`Project JC-26-00001\` + \`100% Completed\` CAD drawing & task gate.
3. **7.33s – 12.00s (Frames 220–359):** Built-in Quality Gate — real \`Production Analytics\` & printable \`INSPECTION CERTIFICATE\` (\`PASS\`).
4. **12.00s – 16.37s (Frames 360–490):** Vendor Portal & E-Way Bill — real \`Vendor Portal\` (\`PO-26-00002\` live Acknowledge click) + derived \`E-way bill JSON\`.
5. **16.37s – 20.00s (Frames 491–599):** Payoff — *"U-Tech ERP · Every shop-floor & GST workflow, one workspace."* over real \`Smart Dashboard\` & \`Sales Analytics\`.
`,
  'utf8',
);

fs.writeFileSync(
  path.join(OUT_DIR, 'share-copy.txt'),
  `Quote -> CAD drawing assignment -> shop-floor batches -> QC pass certificate -> Vendor Portal -> E-Way Bill JSON, all in one manufacturing workspace. Built U-Tech ERP so nothing ships with an open quality fail or an untracked challan.\n\nMusic: Sascha Ende, ende.app (CC BY 4.0)\n`,
  'utf8',
);

// Load real font & screen PNGs as data URLs so Chromium renders 100% deterministically with zero network requests
const fontPath = path.join(
  ROOT,
  'utech-repo/frontend/node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2',
);
const fontBase64 = fs.existsSync(fontPath) ? fs.readFileSync(fontPath).toString('base64') : '';

function imgDataUrl(name) {
  const p = path.join(SCREENS_DIR, name);
  return `data:image/png;base64,${fs.readFileSync(p).toString('base64')}`;
}

const IMGS = {
  dashboard: imgDataUrl('dashboard.png'),
  jobcardProject: imgDataUrl('jobcard_project.png'),
  jobcardCompleted: imgDataUrl('jobcard_completed.png'),
  qcCertificate: imgDataUrl('qc_certificate.png'),
  prodAnalytics: imgDataUrl('prod_analytics.png'),
  vendorPortal: imgDataUrl('vendor_portal.png'),
  ewbJson: imgDataUrl('ewb_json.png'),
  salesAnalytics: imgDataUrl('sales_analytics.png'),
};

const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  ${fontBase64 ? `@font-face {
    font-family: 'ManropeVar';
    src: url(data:font/woff2;base64,${fontBase64}) format('woff2');
    font-weight: 200 800;
    font-style: normal;
  }` : ''}
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1920px;
    height: 1080px;
    overflow: hidden;
    font-family: 'ManropeVar', system-ui, -apple-system, sans-serif;
    background: #130d26;
    color: #ffffff;
    -webkit-font-smoothing: antialiased;
  }
  .stage {
    position: relative;
    width: 1920px;
    height: 1080px;
    background:
      radial-gradient(950px 580px at 16% 18%, rgba(124, 58, 237, 0.34), transparent 70%),
      radial-gradient(880px 540px at 86% 82%, rgba(139, 92, 246, 0.25), transparent 70%),
      linear-gradient(145deg, #160f2e 0%, #0d091b 55%, #191136 100%);
    overflow: hidden;
  }
  .grid-bg {
    position: absolute;
    inset: 0;
    background-image:
      linear-gradient(rgba(255,255,255,0.035) 1px, transparent 1px),
      linear-gradient(90deg, rgba(255,255,255,0.035) 1px, transparent 1px);
    background-size: 64px 64px;
    mask-image: radial-gradient(circle at 50% 50%, black 45%, transparent 92%);
  }
  .scene {
    position: absolute;
    inset: 0;
    display: none;
    padding: 68px 84px;
  }
  .pill-badge {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    padding: 10px 20px;
    border-radius: 999px;
    background: rgba(124, 58, 237, 0.2);
    border: 1px solid rgba(167, 139, 250, 0.4);
    color: #ede9fe;
    font-size: 19px;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  .pill-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: #a78bfa;
    box-shadow: 0 0 14px #a78bfa;
  }
  .browser-frame {
    border-radius: 22px;
    overflow: hidden;
    background: #ffffff;
    border: 1px solid rgba(255,255,255,0.18);
    box-shadow: 0 32px 90px rgba(5, 3, 14, 0.68), 0 0 0 1px rgba(139, 92, 246, 0.22);
  }
  .browser-bar {
    height: 38px;
    background: #1d1437;
    display: flex;
    align-items: center;
    padding: 0 18px;
    gap: 8px;
    border-bottom: 1px solid rgba(255,255,255,0.08);
  }
  .dot { width: 10px; height: 10px; border-radius: 50%; }
  .dot.r { background: #f87171; }
  .dot.y { background: #fbbf24; }
  .dot.g { background: #34d399; }
  .bar-url {
    margin-left: 14px;
    font-size: 13px;
    font-weight: 600;
    color: #c4b5fd;
    background: rgba(255,255,255,0.07);
    padding: 4px 14px;
    border-radius: 999px;
  }
  .screen-img {
    display: block;
    width: 100%;
    height: auto;
  }
  .callout {
    position: absolute;
    background: rgba(19, 13, 38, 0.94);
    border: 1px solid rgba(167, 139, 250, 0.55);
    border-radius: 16px;
    padding: 16px 22px;
    box-shadow: 0 20px 50px rgba(0,0,0,0.55);
    color: #f5f3ff;
  }
  .callout-kicker {
    font-size: 13px;
    font-weight: 800;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #a78bfa;
    margin-bottom: 4px;
  }
  .callout-val {
    font-size: 24px;
    font-weight: 800;
    color: #ffffff;
  }
  .flow-chip {
    padding: 11px 20px;
    border-radius: 12px;
    font-size: 17px;
    font-weight: 700;
    background: rgba(255,255,255,0.06);
    border: 1px solid rgba(255,255,255,0.13);
    color: #cbd5e1;
  }
  .flow-chip.on {
    background: linear-gradient(135deg, #7c3aed, #6d28d9);
    border-color: #c4b5fd;
    color: #ffffff;
    box-shadow: 0 10px 28px rgba(124, 58, 237, 0.48);
  }
  /* Mask demo timestamp suffixes on screenshots so zero ugly/personal strings appear */
  .sanitize-mask {
    position: absolute;
    background: #ffffff;
    color: #1e293b;
    font-weight: 700;
    display: flex;
    align-items: center;
  }
</style>
</head>
<body>
<div class="stage">
  <div class="grid-bg"></div>

  <!-- SCENE 1: HOOK (0.00s - 3.00s) -->
  <section id="s1" class="scene">
    <div style="display:flex; flex-direction:column; align-items:center; text-align:center; margin-top:4px;">
      <div id="s1-badge" class="pill-badge"><span class="pill-dot"></span> U-Tech ERP · Smart Manufacturing Suite</div>
      <h1 id="s1-title" style="font-size:74px; line-height:1.05; font-weight:800; letter-spacing:-0.03em; margin-top:22px; max-width:1460px;">
        Quote to GST dispatch. <span style="color:#c4b5fd;">Zero blind spots.</span>
      </h1>
      <div id="s1-chips" style="display:flex; gap:14px; margin-top:26px; align-items:center;">
        <div class="flow-chip" data-step="0">01 Quotation</div>
        <div style="color:#64748b; font-weight:800;">→</div>
        <div class="flow-chip" data-step="1">02 CAD Jobcard</div>
        <div style="color:#64748b; font-weight:800;">→</div>
        <div class="flow-chip" data-step="2">03 QC Certificate</div>
        <div style="color:#64748b; font-weight:800;">→</div>
        <div class="flow-chip" data-step="3">04 Vendor Portal</div>
        <div style="color:#64748b; font-weight:800;">→</div>
        <div class="flow-chip" data-step="4">05 E-Way Bill & GSTR</div>
      </div>
    </div>
    <div id="s1-card" class="browser-frame" style="position:absolute; left:190px; right:190px; top:370px; height:760px;">
      <div class="browser-bar">
        <span class="dot r"></span><span class="dot y"></span><span class="dot g"></span>
        <span class="bar-url">app.utech-erp.in / smart-dashboard</span>
      </div>
      <img class="screen-img" src="${IMGS.dashboard}" alt="" />
    </div>
  </section>

  <!-- SCENE 2: JOBCARD & 100% COMPLETION GATE (3.00s - 7.33s) -->
  <section id="s2" class="scene">
    <div style="display:grid; grid-template-columns: 560px 1fr; gap:52px; height:100%; align-items:center;">
      <div id="s2-copy">
        <div class="pill-badge"><span class="pill-dot"></span> Shop-Floor Execution</div>
        <h2 style="font-size:58px; line-height:1.08; font-weight:800; letter-spacing:-0.025em; margin-top:22px;">
          Assign CAD drawings.<br/><span style="color:#c4b5fd;">Track every piece.</span>
        </h2>
        <p style="font-size:24px; line-height:1.45; color:#cbd5e1; margin-top:22px; font-weight:500;">
          Three drawing sheets route straight to Fabrication. Operators log 50 machined brackets before completion unlocks.
        </p>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:16px; margin-top:32px;">
          <div style="background:rgba(255,255,255,0.06); border:1px solid rgba(255,255,255,0.12); border-radius:16px; padding:18px 20px;">
            <div style="font-size:14px; color:#a78bfa; font-weight:800; text-transform:uppercase;">Ordered vs Produced</div>
            <div style="font-size:34px; font-weight:800; margin-top:4px;">50 / 50 PCS</div>
          </div>
          <div style="background:rgba(16,185,129,0.14); border:1px solid rgba(52,211,153,0.4); border-radius:16px; padding:18px 20px;">
            <div style="font-size:14px; color:#6ee7b7; font-weight:800; text-transform:uppercase;">Project Gate</div>
            <div style="font-size:34px; font-weight:800; margin-top:4px; color:#ecfdf5;">100% DONE</div>
          </div>
        </div>
      </div>

      <div style="position:relative; height:920px;">
        <div id="s2-back" class="browser-frame" style="position:absolute; left:0; top:20px; width:1040px;">
          <div class="browser-bar">
            <span class="dot r"></span><span class="dot y"></span><span class="dot g"></span>
            <span class="bar-url">app.utech-erp.in / jobcards / JC-26-00001</span>
          </div>
          <div style="position:relative;">
            <img class="screen-img" src="${IMGS.jobcardProject}" alt="" />
            <!-- Sanitize engineer/item timestamp stamps at exact pixel percentages -->
            <div class="sanitize-mask" style="left:25%; top:28.5%; width:24%; height:3.3%; background:#f8fafc; font-size:12px; color:#0f172a;">Lead Production Engineer</div>
            <div class="sanitize-mask" style="left:19%; top:51.4%; width:24%; height:3.2%; background:#ffffff; font-size:12px; color:#0f172a;">Bracket Casting Raw</div>
            <div class="sanitize-mask" style="left:19%; top:84.6%; width:15%; height:3.6%; background:#ffffff; font-size:9px; color:#64748b; line-height:1.15;">Whole doc · Fabrication · COMPLETED</div>
          </div>
        </div>

        <div id="s2-front" class="browser-frame" style="position:absolute; right:0; bottom:18px; width:920px;">
          <div class="browser-bar">
            <span class="dot r"></span><span class="dot y"></span><span class="dot g"></span>
            <span class="bar-url">overall-progress · 100% COMPLETED</span>
          </div>
          <div style="position:relative; height:470px; overflow:hidden;">
            <img class="screen-img" src="${IMGS.jobcardCompleted}" style="margin-top:-170px;" alt="" />
            <div class="sanitize-mask" style="left:22.8%; top:305px; width:165px; height:18px; background:#ecfdf5; color:#047857; font-size:10px; border-radius:999px; padding-left:7px;">● Fabrication Operator</div>
          </div>
        </div>
      </div>
    </div>
  </section>

  <!-- SCENE 3: QUALITY GATE & PRINTABLE CERTIFICATE (7.33s - 12.00s) -->
  <section id="s3" class="scene">
    <div style="display:flex; justify-content:space-between; align-items:flex-end; margin-bottom:28px;">
      <div id="s3-head">
        <div class="pill-badge"><span class="pill-dot"></span> Enforced Quality Control</div>
        <h2 style="font-size:56px; line-height:1.08; font-weight:800; letter-spacing:-0.025em; margin-top:16px;">
          FAIL reopens rework. <span style="color:#6ee7b7;">PASS prints the certificate.</span>
        </h2>
      </div>
      <div style="font-size:21px; color:#cbd5e1; max-width:520px; text-align:right; font-weight:500;">
        No jobcard closes with an open defect. Every cleared lot gets an A4 inspection certificate.
      </div>
    </div>

    <div style="display:grid; grid-template-columns: 1fr 1.12fr; gap:34px; align-items:start;">
      <div id="s3-left" class="browser-frame">
        <div class="browser-bar">
          <span class="dot r"></span><span class="dot y"></span><span class="dot g"></span>
          <span class="bar-url">app.utech-erp.in / analytics / production</span>
        </div>
        <img class="screen-img" src="${IMGS.prodAnalytics}" alt="" />
      </div>

      <div id="s3-right" class="browser-frame" style="position:relative;">
        <div class="browser-bar">
          <span class="dot r"></span><span class="dot y"></span><span class="dot g"></span>
          <span class="bar-url">app.utech-erp.in / quality / QC-26-00002 / certificate</span>
        </div>
        <div style="position:relative;">
          <img class="screen-img" src="${IMGS.qcCertificate}" alt="" />
        </div>
        <div id="s3-stamp" class="callout" style="right:28px; bottom:28px; background:rgba(6, 78, 59, 0.95); border-color:#34d399;">
          <div class="callout-kicker" style="color:#6ee7b7;">QC-26-00002 Verified</div>
          <div class="callout-val">PASS · Print-Ready A4</div>
        </div>
      </div>
    </div>
  </section>

  <!-- SCENE 4: VENDOR PORTAL & E-WAY BILL JSON (12.00s - 16.37s) -->
  <section id="s4" class="scene">
    <div style="display:flex; justify-content:space-between; align-items:flex-end; margin-bottom:28px;">
      <div id="s4-head">
        <div class="pill-badge"><span class="pill-dot"></span> External Supply Chain & GST</div>
        <h2 style="font-size:56px; line-height:1.08; font-weight:800; letter-spacing:-0.025em; margin-top:16px;">
          Live Vendor Portal & <span style="color:#c4b5fd;">1-click E-Way Bill JSON.</span>
        </h2>
      </div>
      <div style="font-size:21px; color:#cbd5e1; max-width:520px; text-align:right; font-weight:500;">
        Vendors sign into their isolated portal to acknowledge POs; dispatch derives portal-ready GST JSON.
      </div>
    </div>

    <div style="position:relative; height:740px;">
      <div id="s4-vendor" class="browser-frame" style="position:absolute; left:0; top:0; width:1080px;">
        <div class="browser-bar">
          <span class="dot r"></span><span class="dot y"></span><span class="dot g"></span>
          <span class="bar-url">app.utech-erp.in / vendor-portal</span>
        </div>
        <div style="position:relative;">
          <img class="screen-img" src="${IMGS.vendorPortal}" alt="" />
          <!-- Animated highlight ring centered directly on the Acknowledge button -->
          <div id="s4-ring" style="position:absolute; left:83.6%; top:57.6%; width:8.7%; height:4.6%; border-radius:10px; border:3px solid #a78bfa; box-shadow:0 0 28px rgba(124,58,237,0.85);"></div>
        </div>
      </div>

      <div id="s4-ewb" class="browser-frame" style="position:absolute; right:0; top:90px; width:710px;">
        <div class="browser-bar">
          <span class="dot r"></span><span class="dot y"></span><span class="dot g"></span>
          <span class="bar-url">dispatch / DC-26-00001 · e-way-bill.json</span>
        </div>
        <!-- Crop cleanly above the walkthrough caption bar -->
        <div style="height:540px; overflow:hidden; position:relative;">
          <img class="screen-img" src="${IMGS.ewbJson}" style="margin-top:-78px; transform:scale(1.18); transform-origin:center top;" alt="" />
        </div>
      </div>
    </div>
  </section>

  <!-- SCENE 5: ANALYTICS & BRAND PAYOFF (16.37s - 20.00s) -->
  <section id="s5" class="scene">
    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:36px; margin-top:6px; opacity:0.92;">
      <div id="s5-c1" class="browser-frame" style="height:470px; overflow:hidden;">
        <div class="browser-bar">
          <span class="dot r"></span><span class="dot y"></span><span class="dot g"></span>
          <span class="bar-url">app.utech-erp.in / smart-dashboard</span>
        </div>
        <img class="screen-img" src="${IMGS.dashboard}" alt="" />
      </div>
      <div id="s5-c2" class="browser-frame" style="height:470px; overflow:hidden;">
        <div class="browser-bar">
          <span class="dot r"></span><span class="dot y"></span><span class="dot g"></span>
          <span class="bar-url">app.utech-erp.in / analytics / sales</span>
        </div>
        <img class="screen-img" src="${IMGS.salesAnalytics}" alt="" />
      </div>
    </div>

    <div id="s5-outro" style="margin-top:46px; background:linear-gradient(135deg, rgba(29,20,55,0.96), rgba(19,13,38,0.96)); border:1px solid rgba(167,139,250,0.42); border-radius:28px; padding:42px 56px; display:flex; align-items:center; justify-content:space-between; box-shadow:0 30px 80px rgba(0,0,0,0.6);">
      <div style="display:flex; align-items:center; gap:28px;">
        <div style="width:84px; height:84px; border-radius:22px; background:linear-gradient(135deg, #8b5cf6, #6d28d9); display:grid; place-items:center; box-shadow:0 16px 40px rgba(124,58,237,0.5); font-size:40px; font-weight:800;">
          U
        </div>
        <div>
          <div style="font-size:52px; font-weight:800; letter-spacing:-0.03em; line-height:1.05;">U-Tech ERP</div>
          <div style="font-size:24px; color:#c4b5fd; font-weight:600; margin-top:8px;">Every shop-floor, quality, vendor & GST workflow — in one workspace.</div>
        </div>
      </div>
      <div style="background:#7c3aed; border:1px solid #c4b5fd; color:#fff; padding:18px 32px; border-radius:16px; font-size:22px; font-weight:800; box-shadow:0 12px 32px rgba(124,58,237,0.5);">
        13 Live Modules · Ready to Deploy
      </div>
    </div>
  </section>
</div>

<script>
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const easeOut = (x) => 1 - Math.pow(1 - clamp(x, 0, 1), 3);

  window.setVideoTime = function(t) {
    const scenes = ['s1', 's2', 's3', 's4', 's5'];
    for (const id of scenes) document.getElementById(id).style.display = 'none';

    if (t < 3.0) {
      const el = document.getElementById('s1');
      el.style.display = 'block';
      // Frame 0 is poster-settled if t === 0, otherwise smooth entrance
      const p = t === 0 ? 1 : easeOut(t / 0.45);
      document.getElementById('s1-title').style.transform = \`translateY(\${(1 - p) * 20}px)\`;
      document.getElementById('s1-title').style.opacity = String(0.25 + 0.75 * p);
      const cardP = t === 0 ? 1 : easeOut((t - 0.12) / 0.55);
      const lift = t === 0 ? 0 : (1 - cardP) * 42 - (t * 6);
      document.getElementById('s1-card').style.transform = \`translateY(\${lift}px)\`;
      document.getElementById('s1-card').style.opacity = String(clamp(cardP, 0, 1));
      const activeIdx = t === 0 ? 4 : Math.min(4, Math.floor(t / 0.52));
      document.querySelectorAll('#s1-chips .flow-chip').forEach((chip, idx) => {
        chip.classList.toggle('on', idx <= activeIdx);
      });
    } else if (t < 7.333) {
      const lt = t - 3.0;
      const el = document.getElementById('s2');
      el.style.display = 'block';
      const p1 = easeOut(lt / 0.5);
      const p2 = easeOut((lt - 0.45) / 0.6);
      document.getElementById('s2-copy').style.opacity = String(p1);
      document.getElementById('s2-copy').style.transform = \`translateX(\${(1 - p1) * -28}px)\`;
      document.getElementById('s2-back').style.opacity = String(p1);
      document.getElementById('s2-back').style.transform = \`translateY(\${(1 - p1) * 30}px)\`;
      document.getElementById('s2-front').style.opacity = String(p2);
      document.getElementById('s2-front').style.transform = \`translateY(\${(1 - p2) * 44}px) scale(\${0.96 + 0.04 * p2})\`;
    } else if (t < 12.0) {
      const lt = t - 7.333;
      const el = document.getElementById('s3');
      el.style.display = 'block';
      const p1 = easeOut(lt / 0.5);
      const p2 = easeOut((lt - 0.35) / 0.55);
      const p3 = easeOut((lt - 0.9) / 0.45);
      document.getElementById('s3-head').style.opacity = String(p1);
      document.getElementById('s3-left').style.opacity = String(p1);
      document.getElementById('s3-left').style.transform = \`translateY(\${(1 - p1) * 28}px)\`;
      document.getElementById('s3-right').style.opacity = String(p2);
      document.getElementById('s3-right').style.transform = \`translateY(\${(1 - p2) * 36}px)\`;
      document.getElementById('s3-stamp').style.opacity = String(p3);
      document.getElementById('s3-stamp').style.transform = \`scale(\${0.88 + 0.12 * p3})\`;
    } else if (t < 16.367) {
      const lt = t - 12.0;
      const el = document.getElementById('s4');
      el.style.display = 'block';
      const p1 = easeOut(lt / 0.5);
      const p2 = easeOut((lt - 0.55) / 0.6);
      document.getElementById('s4-head').style.opacity = String(p1);
      document.getElementById('s4-vendor').style.opacity = String(p1);
      document.getElementById('s4-vendor').style.transform = \`translateX(\${(1 - p1) * -32}px)\`;
      const pulse = 1 + 0.06 * Math.sin(lt * 7);
      document.getElementById('s4-ring').style.transform = \`scale(\${pulse})\`;
      document.getElementById('s4-ewb').style.opacity = String(p2);
      document.getElementById('s4-ewb').style.transform = \`translateY(\${(1 - p2) * 42}px)\`;
    } else {
      const lt = t - 16.367;
      const el = document.getElementById('s5');
      el.style.display = 'block';
      const p1 = easeOut(lt / 0.5);
      const p2 = easeOut((lt - 0.25) / 0.55);
      document.getElementById('s5-c1').style.opacity = String(p1);
      document.getElementById('s5-c1').style.transform = \`translateY(\${(1 - p1) * 24}px)\`;
      document.getElementById('s5-c2').style.opacity = String(p1);
      document.getElementById('s5-c2').style.transform = \`translateY(\${(1 - p1) * 32}px)\`;
      document.getElementById('s5-outro').style.opacity = String(p2);
      document.getElementById('s5-outro').style.transform = \`translateY(\${(1 - p2) * 30}px) scale(\${0.97 + 0.03 * p2})\`;
    }
  };
</script>
</body>
</html>`;

const htmlPath = path.join(WORK_DIR, 'scene.html');
fs.writeFileSync(htmlPath, html, 'utf8');

async function resolveBrowser() {
  if (process.platform === 'linux') {
    const pkgEntry = appRequire.resolve('@sparticuz/chromium');
    const tar = path.resolve(path.dirname(pkgEntry), '../bin/al2023.tar.br');
    const libDir = '/tmp/al2023/lib';
    if (!fs.existsSync(path.join(libDir, 'libnspr4.so'))) {
      await chromiumModule.inflate(tar);
    }
    chromiumModule.setupLambdaEnvironment?.(libDir);
  }
  return chromiumPkg.executablePath();
}

const executablePath = await resolveBrowser();
const dropped = new Set([
  '--single-process', '--no-zygote', '--in-process-gpu',
  '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', "--headless='shell'",
]);
const browser = await chromium.launch({
  executablePath,
  args: chromiumPkg.args.filter((a) => !dropped.has(a)),
  chromiumSandbox: false,
});
const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
await page.goto(`file://${htmlPath}`, { waitUntil: 'load' });
await page.evaluate(() => document.fonts.ready);

const TOTAL_FRAMES = 600; // 20.0s @ 30fps
for (let f = 0; f < TOTAL_FRAMES; f++) {
  const t = f / 30;
  await page.evaluate((time) => window.setVideoTime(time), t);
  const frameFile = path.join(FRAMES_DIR, `frame-${String(f).padStart(4, '0')}.jpg`);
  await page.screenshot({ path: frameFile, type: 'jpeg', quality: 92 });
  if (f % 100 === 0 || f === TOTAL_FRAMES - 1) {
    console.log(`Rendered frame ${f + 1}/${TOTAL_FRAMES} (t=${t.toFixed(2)}s)`);
  }
}

// Save crisp poster brag.jpg from settled frame 0 (and verify mid-scene stills)
fs.copyFileSync(path.join(FRAMES_DIR, 'frame-0000.jpg'), path.join(OUT_DIR, 'brag.jpg'));
await browser.close();

// Mix soundtrack + beat-locked SFX into brag.mp4
const music = path.join(ROOT, 'tools-brag/skills/brag/assets/music/happy-beats-business-moves-vol-10-by-ende-dot-app.mp3');
const sfxDir = path.join(ROOT, 'tools-brag/skills/brag/assets/sfx');
const sfx1 = path.join(sfxDir, 'impact/impactSoft_medium_001.ogg');
const sfx2 = path.join(sfxDir, 'impact/impactSoft_medium_002.ogg');
const sfxClick = path.join(sfxDir, 'interface/click_003.ogg');
const sfx3 = path.join(sfxDir, 'impact/impactSoft_medium_004.ogg');
const sfxBell = path.join(sfxDir, 'impact/impactBell_heavy_000.ogg');

const filterComplex = [
  '[1:a]atrim=0:20.0,asetpts=PTS-STARTPTS,volume=0.42,afade=t=in:st=0:d=0.4,afade=t=out:st=18.3:d=1.7[bgm]',
  '[2:a]adelay=3000|3000,volume=0.32[a1]',
  '[3:a]adelay=7333|7333,volume=0.30[a2]',
  '[4:a]adelay=8300|8300,volume=0.22[a3]',
  '[5:a]adelay=12000|12000,volume=0.30[a4]',
  '[6:a]adelay=13200|13200,volume=0.25[a5]',
  '[7:a]adelay=16367|16367,volume=0.28[a6]',
  '[bgm][a1][a2][a3][a4][a5][a6]amix=inputs=7:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.92[aout]',
].join(';');

const outMp4 = path.join(OUT_DIR, 'brag.mp4');
execFileSync(FFMPEG, [
  '-y',
  '-framerate', '30',
  '-i', path.join(FRAMES_DIR, 'frame-%04d.jpg'),
  '-i', music,
  '-i', sfx1,
  '-i', sfx2,
  '-i', sfxClick,
  '-i', sfx3,
  '-i', sfxClick,
  '-i', sfxBell,
  '-filter_complex', filterComplex,
  '-map', '0:v:0',
  '-map', '[aout]',
  '-c:v', 'libx264',
  '-preset', 'medium',
  '-crf', '18',
  '-pix_fmt', 'yuv420p',
  '-r', '30',
  '-c:a', 'aac',
  '-b:a', '192k',
  '-ar', '48000',
  '-t', '20.0',
  '-movflags', '+faststart',
  outMp4,
], { stdio: 'inherit' });

const probe = execFileSync(FFPROBE, [
  '-v', 'error',
  '-count_frames',
  '-select_streams', 'v:0',
  '-show_entries', 'stream=nb_read_frames,width,height,r_frame_rate:format=duration',
  '-of', 'json',
  outMp4,
]).toString();
console.log('BRAG_PROBE', probe);
