# Skills-directory + GitHub research → implementation plan

Date: 2026-11-26. Branch: `arena/7ebf379f-utech`.

## What the research actually was

`skillsdirectory.com` is an index of **agent skills** (SKILL.md files), not a
catalogue of ERP features. We used it the way it is meant to be used: search a
domain, read the published SKILL.md of an A-graded skill, extract the domain
practice, then cross-check against real GitHub code. We did **not** install or
execute any third-party skill; the directory's own security page warns that a
large share of wild skills have flaws, so published guidance only was used.

## Research matrix

| UTech module | Skills-directory search / skill read | GitHub cross-check | Practice adopted |
|---|---|---|---|
| Company inventory / stock | `inventory management` → FerroxLabs **Inventory Manager** (A, reorder point, ABC cycle counting, shrinkage), hamzabellouch **WMS Inventory Warehouse Control** (A, immutable ledger, replenishment query, variance thresholds), pantalytics **Inventory** | `hasancrty/inventory-abc-xyz-eoq-analysis` — ABC-XYZ classification, EOQ, safety stock, reorder point | Read-only ABC-XYZ/EOQ analytics from the existing immutable `StockLedger`; no new stock pool |
| Purchase / reorder | WMS replenishment query, Inventory Manager ROP formula | `frappe/erpnext`doctypes (`material_request`, `purchase_receipt`, `bin`) already reviewed in the prior pass | ROP = average daily usage × lead time + safety stock; fall back to the current `minStock × 2` rule when there is no history |
| Manufacturing | `manufacturing erp` → asgard-ai-platform **Mfg Production Planning** (A, MPS→MRP→shop floor, BOM accuracy, frozen zone) | `frappe/erpnext` manufacturing doctypes | Current read-only production plan kept; warnings already cover missing BOM/caps. No new models without a migration |
| GST / accounts | `accounting gst` → Fortax **GSTR-1 and 3B** (A: place of supply vs IGST/CGST, HSN digits, credit notes, minus lines, non-final documents) | `nikhilb2/simple-invoicing-free-gst-billing-software` — GSTR-1 validation, GSTIN check digit; `kenithphilip/Anvil` and `Axoineo/dikho` — Mod-36 GSTIN checksum | Non-blocking review warnings in return JSON; advisory GSTIN checksum health in `gstinLookup` |
| Frontend | `react frontend` → NeverSight **Frontend Dev Guidelines** (A: lazy routes, error boundaries, stable selectors) | `frappe/frappe-ui` (earlier review) | App-level error boundary with retry, keeping existing lazy `App.jsx` structure |
| API | `node api design` → HoangNguyen **Common API Design** (A: resource URLs, one error shape, validate path/query/body, test the boundary) | Existing `routeInventory.js` + auth matrix | New endpoints carry the same `requireAuth`/`requirePermission`/`validate`/Zod conventions; no error-shape change that would break existing clients |
| Prisma | `prisma database` → clawic **Prisma** (A: batched includes, indexes, no N+1) | Prisma schema already indexes `[itemId, date]` on StockLedger | New analytics uses three batched queries, never per-item queries |
| Testing | `testing e2e` → Amey-Thakur **E2E Testing** (A: few critical journeys, role/test-id selectors, wait on state, seed via API) | Repo's existing Playwright setup | Add one reorder→draft-PO journey; keep fast contract tests in Vitest |
| Security | `security audit` → multiple A-graded audit skills (authz boundaries, secrets, dependency/CVE review) | `helmet` already configured in `src/server.js` | No new dependency; preserve permission gates on every new route |

## Implementation checklist

- [x] `src/utils/gstin.js`: add `gstinChecksumChar` / `gstinHealth` (Mod-36, factors 1,2, fold by 36). Advisory only — never reject an existing GSTIN on checksum.
- [x] `gstReturns.js`: add `reviewGstRegister()` warnings for tax-head vs place-of-supply mismatch, missing HSN, minus lines, non-final document statuses, HSN digit rule confirmation and (in 3B) ITC/RCM scope. Wire into GSTR-1/3B and keep the `X-GST-Warnings` header.
- [x] `services/inventoryAbc.js` + `GET /api/dashboard/inventory-abc.json` (`item.read`): ABC by annualised consumption value, XYZ by monthly demand variability, EOQ, safety stock, ROP and cycle-count cadence.
- [x] `services/purchaseSuggestions.js`: use computed daily usage / lead time when history exists; expose method + inputs; preserve previous fallback so current tests and users are unaffected.
- [x] Frontend: verified the existing `ErrorBoundary` (no duplicate added), added **Inventory ABC/EOQ** page + nav and a reorder-page hint when ROP is history-based.
- [x] Tests: GSTIN checksum unit tests, GST review warning tests, ABC service/API tests, upgraded reorder tests, frontend checksum parity + ABC screen test, one Playwright journey.
- [x] Full verification: backend lint + 1082 tests, frontend lint + 236 tests + build, full E2E suite (50 passed, 2 intentionally skipped).
^- [x] Commit → push `arena/7ebf379f-utech` → open PR → merge into `main` (explicitly requested by the user).

## Explicit non-goals

- No third-party skill is installed into `.claude/skills` or executed.
- No DB migration: WMS bin/lot hierarchy, serial numbers and work orders need
  schema changes and a data backfill; they stay documented as future work.
- No change to stock posting semantics: all new features are read-only advice or
  drafts that flow through the existing approval/GRN path.
