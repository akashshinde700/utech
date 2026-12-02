# Audit and improvements — 2 December 2026 (in progress)

This is a partial review, not a claim that every module, button, navigation or business workflow has been audited. The preceding Task Progress PR #32 was merged before this branch. Its approval browser test intermittently stalled on the lazy route fallback; real MySQL behavior was not verified.

## Findings addressed

- Vendor scorecard exposed vendor purchasing metrics to a user who held only customer-party read access. The staff endpoint now requires vendor-party read and refuses customer-only records. Regression tests cover both customer-only users and records.
- Party active/inactive filtering was applied only to the current page, leading to misleading empty results and totals. The list endpoint now filters before pagination and the UI requests the appropriate status.
- Operator landing page fetched only the first 100 assigned projects without a way to reach the rest. It now has server-side pagination.
- Task Progress requested process/user lookups even when the role lacked those permissions; these are now gated. A dedicated permitted stage lookup may still be useful for project engineers without process access.

## New customer overview

Party list rows open an overview with contact details and, when permitted, paginated invoices and projects. Projects use the existing scoped jobcard API. Invoice entries link to the source document and display invoice total, amount paid and their arithmetic difference, not a reconciled account balance; users can download the existing ledger separately. A customer-filtered invoice XLSX export is available to report/invoice readers; invalid customer IDs fail closed and the existing 5,000-row truncation warning is preserved. The overview is not yet a comprehensive customer 360: quotations, dispatches, returns and full receivables need further design and permission review.

## Verification

- Backend: 50 test files, 1,176 tests passed (fake/in-memory suites, not a real MySQL certification).
- Frontend: 34 test files, 272 tests passed; frontend production build and both linters passed.
- Playwright on disposable in-memory servers: customer overview list navigation and invoice workbook download passed (1 test). This does not verify the workbook against production data or MySQL.

## Still open

- Comprehensive module/role/feature/button audit, visual and keyboard accessibility testing, and full business-flow verification are unfinished. Prior reports in this directory are historical, not current certification.
- Customer and role-specific overviews are incomplete; broader exports need per-record permission/scoping and truncation handling.
- An administrator backup and tested restore have not been implemented. A genuine backup must address a consistent MySQL snapshot, uploads, secret handling, access controls, auditing, operational limits and a verified restore. A partial data export is not a backup.
- Task approval browser stall remains unresolved; real MySQL transactions, concurrency and recovery are unverified. The user guide and walkthrough video have not been regenerated.
