// Full ERP walkthrough recorder — 13 chapters + full module coverage, one run.
// Records the UI at 1600x1000 (webm per attempt in full-video/), keeps a chapter
// timeline in full-timeline.json and every created id in full-setup.json.
// Every chapter carries an on-screen Hinglish caption (same overlay as
// frontend/e2e/walkthrough-update.spec.js) so the video is self-explanatory.
//
// Chapters:
//   00 setup                — API-only seeding (users, items)
//   01 foundation           — sign-in + MASTERS TOUR (parties, items, users, roles,
//                             departments, processes, machines, BOM)
//   01b metal-calculator    — weight/rate calculator for any section
//   02 quotation            — quote -> sent -> accepted -> convert to invoice
//   03 project-form         — jobcard + 3 drawing PDFs + engineer
//   04 assignment           — PE hands the drawing to the Fabrication head
//   05 task-progress        — head -> task -> operator completes -> assignment closes
//                             + operator home (My Projects) view
//   06 production-stock     — batch consumes raw stock, books 50 finished pcs
//                             + production plan + shifts
//   07 defect-flow          — FAIL inspection reopens, rework clears with PASS
//                             + quality certificate
//   08 jobwork              — customer material inward -> challan -> receive back
//   09 vendor-flow          — VWO -> PO -> approve -> GRN -> purchase return
//                             + purchase suggestions + back orders
//   10 dispatch-invoice     — invoice -> challan -> e-way bill JSON
//   11 sales-return-expense — 5 pcs back from customer + expense booked
//                             + customer 360 (party overview)
//   12 vendor-portal        — vendor login, scorecard, PO acknowledgement
//   13 complete-reports     — project completes, reports, receivables aging,
//                             4 analytics pages, GST ITC + email outbox + dashboard
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Resolve browser packages from the frontend's lockfile/install. This keeps the
// recorder reproducible without a second, drifting set of Playwright packages.
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const parsedFromChapter = Number.parseInt(process.env.REC_FROM_CHAPTER || '9', 10);
if (!Number.isInteger(parsedFromChapter) || parsedFromChapter < 1 || parsedFromChapter > 13) {
  throw new Error(`REC_FROM_CHAPTER must be an integer from 1 to 13; received ${process.env.REC_FROM_CHAPTER}`);
}
const FROM_CHAPTER = parsedFromChapter;
const RUN_DIR = process.env.REC_OUTPUT_DIR
  ? path.resolve(process.env.REC_OUTPUT_DIR)
  : FROM_CHAPTER === 1
    ? ROOT
    : path.join(ROOT, `parts-${String(FROM_CHAPTER).padStart(2, '0')}-onward`);
function chapterNumber(id) {
  const match = String(id).match(/^(\d{2})[a-z]?-/);
  return match ? Number(match[1]) : null;
}
function isCaptureChapter(id) {
  const number = chapterNumber(id);
  return number !== null && number >= FROM_CHAPTER;
}
const appRequire = createRequire(path.resolve(ROOT, '../utech-repo/frontend/package.json'));
const { chromium: _chromium } = appRequire('@playwright/test');
const chromiumModule = appRequire('@sparticuz/chromium');
const chromiumPkg = chromiumModule.default || chromiumModule;

async function resolveBrowserExecutable(localBrowser) {
  if (localBrowser) return localBrowser;

  // On Debian/Ubuntu, the serverless Chromium package's optional AL2023 bundle
  // supplies NSS/NSPR libraries (libnspr4.so, libnss3.so) absent from this image.
  // Extract and register those bundled compatibility libs explicitly rather
  // than assuming the host is an AWS or Vercel runtime.
  if (process.platform === 'linux') {
    const packageEntry = appRequire.resolve('@sparticuz/chromium');
    const compatibilityTar = path.resolve(path.dirname(packageEntry), '../bin/al2023.tar.br');
    const compatibilityLibDir = path.join(os.tmpdir(), 'al2023', 'lib');
    const nsprLibrary = path.join(compatibilityLibDir, 'libnspr4.so');
    if (!fs.existsSync(nsprLibrary)) {
      if (!fs.existsSync(compatibilityTar) || typeof chromiumModule.inflate !== 'function') {
        throw new Error(`Bundled Chromium compatibility libraries not found: ${compatibilityTar}`);
      }
      await chromiumModule.inflate(compatibilityTar);
    }
    if (!fs.existsSync(nsprLibrary)) {
      throw new Error(`Bundled Chromium compatibility archive did not provide ${nsprLibrary}`);
    }
    chromiumModule.setupLambdaEnvironment?.(compatibilityLibDir);
  }

  return chromiumPkg.executablePath();
}

function findExecutableOnPath(name) {
  for (const directory of (process.env.PATH || '').split(path.delimiter)) {
    if (!directory) continue;
    const candidate = path.join(directory, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch { /* continue searching PATH */ }
  }
  return null;
}

function ensurePlaywrightFfmpeg() {
  const corePackagePath = appRequire.resolve('playwright-core/package.json');
  const coreRoot = path.dirname(corePackagePath);
  const browserManifest = JSON.parse(fs.readFileSync(path.join(coreRoot, 'browsers.json'), 'utf8'));
  const ffmpegDescriptor = browserManifest.browsers.find((entry) => entry.name === 'ffmpeg');
  if (!ffmpegDescriptor) throw new Error('The installed Playwright package has no FFmpeg browser descriptor.');
  const revision = (ffmpegDescriptor.revisionOverrides || {})[process.platform] || ffmpegDescriptor.revision;
  const registrySetting = process.env.PLAYWRIGHT_BROWSERS_PATH;
  let registryRoot;
  if (registrySetting === '0') registryRoot = path.join(coreRoot, '.local-browsers');
  else if (registrySetting) registryRoot = path.resolve(registrySetting);
  else if (process.platform === 'linux') registryRoot = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'ms-playwright');
  else if (process.platform === 'darwin') registryRoot = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  else if (process.platform === 'win32') registryRoot = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'ms-playwright');
  else throw new Error(`Playwright video recording is unsupported on ${process.platform}.`);

  const executableName = process.platform === 'win32'
    ? 'ffmpeg-win64.exe'
    : process.platform === 'darwin'
      ? 'ffmpeg-mac'
      : 'ffmpeg-linux';
  const expected = path.join(registryRoot, `ffmpeg-${revision}`, executableName);
  if (fs.existsSync(expected)) return expected;

  const source = process.env.FFMPEG_PATH
    ? (path.isAbsolute(process.env.FFMPEG_PATH)
      ? process.env.FFMPEG_PATH
      : findExecutableOnPath(process.env.FFMPEG_PATH))
    : findExecutableOnPath(process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  if (!source || !fs.existsSync(source)) {
    throw new Error(
      `Playwright video recording needs FFmpeg at ${expected}. Put ffmpeg on PATH or set FFMPEG_PATH. ` +
      'The official installer is `npx playwright install ffmpeg`.',
    );
  }
  fs.mkdirSync(path.dirname(expected), { recursive: true });
  try {
    fs.symlinkSync(source, expected, 'file');
  } catch (error) {
    if (error.code === 'EEXIST') return expected;
    if (process.platform === 'win32' && ['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) {
      fs.copyFileSync(source, expected);
    } else {
      throw new Error(`Could not link FFmpeg for Playwright video recording: ${error.message}`);
    }
  }
  console.log(`PLAYWRIGHT_FFMPEG ${expected} → ${source}`);
  return expected;
}

// Ports are overridable so recording always targets a disposable local stack.
const API = process.env.REC_API || 'http://127.0.0.1:4109';
const UI = process.env.REC_UI || 'http://127.0.0.1:5190';
// fileURLToPath is portable on Windows; URL.pathname would leave a /C:/ prefix.
const PDFS = path.join(RUN_DIR, 'sample-pdfs');
const VIDEO_DIR = path.join(RUN_DIR, 'full-video');
const SCREENSHOT_DIR = path.join(VIDEO_DIR, 'screenshots');
const TIMELINE_PATH = path.join(RUN_DIR, 'full-timeline.json');
const SETUP_PATH = path.join(RUN_DIR, 'full-setup.json');
fs.mkdirSync(VIDEO_DIR, { recursive: true });
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

function existingCaptureArtifacts() {
  const found = [];
  for (const entry of fs.readdirSync(VIDEO_DIR, { withFileTypes: true })) {
    if (entry.isFile() && /\.(?:mp4|webm)$/i.test(entry.name)) found.push(path.join(VIDEO_DIR, entry.name));
  }
  if (fs.existsSync(SCREENSHOT_DIR)) {
    for (const entry of fs.readdirSync(SCREENSHOT_DIR, { withFileTypes: true })) {
      if (entry.isFile() && /\.png$/i.test(entry.name)) found.push(path.join(SCREENSHOT_DIR, entry.name));
    }
  }
  const timelinePath = TIMELINE_PATH;
  if (fs.existsSync(timelinePath)) {
    try {
      const previous = JSON.parse(fs.readFileSync(timelinePath, 'utf8'));
      if (previous.chapters?.length || previous.captions?.length || previous.screenshots?.length) found.push(timelinePath);
    } catch { /* malformed/incomplete remnants are not treated as completed footage */ }
  }
  return found;
}

const priorCaptureAssets = existingCaptureArtifacts();
if (priorCaptureAssets.length && process.env.REC_OVERWRITE !== '1') {
  console.error(
    'Existing actual-screen capture assets found; refusing to re-record or replace the timeline/screenshots. ' +
    'Set REC_OVERWRITE=1 only if you intentionally want a new full capture.\n' +
    priorCaptureAssets.slice(0, 6).map((item) => `  - ${path.relative(ROOT, item)}`).join('\n'),
  );
  process.exit(2);
}

const AUTH = {
  admin: { email: 'admin@utech.local', password: 'Admin@123' },
  vendor: { email: 'vendor@utech.local', password: 'Vendor@123' },
};

let started = Date.now();
let activeChapterId = null;
let recordingStarted = false;
const timeline = {
  schemaVersion: 2,
  actualScreens: true,
  capture: {
    width: 1600,
    height: 1000,
    source: 'Playwright recording of the running UTech ERP UI',
    fromChapter: FROM_CHAPTER,
  },
  chapters: [],
  captions: [],
  screenshots: [],
  setup: {},
};
async function stamp(id) {
  activeChapterId = id;
  if (!isCaptureChapter(id)) {
    console.log(`CHAPTER ${id} setup-only (not recorded; continuing at chapter ${String(FROM_CHAPTER).padStart(2, '0')})`);
    return;
  }
  if (!recordingStarted) await beginRecording();
  timeline.chapters.push({ id, startMs: Date.now() - started });
  console.log(`CHAPTER ${id} start ${((Date.now() - started) / 1000).toFixed(1)}s`);
}
function endOf(id) {
  const ch = timeline.chapters.find((c) => c.id === id);
  if (ch) ch.endMs = Date.now() - started;
  console.log(`CHAPTER ${id} end ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

async function loginToken(email, password) {
  const r = await fetch(`${API}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!r.ok) throw new Error(`login ${email}: ${r.status} ${await r.text()}`);
  return (await r.json()).token;
}

async function api(token, method, url, body) {
  const r = await fetch(`${API}${url}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`API ${method} ${url} -> ${r.status}: ${text.slice(0, 220)}`);
  return text ? JSON.parse(text) : null;
}

const DEMO = { admin: { token: null, user: null } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let page, ctx, browser;

async function beginRecording() {
  if (recordingStarted) return;
  if (!browser) throw new Error('Cannot begin screen recording before Chromium is launched.');
  ensurePlaywrightFfmpeg();
  if (ctx) await ctx.close();
  ctx = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    recordVideo: { dir: VIDEO_DIR, size: { width: 1600, height: 1000 } },
  });
  page = await ctx.newPage();
  page.setDefaultTimeout(30000);
  page.setDefaultNavigationTimeout(90000);
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) console.log('NAV →', frame.url());
  });
  started = Date.now();
  timeline.recordingStartedAt = new Date(started).toISOString();
  recordingStarted = true;
  // Start the selected segment from a real signed-in screen; the setup chapters
  // may have run in an unrecorded context to populate the isolated demo data.
  await uiLogin(AUTH.admin.email, AUTH.admin.password);
}

async function waitForErpScreen(pathname) {
  const main = page.locator('main');
  const heading = main.locator('h1, .pd-title').first();
  if (!recordingStarted || !isCaptureChapter(activeChapterId)) {
    // Setup-only routes include print/certificate views without a normal page
    // heading. Allow the page/data requests to settle, but never record them.
    const hasHeading = await heading.waitFor({ state: 'visible', timeout: 4000 })
      .then(() => true)
      .catch(() => false);
    if (hasHeading) {
      await page.waitForFunction(() => {
        const content = document.querySelector('main');
        return content && !content.querySelector('[role="status"], .animate-pulse, .skeleton');
      }, null, { timeout: 8000 }).catch(() => {});
    }
    await sleep(900);
    return;
  }
  await heading.waitFor({ state: 'visible', timeout: 20000 });
  const rawExpectedPath = new URL(pathname, UI).pathname;
  const canonicalAliases = {
    '/production': '/production/batches',
    '/shifts': '/production/shifts',
  };
  const acceptablePaths = [rawExpectedPath, canonicalAliases[rawExpectedPath]].filter(Boolean);
  await page.waitForFunction((allowedPaths) => {
    const content = document.querySelector('main');
    const title = content?.querySelector('h1, .pd-title')?.textContent?.trim();
    if (!title || !allowedPaths.includes(window.location.pathname)) return false;
    if (content.querySelector('.animate-pulse, .skeleton')) return false;
    const statusBlocks = [...content.querySelectorAll('[role="status"]')];
    const stillLoading = statusBlocks.some((el) => /loading|deriving/i.test(el.textContent || '') || el.querySelector('.skeleton, .animate-spin'));
    return !stillLoading;
  }, acceptablePaths, { timeout: 30000 });
  await sleep(300);
  const title = (await heading.textContent())?.trim();
  if (!title) throw new Error(`ERP route ${pathname} rendered without a visible page title.`);
  console.log(`ERP_SCREEN ${pathname} :: ${title}`);
}

async function spaNavigate(pathname) {
  const target = new URL(pathname, UI);
  if (target.origin !== new URL(page.url()).origin) {
    throw new Error(`SPA navigation must stay on the ERP origin: ${target.href}`);
  }
  if (target.href === page.url()) return;
  await page.evaluate((href) => {
    const next = new URL(href, window.location.href);
    window.history.pushState({}, '', `${next.pathname}${next.search}${next.hash}`);
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
  }, target.href);
}

async function go(pathname) {
  await clearCaption();
  await spaNavigate(pathname);
  await waitForErpScreen(pathname);
  if (recordingStarted && isCaptureChapter(activeChapterId)) {
    const cue = [...timeline.captions].reverse().find((item) => item.chapterId === activeChapterId);
    await captureChapterScreen(activeChapterId, cue?.id || null);
  }
}

// On-screen Hinglish caption. Each cue is timestamped for OmniVoice/SRT, and
// the first cue in each chapter saves an unedited screenshot of the real UI.
async function clearCaption() {
  if (!page) return;
  await page.evaluate(() => {
    const box = document.getElementById('walkthrough-caption');
    if (box) box.remove();
  }).catch(() => {});
}

function narrationSafeWaitMs(text, minimumWait) {
  if (process.env.REC_VOICEOVER !== '1') return minimumWait;
  const parsedWpm = Number(process.env.REC_SPEECH_WPM || 135);
  const parsedPadding = Number(process.env.REC_VOICE_PADDING_MS || 700);
  const wordsPerMinute = Number.isFinite(parsedWpm) && parsedWpm > 0 ? parsedWpm : 135;
  const paddingMs = Number.isFinite(parsedPadding) && parsedPadding >= 0 ? parsedPadding : 700;
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(minimumWait, Math.ceil((words * 60000) / wordsPerMinute + paddingMs));
}

async function captureChapterScreen(chapterId, cueId) {
  if (!chapterId || timeline.screenshots.some((screen) => screen.chapterId === chapterId)) return;
  const safeName = chapterId.replace(/[^a-zA-Z0-9_-]+/g, '-');
  const absolutePath = path.join(SCREENSHOT_DIR, `${safeName}.png`);
  try {
    await page.screenshot({ path: absolutePath, animations: 'disabled' });
    const relativePath = path.relative(ROOT, absolutePath).split(path.sep).join('/');
    timeline.screenshots.push({ chapterId, cueId, path: relativePath, capturedAtMs: Date.now() - started });
    const chapter = timeline.chapters.find((item) => item.id === chapterId);
    if (chapter) chapter.screenshot = relativePath;
  } catch (error) {
    console.warn(`SCREENSHOT_SKIP ${chapterId}: ${error.message}`);
  }
}

async function caption(text, wait = 2600) {
  if (!recordingStarted || !isCaptureChapter(activeChapterId)) {
    // Earlier chapters still exercise the UI to prepare realistic demo data;
    // preserve their deliberate pauses for frontend/API requests to settle.
    await sleep(wait);
    return;
  }
  await page.evaluate((message) => {
    let box = document.getElementById('walkthrough-caption');
    if (!box) {
      box = document.createElement('div');
      box.id = 'walkthrough-caption';
      Object.assign(box.style, {
        position: 'fixed', zIndex: '2147483647', bottom: '18px', left: '50%',
        transform: 'translateX(-50%)', background: 'rgba(13, 25, 44, .94)', color: '#fff',
        padding: '14px 24px', borderRadius: '12px', maxWidth: '88vw', textAlign: 'center',
        font: '600 19px Arial, sans-serif', boxShadow: '0 4px 20px #0005', pointerEvents: 'none',
      });
      document.body.appendChild(box);
    }
    box.textContent = message;
  }, text);

  const cue = {
    id: `caption-${String(timeline.captions.length + 1).padStart(3, '0')}`,
    chapterId: activeChapterId || 'uncategorized',
    text,
    startMs: Date.now() - started,
    endMs: null,
    durationMs: null,
  };
  timeline.captions.push(cue);
  // Screenshot capture is deferred to the next go() so each chapter's evidence
  // is an ERP route, never about:blank or the preceding chapter's page.
  await sleep(narrationSafeWaitMs(text, wait));
  cue.endMs = Date.now() - started;
  cue.durationMs = cue.endMs - cue.startMs;
  await clearCaption();
  console.log(`CAPTION ${cue.id} ${cue.chapterId} ${cue.startMs}-${cue.endMs}ms`);
}

// Switch personas through the ERP's visible sign-in screen, keeping the
// signed-in UI shell on screen instead of navigating through about:blank.
async function openLoginScreen() {
  await clearCaption();
  const current = new URL(page.url());
  const origin = new URL(UI).origin;
  if (current.origin === origin) await spaNavigate('/login');
  else await page.goto(`${UI}/login`, { waitUntil: 'domcontentloaded' });
  await page.locator('#login-email').waitFor({ state: 'visible', timeout: 20000 });
}

async function switchUser(account) {
  if (!account?.email || !account?.password) {
    throw new Error('UI persona switch requires the demo account email and password.');
  }
  const currentEmail = await page.evaluate(() => {
    try {
      const raw = window.localStorage.getItem('utech.user');
      return raw ? JSON.parse(raw)?.email || null : null;
    } catch {
      return null;
    }
  }).catch(() => null);
  if (currentEmail && currentEmail.toLowerCase() === account.email.toLowerCase()) {
    return;
  }
  await uiLogin(account.email, account.password);
}

async function uiLogin(email, password) {
  await openLoginScreen();
  await page.locator('#login-email').fill(email);
  await page.locator('#login-password').fill(password);
  await page.locator('button[type="submit"]').click();
  const appOrigin = new URL(UI).origin;
  await page.waitForURL((url) => url.origin === appOrigin && (url.pathname === '/' || url.pathname === '/vendor-portal'), { timeout: 30000 });
  await page.locator('header button[aria-label="Account menu"]').waitFor({ state: 'visible', timeout: 20000 });
  console.log(`ERP_SIGN_IN ${email}`);
}

// SearchableSelect: click the trigger, filter, pick the first matching option
async function pickOption(id, searchText, optionText) {
  const trigger = page.locator(`#${id}`).locator('..').locator('button[aria-haspopup="listbox"], [role="combobox"]').first();
  await trigger.click({ timeout: 10000 });
  await sleep(400);
  await page.getByRole('combobox', { name: /filter/i }).last().fill(searchText);
  await sleep(1200);
  const opt = page.getByRole('option').filter({ hasText: optionText || searchText }).first();
  await opt.click({ timeout: 8000 });
  await sleep(600);
}

async function jsClick(text, { exact = false } = {}) {
  // prefer the actual button — text= can match a non-interactive ancestor
  const btn = page.locator(exact ? `button:text-is("${text}")` : `button:has-text("${text}")`).first();
  if (await btn.count()) {
    await btn.click({ force: true, timeout: 15000 });
    await sleep(700);
    return;
  }
  const loc = page.locator(exact ? `text="${text}"` : `text=${text}`).first();
  await loc.click({ force: true, timeout: 15000 });
  await sleep(700);
}

async function main() {
  // CH 00 uses API-only demo seeding; finish it before opening the recorded
  // browser context so the final training video never starts with a blank page.
  const demoSetupStartedAt = Date.now();
  let partyId, vendorPartyId, customerPartyId;
  console.log('CHAPTER 00-setup start (API-only, not shown in the video)');
  {
    const adminT = await loginToken(AUTH.admin.email, AUTH.admin.password);
    DEMO.admin = {
      token: adminT, user: await api(adminT, 'GET', '/api/auth/me'),
      email: AUTH.admin.email, password: AUTH.admin.password,
    };

    const roles = await api(adminT, 'GET', '/api/roles?pageSize=200');
    const roleList = roles.items || roles;
    const depts = await api(adminT, 'GET', '/api/departments?pageSize=200');
    const deptList = depts.items || depts;
    const fab = deptList.find((d) => d.name === 'Fabrication');
    const peRole = roleList.find((r) => r.name === 'Project Engineer');
    const headRole = roleList.find((r) => r.name === 'Department Head');
    const operatorRole = roleList.find((r) => /^operator$/i.test(r.name));
    if (!fab || !peRole || !headRole || !operatorRole) {
      throw new Error('Required demo department/roles are missing; confirm in-memory ERP seeding completed.');
    }
    const stamp_ = Date.now();
    const pe = await api(adminT, 'POST', '/api/users', {
      name: `Chain Engineer ${stamp_}`, email: `chain.pe.${stamp_}@demo.utech`,
      password: 'Demo@1234', roleId: peRole.id,
    });
    const head = await api(adminT, 'POST', '/api/users', {
      name: `Chain Head ${stamp_}`, email: `chain.head.${stamp_}@demo.utech`,
      password: 'Demo@1234', roleId: headRole.id, departmentId: fab.id,
    });
    const operator = await api(adminT, 'POST', '/api/users', {
      name: `Chain Operator ${stamp_}`, email: `chain.op.${stamp_}@demo.utech`,
      password: 'Demo@1234', roleId: operatorRole.id, departmentId: fab.id,
    });
    const rawItem = await api(adminT, 'POST', '/api/items', {
      name: `Bracket Casting Raw ${stamp_}`, code: `RAW-${stamp_}`, type: 'RAW_MATERIAL',
      uomCode: 'PCS', salePrice: 220, costPrice: 180,
    });
    // opening stock for the raw casting (batch completion consumes it)
    await api(adminT, 'POST', '/api/stock/adjust', {
      itemId: rawItem.id, qty: 500, notes: 'Opening stock — castings received from foundry',
    });
    const vendorItem = await api(adminT, 'POST', '/api/items', {
      name: `Bracket Machining Service ${stamp_}`, code: `SVC-${stamp_}`, type: 'SERVICE',
      uomCode: 'PCS', salePrice: 150, costPrice: 100,
    });
    const finishedItem = await api(adminT, 'POST', '/api/items', {
      name: `Machined Bracket Assembly ${stamp_}`, code: `FIN-${stamp_}`, type: 'FINISHED',
      uomCode: 'PCS', salePrice: 950, costPrice: 500, currentStock: 0,
    });
    const parties = await api(adminT, 'GET', '/api/parties?pageSize=100');
    const partyList = parties.items || parties;
    const customer = partyList.find((p) => /Sample Customer/.test(p.name));
    const vendorP = partyList.find((p) => /XYZ Traders/.test(p.name));
    customerPartyId = customer.id;
    vendorPartyId = vendorP.id;
    partyId = customerPartyId;

    const peT = await loginToken(pe.email, 'Demo@1234');
    const headT = await loginToken(head.email, 'Demo@1234');
    const opT = await loginToken(operator.email, 'Demo@1234');
    const vendorToken = await loginToken(AUTH.vendor.email, AUTH.vendor.password);
    DEMO.pe = {
      token: peT, user: await api(peT, 'GET', '/api/auth/me'),
      email: pe.email, password: 'Demo@1234',
    };
    DEMO.head = {
      token: headT, user: await api(headT, 'GET', '/api/auth/me'),
      email: head.email, password: 'Demo@1234',
    };
    DEMO.op = {
      token: opT, user: await api(opT, 'GET', '/api/auth/me'),
      email: operator.email, password: 'Demo@1234',
    };
    DEMO.vendorToken = vendorToken;

    Object.assign(timeline.setup, {
      peId: pe.id, headId: head.id, operatorId: operator.id,
      rawItemId: rawItem.id, vendorItemId: vendorItem.id, finishedItemId: finishedItem.id,
      customerPartyId, vendorPartyId, stamp_,
    });
    console.log('SETUP', JSON.stringify(timeline.setup));
  }
  timeline.setupDurationMs = Date.now() - demoSetupStartedAt;
  console.log(`CHAPTER 00-setup end ${timeline.setupDurationMs}ms (API-only)`);

  // @sparticuz/chromium ships a Linux/Lambda build and its single-process flags
  // hang a long desktop session, while Angle+SwiftShader throttles backdrop-blur
  // screencast compositing to ~0.2-3 fps. Filter both out when using the bundled
  // binary, or prefer a local browser when named.
  const localBrowser = process.env.E2E_CHROME_PATH || '';
  const executablePath = await resolveBrowserExecutable(localBrowser);
  const droppedChromiumArgs = new Set([
    '--single-process',
    '--no-zygote',
    '--in-process-gpu',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    "--headless='shell'",
  ]);
  browser = await _chromium.launch({
    executablePath,
    args: localBrowser
      ? []
      : chromiumPkg.args.filter((a) => !droppedChromiumArgs.has(a)),
    chromiumSandbox: false,
  });
  // Do not record or overwrite chapters before REC_FROM_CHAPTER. The UI flows
  // still run in this throwaway context so later workflows have real seeded
  // documents; the video context is created only at the selected chapter.
  ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  page = await ctx.newPage();
  page.setDefaultTimeout(30000);
  page.setDefaultNavigationTimeout(90000);
  started = Date.now();
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) console.log('NAV →', frame.url());
  });

  // ================= CH 01 — foundation + masters tour =================
  await stamp('01-foundation');
  {
    await switchUser(AUTH.admin);
    await caption('UTech ERP me admin se login kiya. Ab pehle masters dekhte hain — parties aur items.', 2800);
    await go('/parties');
    await sleep(1400);
    await caption('Parties: customer aur vendor master. GSTIN, address aur contact sab yahan maintain hote hain.', 2800);
    await go('/items');
    await sleep(1400);
    await caption('Items: raw material, service aur finished goods — rate, stock aur UOM ke saath.', 2800);
    // full masters tour: users, roles, departments, processes, machines, BOM
    await go('/users');
    await sleep(1400);
    await caption('Users: operator se admin tak, role aur department ke saath user management.', 2600);
    await go('/roles');
    await sleep(1400);
    await caption('Roles: har role ki permissions alag — login idhar hi banayi jaati hain.', 2600);
    await go('/departments');
    await sleep(1400);
    await caption('Departments: Fabrication jaise shops, apne heads aur processes ke saath.', 2600);
    await go('/processes');
    await sleep(1400);
    await caption('Process Master: department ke process steps — task progress isi par chalta hai.', 2600);
    await go('/machines');
    await sleep(1400);
    await caption('Machines: shop floor ki machines ka master.', 2600);
    await go('/boms');
    await sleep(1400);
    await caption('BOM: kisi finished item ko banane ke liye kitna raw material lagega.', 2600);
  }
  endOf('01-foundation');

  // ================= CH 01b — metal calculator =================
  await stamp('01b-metal-calculator');
  {
    await go('/metal-calculator');
    await sleep(1600);
    await caption('Metal Calculator: section ka weight aur rate turant nikaalein.', 2600);
    // pick the first shape, fill its dimension fields, then Calculate
    await page.locator('button[type="button"]').filter({ hasText: /round|bar|sheet|plate|pipe|square|flat|hex/i })
      .first().click({ timeout: 8000 }).catch(() => {});
    await sleep(900);
    const dims = page.locator('fieldset input');
    const dcount = await dims.count().catch(() => 0);
    for (let i = 0; i < Math.min(dcount, 4); i++) {
      await dims.nth(i).fill('25').catch(() => {});
    }
    await sleep(500);
    await page.locator('button').filter({ hasText: /calculate/i }).last().click({ timeout: 8000 }).catch(() => {});
    await sleep(2000);
    await caption('Size, metal aur rate daalne par weight per meter/meter length mil jaata hai.', 2800);
  }
  endOf('01b-metal-calculator');

  // ================= CH 02 — quotation =================
  await stamp('02-quotation');
  let quotation = null; let quoteInvoice = null;
  {
    await caption('Sales shuru hota hai quotation se — customer ko rate bhejne se pehle.', 2600);
    await go('/quotations/new');
    await pickOption('quotation-party', 'Sample Customer', 'Sample Customer').catch(() => {});
    // the form starts with zero lines — click Add Item, then fill the row
    await jsClick('Add Item').catch(() => {});
    await sleep(400);
    await page.locator('input[placeholder="Part name"]').first().fill('Emergency spare bracket set').catch(() => {});
    await page.locator('input[placeholder="Qty"]').first().fill('2').catch(() => {});
    await page.locator('input[placeholder="Rate"]').first().fill('1500').catch(() => {});
    await sleep(400);
    await page.locator('button[type="submit"]').first().click();
    await sleep(2600);
    // land on the quotation view
    await page.waitForURL(/\/quotations\/\d+/, { timeout: 15000 }).catch(() => {});
    const qs = await api(DEMO.admin.token, 'GET', '/api/quotations?pageSize=10');
    quotation = (qs.items || qs)[0] || null;
    if (!quotation) throw new Error('quotation not created');
    timeline.setup.quotationId = quotation.id;
    // DRAFT -> SENT -> APPROVED
    await go(`/quotations/${quotation.id}`);
    await caption('Quotation draft ready — ise customer ko bhejte hain (Mark as Sent).', 2600);
    await jsClick('Mark as Sent').catch(() => {});
    try { await api(DEMO.admin.token, 'PUT', `/api/quotations/${quotation.id}`, { status: 'SENT' }); } catch {}
    await sleep(1000);
    await go(`/quotations/${quotation.id}`);
    await jsClick('Accept').catch(() => {});
    try { await api(DEMO.admin.token, 'PUT', `/api/quotations/${quotation.id}`, { status: 'APPROVED' }); } catch {}
    await sleep(1200);
    await caption('Customer ne quote accept kar liya — ab ise invoice me convert karte hain.', 2600);
    // APPROVED -> convert to invoice (confirm dialog navigates to the new invoice)
    await go(`/quotations/${quotation.id}`);
    await jsClick('Convert to Invoice').catch(() => {});
    const convertDialog = page.getByRole('dialog');
    const convertDialogVisible = await convertDialog.getByText('Convert to invoice?', { exact: true })
      .waitFor({ state: 'visible', timeout: 5000 })
      .then(() => true)
      .catch(() => false);
    if (convertDialogVisible) {
      await convertDialog.getByRole('button', { name: 'Convert', exact: true }).click();
      await page.waitForURL(/\/invoices\/\d+/, { timeout: 15000 }).catch(() => {});
    }
    const m = page.url().match(/\/invoices\/(\d+)/);
    if (m) quoteInvoice = { id: Number(m[1]) };
    if (!quoteInvoice) {
      const invs = await api(DEMO.admin.token, 'GET', '/api/invoices?pageSize=20');
      quoteInvoice = (invs.items || invs).find((i) => i.quotationId === quotation.id) || null;
    }
    if (!quoteInvoice) {
      quoteInvoice = await api(DEMO.admin.token, 'POST', `/api/quotations/${quotation.id}/convert`);
    }
    timeline.setup.quoteInvoiceId = quoteInvoice.id;
    console.log('QUOTATION', quotation.id, 'INVOICE', quoteInvoice.id);
    await go(`/invoices/${quoteInvoice.id}`);
    await caption('Convert se quotation ki lines seedha invoice me aa gayi — dobara typing nahi.', 2800);
    await sleep(1400);
  }
  endOf('02-quotation');

  // ================= CH 03 — project form =================
  await stamp('03-project-form');
  let jobcard = null;
  {
    await caption('Ab customer ka project banate hain — Jobcard. Drawing PDFs bhi isi me lagte hain.', 2800);
    await go('/jobcards/new');
    await pickOption('jc-party', 'Sample Customer', 'Sample Customer').catch(() => {});
    await pickOption('jc-engineer', 'Chain Engineer', 'Chain Engineer').catch(() => {});
    const qty = page.locator('#jc-qtyOrdered');
    if (await qty.count()) { await qty.fill('50'); }
    const hasRow = await page.locator('tbody tr button[aria-haspopup="listbox"]').first().isVisible().catch(() => false);
    if (!hasRow) await jsClick('Add material');
    const trigger = page.locator('tbody tr').first().locator('button[aria-haspopup="listbox"]').first();
    await trigger.click({ timeout: 15000 });
    await sleep(500);
    await page.getByRole('combobox', { name: /filter/i }).last().fill('Bracket Casting Raw');
    await sleep(1200);
    await page.getByRole('option').filter({ hasText: 'Bracket Casting Raw' }).first().click();
    await sleep(500);
    await page.getByLabel('Line 1 quantity').fill('120');
    await caption('Material line me raw casting 120 pcs — production me consume hoga.', 2600);
    // upload three drawings into the Drawing Documents category cards (the LAST
    // three file inputs; earlier ones belong to material lines)
    const fileInputs = page.locator('input[type="file"]');
    const count = await fileInputs.count();
    if (count < 3) throw new Error('expected category file inputs on jobcard form');
    await fileInputs.nth(count - 3).setInputFiles(path.join(PDFS, 'assembly-drawing.pdf'));
    await sleep(500);
    await fileInputs.nth(count - 2).setInputFiles(path.join(PDFS, 'subpart-drawing.pdf'));
    await sleep(500);
    await fileInputs.nth(count - 1).setInputFiles(path.join(PDFS, 'bracket-drawing.pdf'));
    await sleep(1500);
    await caption('Teen drawing PDFs upload ho gayi — assembly, subpart aur bracket.', 2600);
    await page.locator('button[type="submit"]').first().click();
    await sleep(2600);
    const jcs = await api(DEMO.admin.token, 'GET', '/api/jobcards?pageSize=5');
    jobcard = (jcs.items || [])[0] || null;
    if (!jobcard) throw new Error('jobcard not created');
    // status + engineer binding (fallback for the select above)
    try {
      await api(DEMO.admin.token, 'PUT', `/api/jobcards/${jobcard.id}`, {
        status: 'IN_PROGRESS', projectEngineerId: timeline.setup.peId,
      });
    } catch {}
    timeline.setup.jobcardId = jobcard.id;
    console.log('JOBARD', jobcard.id, jobcard.number);
    await go(`/jobcards/${jobcard.id}`);
    await caption('Jobcard ban gaya — project engineer assigned, drawings attached, status IN_PROGRESS.', 3000);
    await sleep(1500);
  }
  endOf('03-project-form');

  // ================= CH 04 — assignment =================
  await stamp('04-assignment');
  let assignment = null;
  {
    await switchUser(DEMO.pe);
    await caption('Project Engineer login — drawing ko Fabrication head ko assign karte hain.', 2800);
    await go(`/jobcards/${jobcard.id}`);
    const cardAssign = page.locator('button:has-text("Assign")').first();
    await cardAssign.waitFor({ state: 'visible', timeout: 25000 }).catch(async (e) => {
      console.log('DBG url:', page.url());
      throw e;
    });
    await sleep(800);
    await cardAssign.click();
    const viewerAssign = page.locator('button:has-text("Assign whole document")');
    await viewerAssign.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
    await viewerAssign.or(page.locator('button:has-text("Assign all")')).last().click({ timeout: 8000 }).catch(() => {});
    await sleep(1600);
    const assignDialog = page.locator('[role="dialog"][aria-modal="true"]', { hasText: 'Departments' });
    await assignDialog.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
    await assignDialog.locator('label', { hasText: 'Fabrication' }).first().click().catch(() => {});
    await sleep(1200);
    await assignDialog.locator('[role="radiogroup"][aria-label*="Fabrication"] input[type="radio"]').first().check().catch(() => {});
    await sleep(500);
    await assignDialog.locator('button:has-text("Assign Work")').click();
    await expect2Hidden(assignDialog);
    await sleep(800);
    await caption('Assignment ban gayi — head ko drawing mil gayi, due date aur priority ke saath.', 2800);
    // deterministic verify + API fallback
    const lists = await api(DEMO.admin.token, 'GET', '/api/assignments?pageSize=10');
    const rows = lists.items || lists;
    assignment = rows.find((a) => a.status === 'ASSIGNED') || null;
    if (!assignment) {
      const atts = await api(DEMO.pe.token, 'GET', `/api/attachments/JOBCARD/${jobcard.id}`);
      const att = (Array.isArray(atts) ? atts : atts.items || [])[0];
      assignment = await api(DEMO.pe.token, 'POST', '/api/assignments', {
        attachmentId: att.id, assignedToId: Number(timeline.setup.headId),
        pageNumbers: [1], priority: 'HIGH', dueDate: '2026-12-15',
        instructions: 'Cut and machine per DWG-919 sheet 1; inspect before release.',
      });
    }
    timeline.setup.assignmentId = assignment.id;
    console.log('ASSIGNMENT', assignment.id);
    // the head immediately sees the project through the chain
    await switchUser(DEMO.head);
    await go('/assignments');
    await sleep(1600);
    await caption('Department Head ka view — uski assignments ki list, isi se shop ka kaam shuru hota hai.', 2800);
    await go(`/jobcards/${jobcard.id}`);
    await sleep(1200);
  }
  endOf('04-assignment');

  // ================= CH 05 — task progress =================
  await stamp('05-task-progress');
  let task = null;
  {
    await switchUser(DEMO.head);
    await caption('Head task banata hai — process, operators aur due date ke saath.', 2800);
    await go('/tasks');
    await jsClick('Add Task');
    await sleep(1200);
    await page.fill('#f-search', jobcard.number).catch(() => {});
    await page.locator('button:has-text("Create"), button:has-text("Save"), button:has-text("Add")').last().click();
    await sleep(2000);
    const tl = await api(DEMO.head.token, 'GET', `/api/tasks?pageSize=5&jobcardId=${jobcard.id}`);
    task = (tl.items || [])[0] || null;
    if (!task) {
      const processes = await api(DEMO.head.token, 'GET', '/api/processes?pageSize=50');
      const proc = (processes.items || processes)[0];
      const depts = await api(DEMO.head.token, 'GET', '/api/departments?pageSize=100');
      const fabDept = (depts.items || depts).find((d) => d.name === 'Fabrication');
      task = await api(DEMO.head.token, 'POST', '/api/tasks', {
        jobcardId: jobcard.id, departmentId: fabDept.id, processId: proc?.id,
        priority: 'HIGH', assigneeIds: [timeline.setup.operatorId], dueDate: '2026-12-10',
      });
    }
    timeline.setup.taskId = task.id;
    console.log('TASK', task.id);
    // operator runs it to completion
    await switchUser(DEMO.op);
    await go('/');
    await sleep(1800);
    await caption('Operator ka home — My Projects. Operator ko sirf apna kaam dikhta hai.', 2800);
    await go('/my-tasks');
    await sleep(1400);
    await caption('My Tasks: operator apna task IN_PROGRESS karta hai, phir complete.', 2800);
    const st = page.locator('select').first();
    await st.selectOption('IN_PROGRESS').catch(() => {});
    await sleep(1200);
    await st.selectOption('COMPLETED').catch(() => {});
    await sleep(1400);
    const stNow = await api(DEMO.op.token, 'GET', `/api/tasks/${task.id}`).catch(() => null);
    if (!stNow || stNow.status !== 'COMPLETED') {
      await api(DEMO.op.token, 'PATCH', `/api/tasks/${task.id}/status`, { status: 'IN_PROGRESS' }).catch(() => {});
      await api(DEMO.op.token, 'PATCH', `/api/tasks/${task.id}/my-completion`, { done: true, remarks: 'Machined 50 pcs, first-pass OK.' }).catch(() => {});
      await api(DEMO.op.token, 'PATCH', `/api/tasks/${task.id}/status`, { status: 'COMPLETED' }).catch(() => {});
    }
    await caption('Task COMPLETED — operator ne 50 pcs machine kar diye.', 2600);
    // close the drawing assignment (head owns it) + sweep every attachment
    try { await api(DEMO.head.token, 'POST', `/api/assignments/${assignment.id}/start`, {}); } catch {}
    try { await api(DEMO.head.token, 'POST', `/api/assignments/${assignment.id}/complete`, { completionRemarks: 'Machining done, inspected OK.' }); } catch {}
    try {
      const attsAll = await api(DEMO.admin.token, 'GET', `/api/attachments/JOBCARD/${jobcard.id}`);
      for (const a of (attsAll.items || attsAll)) {
        const list = await api(DEMO.head.token, 'GET', `/api/assignments?attachmentId=${a.id}`);
        for (const asg of (list.items || list)) {
          if (['COMPLETED', 'CANCELLED'].includes(asg.status)) continue;
          try { await api(DEMO.head.token, 'POST', `/api/assignments/${asg.id}/start`, {}); } catch {}
          try { await api(DEMO.head.token, 'POST', `/api/assignments/${asg.id}/complete`, { completionRemarks: 'Sheet completed and checked.' }); } catch {}
        }
      }
      console.log('ASSIGNMENTS_CLOSED');
    } catch (e) { console.log('ASSIGN_CLOSE_SKIP', e.message); }
    await go('/assignments');
    await sleep(900);
  }
  endOf('05-task-progress');

  // ================= CH 06 — production + stock =================
  await stamp('06-production-stock');
  let batch = null;
  {
    await switchUser(DEMO.admin);
    await caption('Production batch banate hain — raw stock consume hoga, finished stock banega.', 2800);
    await go('/production/batches/new');
    await page.selectOption('#batch-shift', { index: 1 }).catch(() => {});
    await pickOption('batch-jobcard', jobcard.number, jobcard.number).catch(() => {});
    await pickOption('batch-item', 'Machined Bracket Assembly', 'Machined Bracket Assembly').catch(() => {});
    await page.fill('#batch-qtyPlanned, [data-field="qtyPlanned"] input, input[name="qtyPlanned"]', '50').catch(() => {});
    await sleep(400);
    await page.locator('button[type="submit"], button:has-text("Save")').first().click();
    await sleep(2400);
    const bl = await api(DEMO.admin.token, 'GET', `/api/production/batches?pageSize=5`);
    batch = (bl.items || [])[0] || null;
    if (!batch) {
      const shifts = await api(DEMO.admin.token, 'GET', '/api/production/shifts?pageSize=10');
      const shift = (shifts.items || shifts)[0];
      batch = await api(DEMO.admin.token, 'POST', '/api/production/batches', {
        date: new Date().toISOString().slice(0, 10), shiftId: shift?.id,
        itemId: timeline.setup.finishedItemId, jobcardId: jobcard.id, qtyPlanned: 50,
        materialConsumptions: [{ itemId: timeline.setup.rawItemId, qtyPlanned: 120, qtyConsumed: 120 }],
      });
    }
    timeline.setup.batchId = batch.id;
    console.log('BATCH', batch.id);
    try { await api(DEMO.admin.token, 'POST', `/api/production/batches/${batch.id}/start`, {}); } catch {}
    try {
      await api(DEMO.admin.token, 'POST', `/api/production/batches/${batch.id}/complete`, { qtyProduced: 50, qtyRejected: 0 });
    } catch (e) {
      console.log('BATCH_COMPLETE_FALLBACK', e.message);
    }
    // the produced qty must land on THIS project (MFG-04 completion gate)
    try {
      const jcNow = await api(DEMO.admin.token, 'GET', `/api/jobcards/${jobcard.id}`);
      if (!(Number(jcNow.qtyProduced || 0) > 0)) {
        const b2 = await api(DEMO.admin.token, 'POST', '/api/production/batches', {
          date: new Date().toISOString().slice(0, 10), shiftId: batch.shiftId,
          itemId: timeline.setup.finishedItemId, jobcardId: jobcard.id, qtyPlanned: 50,
          materialConsumptions: [{ itemId: timeline.setup.rawItemId, qtyPlanned: 120, qtyConsumed: 120 }],
        });
        await api(DEMO.admin.token, 'POST', `/api/production/batches/${b2.id}/start`, {});
        await api(DEMO.admin.token, 'POST', `/api/production/batches/${b2.id}/complete`, { qtyProduced: 50, qtyRejected: 0 });
        timeline.setup.batchId = b2.id;
        console.log('BATCH_LINKED', b2.id);
      }
    } catch (e) { console.log('BATCH_LINK_FALLBACK', e.message); }
    await go('/production');
    await sleep(1200);
    await caption('Production batches ki list — planned vs produced qty ek jagah.', 2600);
    await go('/production/plan');
    await sleep(1600);
    await caption('Production Plan: kaunsa item kitna banana hai — planning ka view.', 2600);
    await go('/production/shifts');
    await sleep(1600);
    await caption('Shifts: general/night shifts define karo — batches isi se judte hain.', 2600);
    await go('/stock');
    await sleep(1200);
    await caption('Stock: raw material minus hua, finished bracket 50 pcs plus — live ledger.', 2800);
  }
  endOf('06-production-stock');

  // ================= CH 07 — defect flow =================
  await stamp('07-defect-flow');
  {
    await caption('Quality check: pehle FAIL — rework ke liye project wapas khulega.', 2800);
    await go('/quality');
    await sleep(1200);
    await page.locator('button:has-text("New inspection")').first().click();
    await sleep(1200);
    await page.selectOption('#qc-refType', 'JOBCARD');
    await pickOption('qc-refId', jobcard.number, jobcard.number).catch(() => {});
    await sleep(400);
    await page.selectOption('#qc-result', 'FAIL');
    await page.fill('#qc-inspector', 'QC Cell — Ravi');
    await page.fill('#qc-remarks', 'Hole position out of tolerance on 4 pieces — rework required.');
    await page.locator('button[type="submit"], button:has-text("Save")').last().click();
    await sleep(2200);
    const qcs = await api(DEMO.admin.token, 'GET', `/api/quality?pageSize=10`);
    const fail = (qcs.items || []).find((q) => q.refType === 'JOBCARD' && q.result === 'FAIL');
    if (!fail) throw new Error('FAIL inspection not saved');
    timeline.setup.failQcId = fail.id;
    try { await api(DEMO.admin.token, 'POST', `/api/jobcards/${jobcard.id}/reopen`, { reason: 'Quality FAIL — rework' }); } catch {}
    await sleep(800);
    await go(`/jobcards/${jobcard.id}`);
    await sleep(1200);
    await caption('FAIL hone par jobcard reopen ho gaya — jabb tak PASS nahi aata, complete nahi hoga.', 3000);
    // re-inspection closes the FAIL record (completion needs all checks PASS)
    await go('/quality');
    await page.locator('button:has-text("New inspection")').first().click();
    await sleep(1000);
    await page.selectOption('#qc-refType', 'JOBCARD');
    await pickOption('qc-refId', jobcard.number, jobcard.number).catch(() => {});
    await page.selectOption('#qc-result', 'PASS');
    await page.fill('#qc-inspector', 'QC Cell — Ravi');
    await page.fill('#qc-remarks', 'Rework verified — all dimensions within tolerance.');
    await page.locator('button[type="submit"], button:has-text("Save")').last().click();
    await sleep(2200);
    try {
      await api(DEMO.admin.token, 'PUT', `/api/quality/${fail.id}`, {
        result: 'PASS',
        remarks: 'Rework done — hole position corrected and re-measured (was: out of tolerance on 4 pieces).',
        inspectorName: 'QC Cell — Ravi',
      });
    } catch (e) { console.log('QC_CLOSE_SKIP', e.message); }
    const qcs2 = await api(DEMO.admin.token, 'GET', '/api/quality?pageSize=20');
    const pass = (qcs2.items || []).find((q) => q.refType === 'JOBCARD' && q.result === 'PASS');
    timeline.setup.passQcId = (pass || fail).id;
    console.log('QUALITY', fail.id, (pass || fail).id);
    await caption('Rework ke baad PASS inspection — quality record clear ho gaya.', 2800);
    // printable certificate for the PASS record
    await go(`/quality/${timeline.setup.passQcId}/certificate`);
    await sleep(1800);
    await caption('PASS inspection ka certificate print-ready milta hai — customer ko bhejne ke liye.', 3000);
  }
  endOf('07-defect-flow');

  // ================= CH 08 — jobwork / customer material =================
  await stamp('08-jobwork');
  {
    await caption('Jobwork: customer apna material laata hai — pehle inward entry.', 2800);
    // customer brings their own material — inward entry
    await go('/customer-material');
    await sleep(1200);
    await page.locator('button:has-text("New"), button:has-text("Record"), button:has-text("Add")').first().click();
    await sleep(1200);
    await pickOption('cm-customer', 'Sample Customer', 'Sample Customer').catch(() => {});
    await page.fill('#cm-desc', 'Customer-supplied MS rounds — heat H-4421').catch(() => {});
    await page.locator('#cm-qty, input[id*="qty" i]').first().fill('120').catch(() => {});
    await page.locator('#cm-uom, input[id*="uom" i]').first().fill('PCS').catch(() => {});
    await page.locator('#cm-weight, input[id*="weight" i]').first().fill('340').catch(() => {});
    await page.locator('button[type="submit"], button:has-text("Save")').first().click();
    await sleep(2400);
    const lots = await api(DEMO.admin.token, 'GET', '/api/customer-material?pageSize=5');
    const lot = (lots.items || [])[0] || null;
    if (!lot) throw new Error('customer material lot not created');
    timeline.setup.customerLotId = lot.id;
    console.log('LOT', lot.id);
    await caption('Customer material lot ban gaya — 120 MS rounds, heat number ke saath.', 2800);
    // jobwork challan to the jobwork vendor with the customer-owned material
    // (owner type is a pill toggle, not a select)
    await go('/jobwork/new');
    await pickOption('jw-partyId', 'XYZ Traders', 'XYZ Traders').catch((e) => console.log('JW_PARTY_SKIP', e.message.split('\n')[0]));
    await jsClick('Customer Material').catch((e) => console.log('JW_TOGGLE_SKIP', e.message.split('\n')[0]));
    await sleep(900);
    await pickOption('jw-customerMaterialLotId', 'MS rounds', 'MS rounds').catch((e) => console.log('JW_LOT_SKIP', e.message.split('\n')[0]));
    // the toggle re-renders the grid — the form starts with one line already
    await sleep(500);
    const jwDesc = page.locator('[aria-label="Line 1 description"]');
    await jwDesc.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    await jwDesc.fill('Turn and deburr customer rounds');
    await page.locator('[aria-label="Line 1 quantity"]').fill('120').catch(() => {});
    await page.locator('button[type="submit"]').first().click();
    await sleep(2600);
    const jws = await api(DEMO.admin.token, 'GET', '/api/jobwork?pageSize=5');
    const jw = (jws.items || [])[0] || null;
    if (!jw) throw new Error('jobwork challan not created');
    timeline.setup.jobworkId = jw.id;
    console.log('JOBWORK', jw.id);
    await caption('Jobwork challan vendor ko gaya — customer ka material turn/deburr ke liye.', 2800);
    // receive everything back
    await go('/jobwork');
    await sleep(1300);
    const rowBtn = page.locator('button:has-text("Receive")').first();
    await rowBtn.click({ timeout: 15000 }).catch(() => { console.log('JW_RECEIVE_UI_SKIP'); });
    await sleep(1400);
    const dlg = page.locator('[role="dialog"][aria-modal="true"]');
    if (await dlg.count()) {
      await dlg.locator('[aria-label="Line 1 — quantity received now"]').fill('120').catch(() => {});
      await dlg.locator('button:has-text("Receive")').last().click();
      await sleep(2000);
    }
    const jwNow = await api(DEMO.admin.token, 'GET', `/api/jobwork/${jw.id}`);
    if (jwNow.status !== 'RECEIVED') {
      const lines = (jwNow.lines || []).map((l) => ({
        id: l.id, qtyReceived: Number(l.qtySent), qtyRejected: 0,
        weightReceived: l.weightSent || undefined,
      }));
      await api(DEMO.admin.token, 'POST', `/api/jobwork/${jw.id}/receive`, { lines });
    }
    console.log('JOBWORK_RECEIVED', jw.id);
    await caption('Material wapas receive hua — qty aur weight verify karke entry hoti hai.', 2800);
    await go('/customer-material');
    await sleep(1400);
  }
  endOf('08-jobwork');

  // ================= CH 09 — vendor chain =================
  await stamp('09-vendor-flow');
  let vwo = null; let po = null; let grn = null; let openPo = null;
  {
    await switchUser(DEMO.pe);
    await go('/vendor-work-orders/new');
    await caption('Vendor chain: PE vendor ko work order bhejta hai (VWO).', 2800);
    await pickOption('partyId', 'XYZ Traders', 'XYZ Traders');
    await page.fill('#expectedReturnDate', '2026-12-12');
    await page.fill('#scopeDescription', 'Machine 50 bracket castings per DWG-919; deburr and pack.');
    const vwoItemTrigger = page.locator('tbody tr').first().locator('button[aria-haspopup="listbox"]').first();
    await vwoItemTrigger.click({ timeout: 15000 });
    await sleep(400);
    await page.getByRole('combobox', { name: /filter/i }).last().fill('Bracket Machining Service');
    await sleep(1000);
    await page.getByRole('option').filter({ hasText: 'Bracket Machining Service' }).first().click({ timeout: 8000 });
    await sleep(500);
    await page.locator('[aria-label="Line 1 description"]').first().fill('Bracket casting machining per DWG-919');
    await page.locator('[aria-label="Line 1 quantity"]').fill('50');
    await page.locator('[aria-label="Line 1 rate"]').fill('150');
    await page.getByRole('button', { name: 'Create Draft', exact: true }).click();
    await page.waitForURL((url) => /^\/vendor-work-orders\/\d+$/.test(url.pathname), { timeout: 20000 });
    const vwoIdFromUrl = Number(new URL(page.url()).pathname.split('/').pop());
    await waitForErpScreen(`/vendor-work-orders/${vwoIdFromUrl}`);
    vwo = await api(DEMO.pe.token, 'GET', `/api/vendor-work-orders/${vwoIdFromUrl}`);
    if (!vwo || Number(vwo.lines?.[0]?.rate) !== 150) {
      throw new Error('VWO was not created with its priced service line.');
    }
    timeline.setup.vwoId = vwo.id;

    // Send the draft to the vendor through its real confirmation modal.
    await page.getByRole('button', { name: 'Send to Vendor', exact: true }).click();
    const sendModal = page.getByRole('dialog');
    await sendModal.getByRole('button', { name: 'Confirm Send', exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    await sendModal.locator('#dispatchNotes').fill('Drawings emailed and machining scope confirmed.');
    await sendModal.getByRole('button', { name: 'Confirm Send', exact: true }).click();
    await expect2Hidden(sendModal);
    await page.getByText('At Vendor', { exact: true }).waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
    vwo = await api(DEMO.pe.token, 'GET', `/api/vendor-work-orders/${vwo.id}`);
    if (vwo.status !== 'SENT') throw new Error(`VWO did not transition to SENT from UI modal: ${vwo.status}`);
    await caption('VWO vendor ko sent — priced lines ke saath.', 2600);

    // Raise the PO directly from the sent VWO via UI, then verify linkage.
    const raisePoBtn = page.getByRole('button', { name: 'Raise Purchase Order', exact: true });
    await raisePoBtn.waitFor({ state: 'visible', timeout: 15000 });
    await raisePoBtn.click();
    await page.getByRole('link', { name: 'Open PO', exact: true }).waitFor({ state: 'visible', timeout: 20000 });
    const vwoWithPo = await api(DEMO.pe.token, 'GET', `/api/vendor-work-orders/${vwo.id}`);
    if (!vwoWithPo.po?.id) throw new Error('Raise Purchase Order UI button did not attach a PO to the VWO.');
    po = await api(DEMO.admin.token, 'GET', `/api/purchase-orders/${vwoWithPo.po.id}`);
    timeline.setup.poId = po.id;
    timeline.setup.poNumber = po.number;
    console.log('VWO', vwo.id, 'PO', po.id, po.number);

    // Admin approves the PO through the confirmation dialog (maker-checker).
    await switchUser(DEMO.admin);
    await go(`/purchase-orders/${po.id}`);
    await caption('VWO se Purchase Order ban gaya — admin approve karega (maker-checker).', 2800);
    await page.getByRole('button', { name: 'Approve', exact: true }).first().click();
    const approvePoDialog = page.getByRole('dialog');
    await approvePoDialog.getByText('Approve this purchase order?', { exact: true }).waitFor({ state: 'visible', timeout: 10000 });
    await approvePoDialog.getByRole('button', { name: 'Approve', exact: true }).last().click();
    await expect2Hidden(approvePoDialog);
    await page.getByText('APPROVED', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    po = await api(DEMO.admin.token, 'GET', `/api/purchase-orders/${po.id}`);
    if (po.status !== 'APPROVED') throw new Error(`PO ${po.number} was not approved via UI: ${po.status}`);

    // GRN books the receipt (posts stock, syncs the VWO).
    await switchUser(DEMO.pe);
    await go('/grns/new');
    await pickOption('poId', po.number, po.number);
    await page.waitForFunction(() => {
      const inputs = [...document.querySelectorAll('input[type="number"]')];
      return inputs.some((el) => Number(el.value) === 50);
    }, null, { timeout: 15000 });
    await page.fill('#vehicleNo', 'MH12FL4401');
    await page.locator('button[type="submit"]').first().click();
    await page.waitForURL((url) => url.pathname === '/grns', { timeout: 20000 });
    await waitForErpScreen('/grns');
    const grns = await api(DEMO.pe.token, 'GET', '/api/grns?pageSize=10');
    grn = (grns.items || []).find((g) => Number(g.poId) === Number(po.id)) || null;
    if (!grn) throw new Error(`GRN form did not save a receipt for ${po.number}.`);
    timeline.setup.grnId = grn.id;
    timeline.setup.grnNumber = grn.number;
    console.log('GRN', grn.id, grn.number);
    await go(`/grns/${grn.id}`);
    await caption('GRN: vendor ka material aaya, accepted/rejected qty ke saath stock me gaya.', 2800);

    // Purchase return: record, approve, and process 5 damaged pieces through UI.
    await switchUser(DEMO.admin);
    await go('/purchase-returns/new');
    await pickOption('grnId', grn.number, grn.number);
    await page.locator('#line-0-qty').waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('#reason').fill('5 pieces damaged in transit — returned to vendor');
    await page.locator('#line-0-qty').fill('5');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForURL((url) => url.pathname === '/purchase-returns', { timeout: 20000 });
    await waitForErpScreen('/purchase-returns');
    const prs = await api(DEMO.admin.token, 'GET', '/api/purchase-returns?pageSize=10');
    const pr = (prs.items || []).find((item) => Number(item.grnId) === Number(grn.id)) || null;
    if (!pr) throw new Error(`Purchase return UI did not create a return for ${grn.number}.`);
    timeline.setup.purchaseReturnId = pr.id;
    timeline.setup.purchaseReturnNumber = pr.number;
    await page.locator('tbody tr').filter({ hasText: pr.number }).click();
    await page.waitForURL((url) => url.pathname === `/purchase-returns/${pr.id}`, { timeout: 15000 });
    await waitForErpScreen(`/purchase-returns/${pr.id}`);
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
    await page.getByText('Approve this purchase return?', { exact: true }).waitFor({ state: 'visible', timeout: 10000 });
    await page.getByRole('dialog').getByRole('button', { name: 'Approve', exact: true }).last().click();
    await page.getByRole('button', { name: 'Process', exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    await page.getByRole('button', { name: 'Process', exact: true }).click();
    await page.getByText('Process this purchase return?', { exact: true }).waitFor({ state: 'visible', timeout: 10000 });
    await page.getByRole('dialog').getByRole('button', { name: 'Process', exact: true }).last().click();
    await page.getByRole('button', { name: 'Process', exact: true }).waitFor({ state: 'detached', timeout: 20000 });
    await go('/purchase-returns');
    await page.getByText('PROCESSED', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    await caption('Purchase return: 5 damaged pieces vendor ko wapas — stock aur ledger adjust.', 2800);
    console.log('VWO', vwo.id, 'PO', po.id, 'GRN', grn.id, 'PR', pr.id);

    // Smart reordering: what the stock levels say to buy.
    await go('/purchase-orders/suggestions');
    await sleep(1200);
    await caption('Purchase Suggestions: stock level dekh ke kya order karna chahiye — smart suggestion.', 3000);
    // Back orders: short shipments tracked automatically.
    await go('/back-orders');
    await sleep(1200);
    await caption('Back Orders: jo qty pending reh gayi (short shipment) wo yahan track hoti hai.', 3000);

    // Keep an approved open PO awaiting vendor acknowledgment for Chapter 12.
    const po2Created = await api(DEMO.pe.token, 'POST', '/api/purchase-orders', {
      date: new Date().toISOString().slice(0, 10), partyId: vwo.partyId,
      lines: [{ itemId: timeline.setup.vendorItemId, description: 'Deburring consumables', qty: 20, rate: 40, gstRate: 18 }],
    });
    openPo = await api(DEMO.admin.token, 'POST', `/api/purchase-orders/${po2Created.id}/approve`, {});
    timeline.setup.openPoId = openPo.id;
    timeline.setup.openPoNumber = openPo.number;
    console.log('PO2_OPEN_FOR_ACK', openPo.id, openPo.number, openPo.status);
  }
  endOf('09-vendor-flow');

  // ================= CH 10 — dispatch + invoice + EWB =================
  await stamp('10-dispatch-invoice');
  let invoice = null; let dispatch = null;
  {
    await switchUser(DEMO.admin);
    await go('/invoices/new');
    await caption('Final invoice banate hain — 50 finished brackets, GST ke saath.', 2800);
    await pickOption('invoice-party', 'Sample Customer Pvt Ltd', 'Sample Customer Pvt Ltd').catch(() => {});
    const invHasRow = await page.locator('tbody tr button[aria-haspopup="listbox"]').first().isVisible().catch(() => false);
    if (!invHasRow) await jsClick('Add line');
    const invTrigger = page.locator('tbody tr').first().locator('button[aria-haspopup="listbox"]').first();
    await invTrigger.click({ timeout: 15000 });
    await sleep(500);
    await page.getByRole('combobox', { name: /filter/i }).last().fill('Machined Bracket Assembly');
    await sleep(1200);
    await page.getByRole('option').filter({ hasText: 'Machined Bracket Assembly' }).first().click();
    await sleep(500);
    await page.getByLabel('Line 1 quantity').fill('50');
    await page.getByLabel('Line 1 rate').last().fill('950');
    await page.locator('button[type="submit"], button:has-text("Save")').first().click();
    await sleep(2600);
    const invs = await api(DEMO.admin.token, 'GET', '/api/invoices?pageSize=50');
    invoice = (invs.items || [])
      .filter((i) => i.partyId === customerPartyId && !i.quotationId && i.id !== quoteInvoice?.id)
      .sort((a, b) => Number(b.id) - Number(a.id))[0]
      || (invs.items || []).sort((a, b) => Number(b.id) - Number(a.id))[0] || null;
    if (!invoice) throw new Error('invoice not created');
    timeline.setup.invoiceId = invoice.id;
    timeline.setup.invoicePartyId = invoice.partyId;
    console.log('INVOICE', invoice.id, invoice.number, 'party', invoice.partyId);
    // dispatch challan for the 50 finished brackets
    await go('/dispatch/new');
    await pickOption('partyId', 'Sample Customer Pvt Ltd', 'Sample Customer Pvt Ltd');
    await page.fill('#vehicleNo', 'MH14CG2205');
    await page.fill('#driverName', 'Salim Shaikh');
    await page.fill('#driverPhone', '9822011223');
    await pickOption('line-0-item', 'Machined Bracket Assembly', 'Machined Bracket Assembly');
    await page.fill('#line-0-qty', '50');
    await page.fill('#notes', `Against invoice ${invoice.number} — 50 machined bracket assemblies`);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForURL((url) => url.pathname === '/dispatch', { timeout: 20000 });
    await waitForErpScreen('/dispatch');
    const ds = await api(DEMO.admin.token, 'GET', '/api/dispatch?pageSize=10');
    dispatch = (ds.items || []).find((d) => d.vehicleNo === 'MH14CG2205') || null;
    if (!dispatch) throw new Error('Dispatch challan UI form did not save.');
    timeline.setup.dispatchId = dispatch.id;
    timeline.setup.dispatchNumber = dispatch.number;
    const dispatchRow = page.locator('tbody tr').filter({ hasText: dispatch.number });
    await dispatchRow.getByRole('button', { name: 'Dispatch', exact: true }).click();
    await dispatchRow.getByText('DISPATCHED', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    console.log('DISPATCH', dispatch.number, 'INVOICE', invoice.number);
    await caption('50 brackets ke liye dispatch challan — vehicle aur driver detail ke saath.', 2800);
    // e-way bill derivation + JSON download
    await dispatchRow.getByRole('button', { name: 'EWB', exact: true }).click();
    await page.getByText('Part A (type into the portal)', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    await caption('E-way bill ka JSON derive ho jaata hai — transporter ko bhejne ke liye.', 2800);
    await page.keyboard.press('Escape');
    await sleep(600);
  }
  endOf('10-dispatch-invoice');

  // ================= CH 11 — sales return + expense + customer 360 =================
  await stamp('11-sales-return-expense');
  {
    // Create the return in the real ERP form, then verify the saved line before
    // recording receipt, approving, and processing it through the visible UI.
    await go('/sales-returns/new');
    await caption('Sales return: invoice par customer ke 5 damaged pieces wapas record karte hain.', 3000);
    await pickOption('return-invoice', invoice.number, invoice.number);
    await page.locator('#return-reason').fill('5 pieces damaged in transit — customer returned lot');
    const srQty = page.locator('input[placeholder="Qty"]').first();
    await srQty.waitFor({ state: 'visible', timeout: 15000 });
    await srQty.fill('5');
    if ((await srQty.inputValue()) !== '5') throw new Error('Sales-return form did not retain the 5-piece quantity.');
    await page.locator('button[type="submit"]').click();
    await page.waitForURL((url) => url.pathname === '/sales-returns', { timeout: 20000 });
    await waitForErpScreen('/sales-returns');

    const srs = await api(DEMO.admin.token, 'GET', `/api/sales-returns?invoiceId=${invoice.id}`);
    const sr = (srs.items || []).find((item) => item.invoiceId === invoice.id && item.status === 'DRAFT');
    if (!sr) throw new Error('Sales-return form did not create a draft for the selected invoice.');
    const srDetail = await api(DEMO.admin.token, 'GET', `/api/sales-returns/${sr.id}`);
    const srLine = (srDetail.lines || []).find((line) => Number(line.qty) === 5);
    if (!srLine || Number(srLine.invoiceLineId) !== Number((await api(DEMO.admin.token, 'GET', `/api/invoices/${invoice.id}`)).lines[0].id)) {
      throw new Error('Saved sales return is not anchored to the five-piece invoice line.');
    }
    timeline.setup.salesReturnId = sr.id;
    timeline.setup.salesReturnNumber = sr.number;
    await page.locator('tbody tr').filter({ hasText: sr.number }).click();
    await page.waitForURL((url) => url.pathname === `/sales-returns/${sr.id}`, { timeout: 15000 });
    await waitForErpScreen(`/sales-returns/${sr.id}`);
    await caption('Return challan aur goods-received date enter karke physical receipt confirm karte hain.', 3200);
    await page.locator('#return-challan-no').fill('SRC-1001');
    await page.locator('#return-received-at').fill(new Date().toISOString().slice(0, 10));
    await page.getByRole('button', { name: 'Record receipt', exact: true }).click();
    await page.getByText('Receipt recorded', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    await page.getByText('SRC-1001', { exact: true }).waitFor({ state: 'visible', timeout: 10000 });

    await caption('Receipt save ho gayi — ab admin return approve aur process karke stock aur customer ledger adjust karta hai.', 3400);
    await page.getByRole('button', { name: 'Approve', exact: true }).first().click();
    await page.getByText('Approve this sales return?', { exact: true }).waitFor({ state: 'visible', timeout: 10000 });
    await page.getByRole('button', { name: 'Approve', exact: true }).last().click();
    await page.getByRole('button', { name: 'Process', exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    await page.getByRole('button', { name: 'Process', exact: true }).click();
    await page.getByText('Process this sales return?', { exact: true }).waitFor({ state: 'visible', timeout: 10000 });
    await page.getByRole('button', { name: 'Process', exact: true }).last().click();
    await page.getByRole('button', { name: 'Process', exact: true }).waitFor({ state: 'detached', timeout: 20000 });
    const processedReturn = await api(DEMO.admin.token, 'GET', `/api/sales-returns/${sr.id}`);
    if (processedReturn.status !== 'PROCESSED' || !processedReturn.returnChallanNo || Number(processedReturn.lines?.[0]?.qty) !== 5) {
      throw new Error(`Sales-return UI flow did not finish with a processed five-piece return: ${processedReturn.status}`);
    }
    console.log('SALES_RETURN_PROCESSED', sr.number, 'qty', processedReturn.lines[0].qty, 'receipt', processedReturn.returnChallanNo);
    await go('/sales-returns');
    await page.getByText('PROCESSED', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    await caption('Return status PROCESSED hai — receipt, approval, stock aur customer ledger ek flow me.', 3000);

    // The utility expense is also saved from its ERP modal and checked in both
    // the refreshed table and the disposable API database.
    await go('/expenses');
    await caption('Expenses: CNC hall ka power bill jaise recurring kharche book karo.', 2800);
    await page.getByRole('button', { name: 'New expense' }).first().click();
    await page.locator('#category').selectOption('Utility');
    await page.locator('#description').fill('CNC hall power bill — November');
    await page.locator('#amount').fill('18500');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByText('CNC hall power bill — November', { exact: true }).waitFor({ state: 'visible', timeout: 20000 });
    const expenses = await api(DEMO.admin.token, 'GET', '/api/expenses?pageSize=10');
    const expense = (expenses.items || []).find((item) => item.description === 'CNC hall power bill — November');
    if (!expense || Number(expense.amount) !== 18500 || expense.category !== 'Utility') {
      throw new Error('The utility expense did not save through the ERP modal.');
    }
    timeline.setup.expenseId = expense.id;
    timeline.setup.expenseNumber = expense.number;
    console.log('EXPENSE_SAVED', expense.number, expense.category, expense.amount);

    // customer 360: one party, whole relationship
    await go(`/parties/${invoice.partyId}/overview`);
    await caption('Customer 360 (Party Overview): bills, projects aur ledger — ek customer ki poori picture.', 3200);
    await caption('Invoice total/paid/balance aur linked projects sab isi page par.', 2800);
  }
  endOf('11-sales-return-expense');

  // ================= CH 12 — vendor portal =================
  await stamp('12-vendor-portal');
  {
    if (!openPo?.number) throw new Error('Expected an open APPROVED purchase order for vendor acknowledgment.');
    await openLoginScreen();
    await page.locator('#login-email').fill(AUTH.vendor.email);
    await page.locator('#login-password').fill(AUTH.vendor.password);
    await caption('Vendor portal: vendor apne alag account se sign in karta hai.', 2800);
    await page.locator('button[type="submit"]').click();
    const appOrigin = new URL(UI).origin;
    await page.waitForURL((url) => url.origin === appOrigin && (url.pathname === '/' || url.pathname === '/vendor-portal'), { timeout: 30000 });
    await page.locator('header button[aria-label="Account menu"]').waitFor({ state: 'visible', timeout: 20000 });
    console.log(`ERP_SIGN_IN ${AUTH.vendor.email}`);
    await go('/vendor-portal');
    await page.locator('[data-testid="vendor-scorecard"]').waitFor({ state: 'visible', timeout: 20000 });
    const ackRow = page.locator('tbody tr').filter({ hasText: openPo.number });
    const ackButton = ackRow.getByRole('button', { name: 'Acknowledge', exact: true });
    await ackButton.waitFor({ state: 'visible', timeout: 20000 });
    await caption('Vendor yahan apna scorecard aur pending purchase orders dekhta hai.', 3000);
    await ackButton.click();
    await page.waitForFunction((number) => {
      const row = [...document.querySelectorAll('tbody tr')].find((item) => item.innerText.includes(number));
      return row && !row.innerText.includes('Acknowledge');
    }, openPo.number, { timeout: 20000 });
    const vpos = await api(DEMO.vendorToken, 'GET', '/api/vendor-portal/purchase-orders');
    const acknowledged = (vpos.items || vpos).find((item) => Number(item.id) === Number(openPo.id) && item.acknowledgedAt);
    if (!acknowledged) throw new Error(`Vendor portal UI did not acknowledge ${openPo.number}.`);
    await page.getByText(acknowledged.number, { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    console.log('VENDOR_ACKNOWLEDGED', acknowledged.number, acknowledged.acknowledgedAt);
    await caption('Vendor PO UI se acknowledge ho gaya — buyer ko update milta hai.', 3000);
    const sum = await api(DEMO.vendorToken, 'GET', '/api/vendor-portal/summary');
    console.log('VENDOR_SUMMARY', JSON.stringify(sum));
    timeline.setup.vendorSummary = sum;
  }
  endOf('12-vendor-portal');

  // ================= CH 13 — complete + reports + analytics =================
  await stamp('13-complete-reports');
  {
    await switchUser(DEMO.admin);
    await go(`/jobcards/${jobcard.id}`);
    await caption('Project complete karte hain — sab tasks done, quality PASS, production booked.', 3000);
    await page.getByRole('button', { name: 'Mark as Completed', exact: true }).click();
    const completeDialog = page.getByRole('dialog');
    await completeDialog.getByText('Mark this project as completed?', { exact: true }).waitFor({ state: 'visible', timeout: 10000 });
    await completeDialog.getByRole('button', { name: 'Mark Completed', exact: true }).click();
    await expect2Hidden(completeDialog);
    await page.getByRole('button', { name: 'Mark as Completed', exact: true }).waitFor({ state: 'detached', timeout: 15000 });
    const jc = await api(DEMO.admin.token, 'GET', `/api/jobcards/${jobcard.id}`);
    if (jc.status !== 'COMPLETED') throw new Error(`Project ${jobcard.number} did not transition to COMPLETED via UI: ${jc.status}`);
    console.log('FINAL_JOBARD_STATUS', jc.status);
    timeline.setup.finalStatus = jc.status;
    await caption(`Project ${jc.status} — order se dispatch tak poora flow complete.`, 2800);
    // reporting suite
    await go('/reports');
    await sleep(2000);
    await caption('Reports: sales, purchase, stock aur party ledger ke ready reports.', 2600);
    await go('/receivables-aging');
    await sleep(2000);
    await caption('Receivables Aging: kis customer se kitna paisa pending hai, kitne din se.', 2800);
    // analytics suite
    await go('/analytics/sales');
    await sleep(2000);
    await caption('Sales Analytics: top customers, monthly trend, revenue graph.', 2600);
    await go('/analytics/production');
    await sleep(2000);
    await caption('Production Analytics: department-wise output aur batch performance.', 2600);
    await go('/analytics/inventory');
    await sleep(2000);
    await caption('Inventory Analytics: stock movement aur consumption pattern.', 2600);
    await go('/analytics/inventory-abc');
    await sleep(2000);
    await caption('ABC Analysis: kaunsa item sabse valuable hai (A) aur kaunsa low-value (C).', 2800);
    await go('/gst-returns');
    await sleep(2000);
    await caption('GST Returns: outward-inward tax ka reconciliation view — GSTR-style.', 2800);
    await go('/emails');
    await sleep(2000);
    await caption('Email outbox: quotations, invoices aur POs ka bheja hua record.', 2600);
    await go('/');
    await caption('Dashboard: business ka ek Nazar me haal — poora UTech ERP walk-through complete.', 3200);
    await sleep(1000);
  }
  endOf('13-complete-reports');

  await ctx.close();
  await browser.close();

  const files = fs.readdirSync(VIDEO_DIR).filter((f) => f.endsWith('.webm'))
    .map((f) => ({ f, t: fs.statSync(path.join(VIDEO_DIR, f)).mtimeMs }))
    .sort((a, b) => a.t - b.t);
  const latest = files[files.length - 1];
  timeline.baseVideo = latest ? path.join(VIDEO_DIR, latest.f) : null;
  timeline.totalMs = Date.now() - started;
  fs.writeFileSync(TIMELINE_PATH, JSON.stringify(timeline, null, 2));
  fs.writeFileSync(SETUP_PATH, JSON.stringify(timeline.setup, null, 2));
  console.log('VIDEO_PATH', timeline.baseVideo);
  console.log('TOTAL_MS', timeline.totalMs);
}

// expect(modal).toBeHidden, for the recorder context (no @playwright/test here)
async function expect2Hidden(locator) {
  for (let i = 0; i < 30; i++) {
    if (!(await locator.isVisible().catch(() => false))) return;
    await sleep(300);
  }
  console.log('WARN: modal still visible after wait');
}

main().catch((e) => {
  console.error('FATAL', e);
  try {
    fs.writeFileSync(TIMELINE_PATH, JSON.stringify(timeline, null, 2));
    fs.writeFileSync(SETUP_PATH, JSON.stringify(timeline.setup, null, 2));
  } catch {}
  process.exit(1);
});
