# Flow review — 2 December 2026 (partial)

This is an evidence-based partial review, not an exhaustive sign-off on every module, button, permission, browser/device, or business flow. Demo tests use a disposable in-memory backend, not production data or a real MySQL database.

## Executed checks

- Backend full Vitest suite: 50 files, 1,181 tests passed before the final additional leading-zero error regression; the targeted Tally suite then passed all 14 tests and backend lint passed.
- Playwright: 13 tests passed in `inventory-safeguards.spec.js`, `inventory-workflows.spec.js`, and `project-access.spec.js`, against a fresh disposable demo. These exercise opening stock, adjustments, GRN, dispatch, ledger and reversals; PO receipt limits; invoice/payment not moving stock; production consumption; company versus customer material; partial jobwork returns; and an engineer assigning a drawing. Test names in the source provide the precise coverage. These tests do not establish concurrency or database constraints in MySQL.
- Reviewed the main stock, production, customer-material, jobwork, assignment and vendor-work-order controllers for transaction and scope patterns. This is not a complete line-by-line review of all paths.
- The updated walkthrough was decoded successfully and includes an AAC female Hindi voice track. The original footage remains historical; a later section shows the recent UI. Narration is chapter guidance with pauses, not continuous speech throughout.

## Findings and changes

1. **Tally import errors reported as success:** Tally can return HTTP 200 while its XML contains `LINEERROR` or a nonzero `ERRORS` count. The sync endpoint now treats those explicit errors as failures and asks the user to verify results in Tally instead of asserting that an HTTP response proves synchronization. Tests cover error responses, including leading zeros. Other response formats are not fully validated: reconcile in Tally before retrying; imports are not idempotent.
2. **Tally endpoint check accepted public-looking DNS names:** numeric prefixes such as `10.attacker.example` previously passed as private addresses. The check now validates IPv4 addresses before testing private ranges; regression tests cover three prefix families. The existing policy still permits `.local` names and a configured host; DNS resolution/rebinding and deployment network controls require separate hardening and testing.

## Important remaining work

- No connected Tally server was available. XML compatibility, import semantics, duplicate handling and actual synchronization have not been tested with Tally. Existing exports are not a complete accounting integration; purchases, expenses and returns need separate reconciliation and requirements review.
- No real MySQL end-to-end, transaction, concurrent stock movement or restore tests were performed. In-memory success is not proof of production concurrency correctness.
- The complete module-by-module and button-by-button audit remains open, as do wider role-based overview and XLSX work. Task approval browser flow had an intermittent loading stall in a previous run.
- An admin backup and tested restore are not implemented. Customer overview is not a complete customer 360. See `AUDIT_2026-12-02_IN_PROGRESS.md` for prior scope and limitations.
- User guide and original historical walkthrough footage were not fully rerecorded; the video labels older screens and appends recent UI footage.

## Follow-up deep audit: manufacturing and concurrency

- The suspected duplicate jobwork receipt issue is already blocked by the request schema and an existing API regression; it is not a newly confirmed defect.
- Production batch update, start, complete, cancel and material edits previously read status without a shared row lock. A concurrent operation could act on stale state (for example, cancellation after completion or a material edit after its consumption was read). These operations now acquire the same batch row lock inside a Read Committed transaction before reading state. Cancellation and its audit now share a transaction.
- Separate batches completing against one job card could overwrite each other's aggregated output. Output aggregation now locks the job card first; the completion transaction uses Read Committed so the aggregate sees the preceding commit. Lock ordering and deadlock/retry behavior still require real-MySQL testing, particularly around concurrent project deletion/completion.
- Production planned/consumed quantities now use the same three-decimal and maximum bounds as stock quantities. API regressions cover oversized precision; controlled simulated-lock tests cover cancel versus material edit and lock-before-aggregate ordering. Simulations are not proof of InnoDB isolation or all interleavings.
- Full follow-up tests: backend 51 files / 1,188 passed; frontend 34 files / 272 passed; backend lint passed. Inventory/project browser suite: 12 passed and one GRN forced-reversal click timed out under concurrent test load; an isolated rerun passed. This does not establish that the failure is fixed or that the suite is stable.
- Assignment transition/cancellation concurrency needs further investigation; no conclusive fix or coverage claimed. Real MySQL concurrency, real Tally integration, full role/button/navigation coverage, manager approval browser flow, and admin backup download remain open. See the earlier sections for Tally DNS/rebinding and integration limitations.
