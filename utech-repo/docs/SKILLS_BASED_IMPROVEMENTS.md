# Skills-directory improvements (2026-11-26)

The research and the before/after plan are in
[SKILLS_BASED_IMPROVEMENT_PLAN.md](./SKILLS_BASED_IMPROVEMENT_PLAN.md). No
third-party skill was installed or executed — only published SKILL.md guidance
and GitHub source were studied.

## 1. Inventory ABC-XYZ + EOQ (`/analytics/inventory-abc`)

`GET /api/dashboard/inventory-abc.json` — `item.read`.

Read-only decision support built from the existing immutable `StockLedger`:

- **ABC** by annualised consumption value (A ≤ 70% cumulative, B ≤ 90%, C rest),
  with ABC cycle-count cadence (A weekly, B monthly, C quarterly).
- **XYZ** by coefficient of variation of monthly consumption (X ≤ 0.5,
  Y ≤ 1, Z above). Fewer than two active months → no class, never a guess.
- **EOQ** `sqrt(2 × annualQty × orderingCost / (holdingRate × unitCost))`,
  **safety stock** `1.65 × dailySigma × sqrt(leadTime)` and reorder point
  `avgDailyUsage × leadTime + safetyStock`.
- Explicit assumptions (₹500/order, 20% holding, 7-day lead time, 12 months)
  are shown in the response and on screen, because they are planning inputs,
  not facts from the database.

Three batched queries (items, ledger, no per-item loop) respect the existing
`[itemId, date]` / `[ownerType, date]` indexes.

## 2. Reorder Suggestions upgrade

`GET /api/purchase-orders/suggestions` now reports `method`, `avgDailyUsage`,
`leadTimeDays`, `safetyStock` and `reorderPoint` per line. When six months of
stock-out history exist, the suggested quantity reorders up to the higher of
the old `minStock × 2` target and the computed reorder point. Without history
the old behaviour is unchanged. Lead time comes from PO → accepted-GRN dates
when recorded, else 7 days.

## 3. GST pre-filing review and GSTIN check digit

- `src/utils/gstin.js` now computes the Mod-36 check digit and exposes
  `gstinHealth()`. `GET /api/parties/lookup/gstin/:gstin` returns
  `checksumValid` / `expectedCheckDigit` as **advisory** fields. The party form
  warns about a likely typo but never blocks saving — the portal is the
  authority on registration.
- GSTR-1 and GSTR-3B now append review warnings for: non-final documents,
  tax head vs place-of-supply mismatch, minus/zero lines, missing buyer GSTIN,
  failed check digits, processed credit notes and the HSN digit rule. They
  travel in the existing `X-GST-Warnings` header and never change the portal
  JSON. The rule is from the Fortax GSTR-1/3B skill and the GitHub GST billing
  projects; the final judgement remains with the CA.

## 4. Already present (verified, not duplicated)

The Frontend Dev Guidelines skill recommends error boundaries, lazy routes and
stable selectors. This repo already had all three: `src/main.jsx` has an
`ErrorBoundary` with reload, `App.jsx` uses `lazyPage()` for every route, and
the component/E2E suites use `getByRole`/`getByLabel`. The API server already
uses `helmet`, so no new security dependency was added.

## 5. Test coverage added

- `tests/unit/gstinHealth.test.js`, `tests/api/gstinLookup.test.js`
- GST review warnings in `tests/unit/gstReturns.test.js`
- `tests/api/inventoryAbc.test.js`
- lead-time ROP case in `tests/api/erpnextPlanning.test.js`
- `frontend/tests/components/erpnextPlanningPages.test.jsx` (ABC screen)
- `frontend/tests/unit/libs.test.js` (checksum parity)
- `frontend/e2e/reorder-suggestions.spec.js` — one critical journey: seed via
  API, decide in the UI, assert a pending-approval PO and untouched stock.

## Non-goals / future work

Bin/lot hierarchy, serial numbers, work orders and full MPS/MRP need schema
changes and a data backfill. They are deliberately not faked with read-only
screens. GST returns still omit ITC/RCM/cess and remain review files, not
portal submissions.
