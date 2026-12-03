# U-Tech Automation Industries — ERP

Manufacturing ERP with an Express/Prisma/MySQL backend and a React/Vite frontend. The application includes company and customer-owned inventory, purchase receipts, production, jobwork, dispatch, invoicing, payments and other operational modules.

**New to the software?** Start with [the step-by-step Hinglish beginner guide](./BEGINNER_GUIDE_HINGLISH.md). It covers stock effects, invoice versus dispatch, roles, a practice scenario and known limitations.

For training someone who has never used an ERP, use the illustrated manual:
[docs/user-guide/Utech-ERP-User-Guide-Hinglish.docx](./docs/user-guide/Utech-ERP-User-Guide-Hinglish.docx)
(19 chapters, 50 annotated screenshots taken from the running app, Hinglish). The
capture spec and the docx builder are documented in
[docs/user-guide/README.md](./docs/user-guide/README.md).

## Quick start: temporary demo

Requires Node.js 20.19+ and npm. From this directory, use two terminals:

```bash
# Terminal 1 — temporary in-memory API
cd backend
npm ci
USE_IN_MEMORY_DB=1 NODE_ENV=development COMPANY_STATE_CODE=27 npm start
```

```bash
# Terminal 2 — frontend (proxies /api to port 4000)
cd frontend
npm ci
npm run dev -- --host 0.0.0.0
```

Open the URL printed by Vite. Demo login: `admin@utech.local` / `Admin@123`. **This data is volatile and resets when the API restarts; it is not a production database.** The demo uses development secrets and sample data. Never reuse its credentials for a real deployment.

## MySQL setup for administrators

1. Review `backend/.env.example`; configure `DATABASE_URL`, a unique random `JWT_SECRET` (at least 32 characters), allowed `CORS_ORIGIN`, `COMPANY_STATE_CODE`, production SMTP for OTP delivery, Tally settings if used, and deployment-specific settings. Do not commit secrets.
2. Install backend dependencies with `npm ci`, run `npx prisma generate`, and apply the checked-in migrations with `npx prisma migrate deploy` against the intended database after taking an appropriate backup.
3. Review `backend/prisma/seed.js` before running it: the full seed includes demo users and sample records. Set up real users, permissions, reference data and opening balances through a controlled deployment process. The in-memory adapter is blocked in `NODE_ENV=production`.
4. Build the frontend with `npm ci && npm run build`; serve it behind HTTPS with `/api` routed to the backend. Configure backups, access control, logging, recovery and tax settings for the deployment.

The isolated checks below do **not** validate a real MySQL deployment. Before production, test migrations, persistence, concurrent updates, security, backup/restore, stock/account reconciliation and business-specific tax treatment on a representative database.

## Automated checks

```bash
# backend, from backend/
npm run lint
npm test

# frontend, from frontend/
npm run lint
npm test
npm run build
npm run test:e2e
```

The Playwright suite starts isolated temporary in-memory servers on ports 4101 and 5183 and creates/modifies test records. To test an external server, explicitly set `E2E_CONFIRM_DISPOSABLE=1` and `E2E_BASE_URL` with `npm run test:e2e:external`. **Never point these write tests at production or important data.** Backend unit/API tests use a programmable database mock and do not prove database constraints or isolation.

## Company material inventory

The four photographed stock sheets in [`company_inventory/`](./company_inventory) are
part of the Prisma item master: 73 raw-material items (`RB-…` Round Bar & Hex,
`PP-…` Pipe, `PL-…` Plate, `FL-…` Flange), each with its sheet quantity as opening
stock, the printed rate as `purchaseRate`, a category, an HSN family code and an
`OPENING` stock-ledger row.

```bash
cd backend
npm run inventory:verify   # reconcile the transcription against the printed sheet totals
npm run prisma:seed        # full demo seed also imports missing company items
```

`npm run inventory:verify` re-adds every sheet's rate column and compares it with the
`Total=` printed on the photo (6,89,200 / 10,15,700 / 23,85,000 / 1,89,900), checks
that all 73 codes/names are unique and that the sheets carry this company's identity
(U-Tech Automation Industries, Chikhali, Pune 411062, state code 27) and only grades
the plant works with. It exits non-zero on any mismatch. See
[docs/COMPANY_INVENTORY_IMPORT.md](./docs/COMPANY_INVENTORY_IMPORT.md) — including the
one open question about whether the sheet's `Rate` column is a per-piece rate or a line
amount (both totals are reported; per-piece is what is stored).

Seeding is additive: an existing item is never re-priced or re-stocked, so re-seeding
cannot overwrite balances that receipts, dispatches or production have already moved.

## Metal weight & price calculator

Masters → **Metal Calculator** (`/metal-calculator`) gives the weight and price of
11 raw-material shapes (round bar, pipe, square bar/tube, flat bar, hexagon, plate,
angle, beam, channel, T profile) for the 22 metals with their densities, in
metric or imperial units, by weight or by length — ported from the reverse
engineered **Metal Calculator v11.2** APK.

```bash
# API (authenticated, read-only — no stock/ledger side effects)
GET  /api/metal-calculator/catalog
GET  /api/metal-calculator/profiles?shape=beam&search=IPE
POST /api/metal-calculator/calculate
```

The 97 standard-profile families (2,925 profiles) shipped with it are the APK's
own kg/m values and still carry the APK's regional mis-mappings, so the screen
always offers a manual kg/m override. Read
[docs/METAL_CALCULATOR.md](./docs/METAL_CALCULATOR.md) before quoting from the
table — it documents the formulas, the deliberate differences from the APK, the
known data issues and what is still left to port.

## GST filing exports and Tally

Analytics → **GST Filing** downloads GSTR-1, a GSTR-3B worksheet and (from an
invoice's detail page) GST INV-01 e-invoice JSON. Reports → Exports downloads
Tally masters and sales vouchers as complete Tally import envelopes. These are
review/upload files, **not** submissions to the GST portal or Tally; see
[docs/GST_AND_TALLY.md](./docs/GST_AND_TALLY.md) for the required
`COMPANY_GSTIN` / ledger-name settings and the known gaps (ITC, cess, reverse
charge and e-waybills are not derived by this ERP).

## ERPNext-inspired planning

Company Inventory → **Production Plan** explodes open jobcard/back-order demand
through BOMs into a read-only raw-material shortage list. Purchase Orders →
**Reorder Suggestions** turns low-stock items into one draft PO using the last
accepted GRN's vendor and rate. Analytics → **Receivables Ageing** buckets open
invoice balances by days past the due date. The plans never reserve stock or
skip approval; see [docs/ERPNEXT_INSPIRED_PLANNING.md](./docs/ERPNEXT_INSPIRED_PLANNING.md).

## Skills-based inventory and GST improvements

Company Inventory → **Inventory ABC / EOQ** classifies items by consumption
value and demand variability from the existing stock ledger, and shows reorder
points, safety stock and economic order quantities with stated assumptions.
**Reorder Suggestions** now uses observed daily usage and PO→GRN lead time when
that history exists. Party GSTIN lookup warns on a wrong check digit, and GST
downloads carry pre-filing review warnings (tax head vs place of supply, minus
lines, HSN rule, etc.). These are advisory: no stock is booked and nothing is
filed automatically. See [docs/SKILLS_BASED_IMPROVEMENTS.md](./docs/SKILLS_BASED_IMPROVEMENTS.md)
and the [research + plan](./docs/SKILLS_BASED_IMPROVEMENT_PLAN.md).

## Stock and billing behavior

- Opening balances, accepted GRNs, manual adjustments, jobwork, production, dispatch and applicable returns create stock movements. Company stock and customer material lots are tracked separately.
- A purchase order alone does not increase stock. An invoice or payment alone does not decrease stock; physically shipped goods need a dispatch.
- The stock page shows the latest 500 filtered movements in posting order. `Posted` time can differ from the document date used by date filters.
- GRN cancellation reverses accepted stock, but it is **refused** when the received quantity is no longer on hand: the response lists the short items. A forced negative reversal exists for holders of `stock.adjust` only, is audited, and is labelled as such in the ledger.
- A sales return can only restore stock after the **physical return receipt** is recorded (return challan number + the date the goods were received, plus an optional dispatch challan that caps the returned quantity at what was actually shipped). `POST /api/sales-returns/:id/receipt` records it; `process` refuses without it.
- Historical dependency review: `audit/HARDENING_2026-10-27.md` records the audit results and upgrades made on that date. It is not a current vulnerability scan; run `npm audit` against current lockfiles before each production release.
