# Mobile / PWA Audit & Fixes — 2026-10-28

Stack: React 18 + Vite 8 + Tailwind 3, react-router 7, hand-rolled PWA
(`public/manifest.webmanifest` + `public/sw.js`), Express backend.

## Root causes found (not symptoms)

1. **Every list screen used one wide `<table>`** (`DataTable`, 29 pages). On a
   360px phone the columns squeezed/scrolled sideways — the main "mobile par
   proper nahi dikhta" complaint. No card/alternate presentation existed.
2. **Mobile drawer did not lock background scroll** — the page behind the
   open drawer kept scrolling / chain-scrolling on touch. Nav links were
   ~32px tall, below the 44px touch guideline.
3. **No offline / network-failure UX.** `/api` failures with no response
   (Wi-Fi drop, timeout) produced a generic toast per request and no global
   connection state; nothing told the user a transaction was *not* saved.
4. **Service worker silently took over on update** (`skipWaiting()` on every
   install) — a deploy could reload the shell under a half-filled form. There
   was no "new version" prompt. Cache version was still `v1`.
5. **Modals used `92vh`** — on mobile browsers with collapsing chrome the
   panel could extend under the browser UI; no safe-area padding; the close
   button was 32px.
6. **Filter/form controls could exceed their container** at 320px
   (`max-w-[180px]` selects + page padding), getting clipped by the global
   `overflow-x: clip` guard instead of wrapping.
7. Login / loading / error screens used `min-h-screen` (100vh) instead of
   `dvh`, causing bottom gaps/jumps with mobile browser chrome.

Already good (verified, kept): violet theme tokens, slide-out drawer with
Escape/outside-tap close + close-on-navigate, collapsible desktop sidebar,
`min-h-dvh` app shell, safe-area insets, 16px inputs on coarse pointers
(anti-zoom), `formGrid` single-column-on-mobile, line-item forms with
stacked mobile variants, manifest (standalone, maskable 512, theme
`#7c3aed`), SW that **never caches `/api` or `/uploads`**, network-first
navigations, code-split pages.

## Fixes implemented

| File | Change |
|---|---|
| `frontend/src/components/ui/DataTable.jsx` | Below `sm`, renders record **cards** from the same column renderers (1st column = heading, rest labelled rows, actions column = footer). No data/actions lost; `mobileCards={false}` opt-out; `hideOnMobile` per column. |
| `frontend/src/lib/useMediaQuery.js` | New reactive media-query hook (jsdom-safe). |
| `frontend/src/components/layout/AppLayout.jsx` | Drawer locks body scroll while open (restored on close); drawer nav links get 44px touch height on mobile only; mounts `OfflineBanner`. |
| `frontend/src/components/layout/OfflineBanner.jsx` | New sticky amber "You are offline — data cannot load or save" banner with Retry. Never fakes success. |
| `frontend/src/lib/api.js` | No-response failures (offline/timeout) get one clear "not saved" toast per 10s window instead of a toast storm. |
| `frontend/src/components/ui/Modal.jsx` | `92dvh`, safe-area bottom padding, 40px close target. |
| `frontend/src/styles.css` | Form controls capped at container width (`max-width:100%`), tap-highlight off, `touch-action: manipulation`. |
| `frontend/public/sw.js` | Cache `v2`; updates **wait** — only first install self-activates; `SKIP_WAITING` message honoured. Still never caches API/uploads. |
| `frontend/src/main.jsx` | Detects a waiting worker → persistent "New version — Reload" toast; reloads once on `controllerchange`; `updateViaCache:'none'`. |
| `frontend/src/App.jsx`, `main.jsx`, `pages/auth/Login.jsx` | `min-h-dvh` instead of `100vh`. |
| `frontend/e2e/mobile-viewports.spec.js` | Real-browser suite: 8 viewports × 10 routes overflow assertions, drawer behaviour, card-vs-table, desktop regression. |
| `frontend/tests/components/mobileResponsive.test.jsx` | jsdom tests for cards, opt-out, row-click vs action clicks, offline banner. |
| `frontend/tests/unit/pwa.test.js` | Pins the user-confirmed SW update contract. |

Business logic, permissions, print layouts, desktop layout: unchanged.
Transactions are **never** queued/replayed offline (stock movements are not
idempotent) — the user is told to reconnect and retry.

## Test results

> **Historical snapshot — superseded.** The two "NOT TESTED" rows below were
> accurate for the sandbox at the time of that pass, but real-browser viewports
> and the full E2E suite have since been run successfully. See the sections
> "Browser verification (28 Oct 2026, Windows + Chrome 141)" and especially
> "Unified desktop / mobile / tablet PWA pass — 2026-11-26" below for current
> results (61 passed / 2 intentionally skipped). Only a physical-device
> install remains unverified.

| Check | Result |
|---|---|
| Frontend unit/component tests | **PASS** — 19 files, 187 tests (baseline: 178 pass + 1 file failing only because backend deps were not installed) |
| Backend tests | **PASS** — 29 files, 901 tests (untouched code, regression check) |
| `npm run lint` (frontend) | **PASS** |
| `npm run build` | **PASS** (pre-existing >500kB `charts`/`page-assignments` chunk warnings unchanged) |
| Manifest / icons / SW served by dev server | **PASS** (HTTP 200, valid JSON, violet theme) |
| Real-browser mobile viewports (320→1366, drawer, cards, install, offline) | **NOT TESTED in this sandbox** — superseded by the browser verification sections below. |
| Installed PWA on real Android Chrome / iOS Safari | **NOT TESTED** — no physical device available. Verify: install prompt (Android) / Share → Add to Home Screen (iOS), standalone launch, deep-link refresh, update toast after a redeploy. |

## Deployment / rollback

Deploy as usual (static `frontend/dist` + unchanged backend). The cache
version bump (`v2`) purges old shell caches on activate. First load after
deploy may show the "New version — Reload" toast once; accepting it loads
the new shell. Rollback = redeploy the previous `dist`; old workers are
replaced the same way. No DB changes in this work.

## Browser verification (28 Oct 2026, Windows + Chrome 141)

The suites above were run in a real browser on a developer machine, which the
authoring sandbox could not do (no Chromium system libraries there).

| Suite | Result |
|---|---|
| `e2e/mobile-viewports.spec.js` (8 viewports x 10 routes, drawer, cards, desktop regression) | 12/12 pass |
| Whole `e2e/` suite | 41 pass, 1 skipped |
| `e2e/pwa-offline.spec.js` (new) | pass, 3 runs in a row |

Two things had to change to get there:

* `playwright.config.js` now honours `E2E_CHROME_PATH`. It launched
  `@sparticuz/chromium` unconditionally — a Linux/Lambda build that cannot
  start on a developer machine, so "run it on your machine" was not actually
  possible. Without the variable nothing changes.
* The drawer test looked for an `Items` link straight after opening the
  drawer. Nav sections start collapsed, and `Items` lives under COMPANY
  INVENTORY, not MASTERS, so it could never have passed. It now opens the
  section first, and asserts the drawer has left the viewport after navigating
  rather than that its button is gone from the DOM (the drawer slides out, it
  does not unmount).

### PWA, verified against a production build

The service worker only registers when `import.meta.env.PROD` is true, so the
dev-server demo stack cannot exercise it; this ran against `vite preview`
serving `dist/`.

* `manifest.webmanifest` parses, `display: standalone`, and all four icons
  (192, 512, 512 maskable, 180 apple-touch) return 200.
* The worker registers and activates; after it controls the page the cache
  holds the shell and the hashed build assets.
* **No `/api/` or `/uploads/` entry ever enters the cache** — the one
  property that matters, since a stale stock or billing figure would be worse
  than none.
* Offline, the app renders its real login screen (form included), not the
  browser's error page.

Worth knowing: offline works from the **second** visit. The first visit
installs the worker, but the files that page already fetched went out before
the worker could see them, so they are cached only on the next load it serves.

Still not done here: a real Android/iOS device — installing to the home
screen, the update toast on a genuine deploy, and touch behaviour on physical
hardware. Emulated viewports are not the same as a phone.

---

# Unified desktop / mobile / tablet PWA pass — 2026-11-26

One React codebase, one manifest, one service worker. There are no separate
device apps and no device-specific build targets. The shell reacts to the
space the **content** has, not to a device catalogue.

## Content-driven tiers

The single source of truth is `frontend/src/lib/breakpoints.js`; Tailwind
imports it (`screens: TAILWIND_SCREENS`) and the E2E suite asserts each tier.
Default `sm/md/lg/xl/2xl` numbers are unchanged, so existing utilities keep
their meaning.

| Tier | Content width | What the app does |
|---|---|---|
| Small mobile | 320–359px | Base styles: single column, record cards, wrapping filters, 44px touch targets. 320px is still supported. |
| Standard mobile | 360–639px (`sm` at 640) | Same shell, roomier padding; drawer navigation; `inputmode`-appropriate forms. |
| Large mobile | 640–767px (`md` at 768) | Wider two-up form rows where they fit; cards still replace wide tables below 640px. |
| Tablet portrait | 768–1023px | Drawer navigation, 3-up KPI grid, side-by-side cards where content allows; `lg` has not started. |
| Tablet landscape | 1024–1179px (`lg`/`laptop`) | Sidebar becomes a persistent column; real tables; 2-column dashboard charts. |
| Laptop | 1180–1279px | Same two-column workspace, slightly denser charts, icon-rail sidebar available. |
| Desktop | 1280–1535px (`xl`–`2xl`) | Full navigation, 3-up charts, searchable quick actions, mouse/keyboard first. |
| Large desktop | 1536px+ (`wide` from 1800) | Dashboard fills the viewport instead of stopping at the 1600px comfort cap; forms stay capped so they remain readable. |

Rotation between portrait and landscape is just a media-query change; no
reload, no remount of the app shell, and no device detection.

## What was added in this pass

| Area | Change |
|---|---|
| Manifest | `display_override` (`window-controls-overlay`, then `standalone`), `launch_handler: auto`, `lang`/`dir`, and three deep-link shortcuts (New Invoice, Jobcards, Stock). Icons/theme/scope unchanged. |
| Desktop navigation | `?` now opens a **real** discoverable shortcuts dialog instead of reopening quick search; `Ctrl/⌘⇧K` and `/` still open quick navigation. Esc closes both. |
| Notifications | Opt-in toggle in the notification bell uses the browser Notification API only after explicit consent; the bell remains the durable record, native alerts are extra cues for newly arrived unread records. Preference is persisted and can be turned off. |
| Safe areas | Main content respects `env(safe-area-inset-left/right)` in landscape as well as top/bottom; modals and the shortcut dialog use safe-area bottom padding. |
| Full-width dashboard | The content wrapper drops its cap only at the 1800px `wide` tier; forms and tables stay readable. |
| Tests | `tests/unit/pwa-platforms.test.js`, `tests/components/shortcutsDialog.test.jsx` and `e2e/desktop-tablet-pwa.spec.js` cover the eight tiers, resize, deep-link refresh, manifest shortcuts/icons and keyboard discovery. |

## Install and launch by platform (user-facing workflow)

| Platform | Install | Standalone behaviour | Notes |
|---|---|---|---|
| Windows 10/11 — Chrome/Edge | Address-bar install icon or ⋮ → *Install app*; manifest shortcuts appear on the OS taskbar/Start when the browser supports them. | Separate window with no omnibox. `window-controls-overlay` is requested where supported; otherwise standard `standalone`. | Shortcuts open `/invoices/new`, `/jobcards`, `/stock` with the app's normal auth flow. |
| macOS — Chrome/Edge | Address-bar install icon or ⋮ → *Install app*; app appears in Applications. | Standalone window; dock icon uses the declared PNG icons. | macOS Safari does **not** support PWA installation; use Safari as a normal browser or install via Chrome/Edge. |
| Linux — Chromium/Chrome/Edge | Install icon where the browser and desktop environment expose it. | Standalone window when the browser supports it. | Support varies by distribution, browser build and window manager; there is no Linux-specific code path in the app. |
| Android — Chrome | Banner via `beforeinstallprompt` (app's install button in the top bar) or browser menu → *Install app*. | Launches from home screen in standalone mode, `orientation: any`. | Use Recent Apps to switch away; uploads use the native file picker. |
| iOS/iPadOS — Safari | Share → *Add to Home Screen*. The install button is hidden because iOS does not fire `beforeinstallprompt`. | Launches from the home screen in standalone mode via `apple-mobile-web-app-capable`. | All iOS browsers use WebKit; Chrome/Firefox on iOS cannot install as their own engines. Safe areas and 44px targets apply. |
| Tablets (iPadOS / Android) | Same as their phone counterpart; the layout follows available width, not a "tablet" user-agent. | Portrait uses drawer, landscape uses persistent sidebar at ≥1024px. | Split View narrows the viewport; the app adapts to the smaller content width without reload. |

## Honest platform limitations

* **Install UX is browser-controlled.** The app can only show its install
  button when Chromium fires `beforeinstallprompt`; it cannot force an
  install prompt or place an icon on the home screen. iOS requires the manual
  Share flow.
* **Desktop notifications** require a secure origin, browser support, granted
  permission, and the in-app opt-in. They are foreground polling cues only —
  there is no push server and no background delivery. When the tab is closed,
  nothing is pushed; reopen the bell for the full list.
* **Window controls overlay** is a Chromium desktop feature; macOS, iOS,
  Firefox and Safari ignore it and get normal standalone chrome. Multi-window
  behaviour is decided by the browser (`launch_handler: auto`); the app does
  not spawn or synchronise custom windows. Each window authenticates and
  fetches its own data — there is no local cross-window transaction queue.
* **iOS Safari** does not expose `beforeinstallprompt`, badge APIs, or the
  same file-system access as desktop Chromium. Notifications on iOS are only
  available for home-screen PWAs on versions that support them, after
  permission. Downloads open according to iOS's own handling of blobs.
* **Offline** is a shell/offline-login fallback from the second visit, not an
  offline database. `/api/` and `/uploads/` are network-only; no stock or
  billing mutation is queued or replayed. Uploads and downloads need a live
  connection and remain subject to browser/permission policies.
* **Updates** wait for the user's confirmation via the "New version" toast
  (`SKIP_WAITING` + `controllerchange`). A redeploy does not silently reload a
  half-filled form. Rollback is a redeploy of the previous `dist`.
* **Third-party iOS browsers** are WebKit under the hood; they do not offer a
  different install or notification mechanism.
* **No device detection or separate builds.** If a browser lacks a PWA
  feature, the app degrades to a normal responsive website rather than
  breaking.

## Verification performed in this pass

| Check | Result |
|---|---|
| `npm run lint` (frontend) | **PASS** — exit 0 |
| `npm test` (frontend, `npx vitest run`) | **PASS** — 29 files, 251 tests |
| `npm run build` (frontend) | **PASS** (pre-existing >500kB `charts`/`page-assignments` chunk warnings unchanged) |
| `e2e/desktop-tablet-pwa.spec.js` (8 tiers, manifest shortcuts, keyboard, deep-link refresh) | **PASS** — 11/11 |
| `e2e/mobile-viewports.spec.js` + `e2e/pwa-offline.spec.js` (demo stack) | **PASS** — 12 passed, 1 skipped (offline needs a production build, see next row) |
| `E2E_PWA=1` offline PWA spec against a real production `vite preview` build | **PASS** — shell + hashed assets cached, `/api/` never cached, offline login form renders |
| Real Windows Chrome/Edge, macOS Chrome/Edge, Android Chrome, iOS Safari and physical tablet installs | **NOT verified in this sandbox** — those OS/browser/device combinations are not available here. See manual checklist below. |

> Note: the earlier `tests/unit/invoiceTotals.test.js` "Cannot find module
> `decimal.js`" failure was an environment issue (backend `node_modules` not
> installed) — the module is declared in `backend/package.json`. With backend
> deps installed the full 251-test frontend suite passes.

## Manual release checklist on real hardware

For each supported platform in the table above:

1. Install from the documented gesture; launch from the home screen /
   Applications / Start menu and confirm there is no browser address bar.
2. Check the icon on the home screen/dock/taskbar and that deep-link
   shortcuts land on the right route (login first when signed out).
3. Rotate a tablet portrait ↔ landscape; open a drawer/nav item, a form, a
   wide table and a modal; verify no horizontal scrolling and 44px+ touch
   targets.
4. Verify a file upload (PDF/image) and a report download (XLSX/JSON) with a
   live connection on each platform.
5. Trigger a redeploy and accept the "New version" toast; confirm the shell
   updates without losing an in-progress form.
6. On desktop, grant notification permission from the bell and confirm a new
   unread raises a native alert; revoke it and confirm alerts stop.
7. Refresh a deep link (`/invoices`, `/jobcards/1`) in standalone mode and
   confirm the route/auth flow is intact.
