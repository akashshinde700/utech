# ERPNext-inspired planning and receivables features

This pass added four practical features modelled on workflows in ERPNext
(`frappe/erpnext`: stock, buying, manufacturing, accounts). These are **not**
ports of ERPNext doctypes — UTech keeps its own smaller data model, and none of
these screens creates a second stock pool or bypasses the existing approval
rules.

## 1. Production Plan (`/production/plan`)

`GET /api/production/plan` — `jobcard.read`.

The plan is a **read-only** view:

1. Collects unfinished demand from job cards (`DRAFT`, `IN_PROGRESS`,
   `ON_HOLD`, `REVERTED`) as `qtyOrdered - qtyProduced`, plus open back-order
   lines as `qtyOrdered - qtyFulfilled`.
2. Groups that demand by finished item, and finds the linked BOM for each.
3. Multiplies the pending quantity by each BOM line's `qty` to produce a raw
   material requirement, enriched with current on-hand stock and a shortage
   column.
4. Returns warnings when demand has no BOM, or when the 500-document cap has
   hidden some demand.

It deliberately does **not** reserve stock, create work orders or post ledger
entries. A planner still starts a batch from the production screen. ERPNext's
Work Order, Routing, Workstation and Production Plan doctypes are much richer;
this is the useful 80% that fits the current schema.

## 2. Reorder Suggestions (`/purchase-orders/suggestions`)

`GET /api/purchase-orders/suggestions` — `purchase.read`.

Lists active items at or below `minStock`, with:

- the short quantity,
- a suggested order quantity (reorder up to twice the reorder level),
- the rate and vendor from the latest **accepted** GRN for that item (falling
  back to the item master's `purchaseRate`),
- UOM, GST rate and the last purchase date.

`POST /api/purchase-orders/suggestions/purchase-order` — `purchase.create`.
Creates **one** `PENDING_APPROVAL` purchase order from the selected lines.
Server-side totals are recalculated with the same rule as a manually created
PO. Unknown items, customers used as vendors and zero rates are rejected.
Stock is untouched until the PO is approved and a GRN is accepted.

## 3. Receivables Ageing (`/receivables-aging`)

`GET /api/reports/receivables-aging.json?asOf=YYYY-MM-DD` — `report.read`.

Open invoices (`ISSUED`, `PARTIALLY_PAID`, `OVERDUE`) are bucketed by days past
the **due date**: not yet due, 1–30, 31–60, 61–90 and over 90. Only the unpaid
balance (`total - amountPaid`) is counted; fully paid invoices are excluded.
The response includes per-party invoice detail, grand totals and a cap warning
when more than 5,000 invoices are open. `asOf` defaults to today and is
strictly validated.

## 4. Hardening included in the same pass

- Every controller `audit(req, …)` call is awaited. A source-scan contract test
  (`tests/unit/auditContract.test.js`) prevents a future unawaited call.
- Machine and project writes now run through Zod schemas. Invalid enum values
  and missing names/codes return 400 instead of reaching Prisma; a date picker
  sending `''` is normalized to `null`.
- Production batch completion rejects zero/zero results and quantities with
  more precision than the DECIMAL(14,3) stock columns.
- The item weight-preview body and dispatch status path parameter are
  validated.
- Report rows with no challan date now render a blank date instead of silently
  showing today's date.

## Known limits

- No Work Order, Routing, Workstation, serial/batch numbers, price lists,
  subcontracting, landed-cost vouchers or EDI documents. Do not assume those
  ERPNext doctypes exist here.
- Inventory valuation is moving-average stock quantity, not perpetual
  accounting ledgers; the ageing report is informational, not a statutory
  reconciliation.
- No feature here changes GST returns, Tally export or the existing stock
  movement rules.
