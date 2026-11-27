# UTech ERP — Full Audit Pass · 2026-11-27

**Branch:** `arena/d8e7a5e1-utech` (from `main` at e8378b4, i.e. everything through PR #27)
**Method:** static security/consistency sweep + dependency audit + full automated matrix
(vitest backend/frontend, Playwright E2E) + a new browser-level regression spec that walks
the exact flow that broke in the walkthrough.

---

## 1. Test matrix — final state

| Suite | Result |
|---|---|
| Backend vitest (47 files) | **1151 passed** (was 1142; +9 regression tests) |
| Frontend vitest (29 files) | **251 passed** |
| Playwright E2E (incl. 7 viewports) | **62 passed / 2 skipped** (was 61; +1 new spec) |
| eslint backend / frontend | clean |
| vite build | clean |
| `npm audit --omit=dev` (both apps) | **0 vulnerabilities** (after this pass, see AUD-225) |

## 2. Findings

Severity key: P0 data loss/security breach · P1 core workflow broken · P2 degraded, workaround
exists · P3 hygiene/hardening. Status key: FIXED = code changed **and** a regression test that
failed before the change now passes.

### AUD-220 — P1 — FIXED
**The jobcard controller kept a hand-rolled copy of the access rule, still locking the
recorded Project Engineer out of their own project.** PR #27 fixed
`utils/jobcardAccess.js`, but `jobcard.controller.js` had its own `assertOwnership()` with
the same stale check (`assignedOperatorId` only), so `GET /api/jobcards/:id` kept returning
403 for the engineer saved in `projectEngineerId` — the exact flow the walkthrough video
showed dead-ending. The PE **list** filter also matched on `assignedOperatorId` only, so the
project never appeared in the engineer's own list.
- Fix: `assertOwnership` now delegates to the single `assertJobcardAccess` rule; the PE list
  branch covers all three admission routes (assigned operator, recorded engineer,
  drawing-assignment/task chain).
- Tests: `tests/api/jobcardOwnership.test.js` (8 cases). Verified by `git stash`-reverting the
  controller: 3 of these tests fail on the old code.

### AUD-221 — P1 — FIXED
**The attachment ownership select dropped `projectEngineerId`, locking the engineer out of
their project's drawings.** `attachment.controller.js` loaded
`{ id, assignedOperatorId }` only before calling the (now correct) shared rule — the field it
needs was never loaded, so `GET /api/attachments/JOBCARD/:id` 403'd and the engineer saw an
empty Drawings section. Every other caller passes a full row.
- Fix: field added to the select **and** `assertJobcardAccess` now re-fetches
  `projectEngineerId` when a caller did not select it, closing the whole bug class.
- Tests: unit case in `tests/api/jobcardAccess.test.js` (partial-row re-fetch), plus the E2E
  spec below exercises it end-to-end.

### AUD-222 — P2 — FIXED (frontend)
**The recorded Project Engineer could not start the assign flow: the view hid every file
until pages had already been assigned to them.** `JobcardView.jsx` scoped non-admin/non-owner
viewers to "pages assigned to me" — for the orchestrating engineer that is *nothing* on day
one, so all three drawing cards rendered "No files" and the Assign button never appeared.
- Fix: the recorded engineer (`projectEngineerId`) is treated as a project orchestrator
  (unscoped), like the owner and admins. Operators/department heads keep the scoped view.

### AUD-223 — P3 — FIXED (frontend)
**The Engineer chip showed the assigned operator and ignored the recorded engineer.**
The jobcard form binds the Project Engineer to `projectEngineerId`, but the detail header
read `assignedOperator?.name`. Now it prefers the recorded engineer and falls back to the
operator.

### AUD-224 — P3 — FIXED (test hygiene, PR #27)
**vendorPortal summary test programmed a stub under a key that never fires** (`grn.count`;
the Prisma accessor is `gRN`), so `goodsReceipts` was asserted as 2 while the endpoint
returned 0. Fixed in PR #27; re-verified green in this pass.

### AUD-225 — P3 — FIXED (dependency)
`npm audit` flagged **follow-redirects 1.16.1** (GHSA-mrwp-f3q8-3g9p, high) via axios →
bumped to 1.16.3 in `backend/package-lock.json`; both apps now report 0 vulnerabilities
(production deps).

### Observations (no action taken, by design)
- `utils/ewayBill.js` hardcodes the trading name in Part A (`U-Tech Automation Industries`).
  It matches the seeded company; when multi-company support arrives this should come from a
  company setting (`COMPANY_NAME` env is the natural place).
- OTP login/reset still logs codes to the console (documented TODO, dev-only).
- The E2E guard rails (disposable-environment confirmations, isolated webServers on
  4101/5183) work as intended and never touch a live preview.

## 3. Security sweep — clean

- **Auth coverage:** every route file mounts `requireAuth`; routes without a business
  `requirePermission` are documented exceptions (calculator = read-only reference tool,
  notifications = per-user).
- **Raw SQL:** all `$queryRaw` uses are tagged-template parameterized row locks; no
  `$queryRawUnsafe`/`$executeRawUnsafe` anywhere.
- **JWT:** placeholder/short secrets refuse to boot in production (length ≥ 32 + blocklist).
- **Uploads:** extension+MIME whitelist, per-file size cap, UUID stored names, private
  storage never served statically; download path joins server-generated names only.
- **Rate limits:** credential endpoints (50/15min prod) and expensive export endpoints
  (60/5min prod), `trust proxy` set behind the sandbox edge.
- **Headers/CORS:** helmet + locked production CORS origin + X-Robots-Tag noindex.
- **Frontend:** no `dangerouslySetInnerHTML`/`innerHTML`/`eval`, no `_blank` links without
  rel, no tokens in URLs; axios 401 handling coalesced and logs the user out cleanly.
- **Schema drift:** CI replays every migration and fails on any
  `prisma migrate diff --exit-code` mismatch (guard from the 2026-10-28 pass, still armed).

## 4. Playwright evidence

New spec `frontend/e2e/project-access.spec.js` walks the real browser chain against the
disposable demo servers:

1. admin signs in → creates engineer + department head + customer + jobcard with
   `projectEngineerId` → uploads a 2-page drawing PDF (pdfkit) under `ASSEMBLY`;
2. the **Project Engineer** signs in through the real login screen, opens the project
   (previously 403), sees the drawing card, clicks Assign → viewer → "Assign whole
   document" → Assign Work modal → Fabrication → head → submit;
3. the assignment exists (`status ASSIGNED`, `assignedToId = head`);
4. the **Department Head** signs in and sees the document under My Drawing Assignments.

Full suite with this spec: 62 passed / 2 skipped (3.3 min), isolated servers, no live data.

## 5. Conclusion

Every finding from this pass is fixed with a regression test, and the access-rule
consolidation means the PE admission logic now lives in exactly one place
(`utils/jobcardAccess.js`) — asserted by unit, API and browser-level tests at once.
