# GST filing exports and Tally integration

This document describes the filing exports added in November 2026. They were
shaped after the public formats used by the open-source projects
[Free GST Billing Software](https://github.com/IamRamgarhia/Free-GST-Billing-Software)
(GSTR-1/3B, e-invoice, e-waybill) and the Tally XML connectors
[ramajayam-CA/Tally-Connector](https://github.com/ramajayam-CA/Tally-Connector),
[Accounting-Companion/TallyConnector](https://github.com/Accounting-Companion/TallyConnector)
and [dhananjay1405/tally-localhost-connector](https://github.com/dhananjay1405/tally-localhost-connector).
Only the parts that can be populated from UTech ERP's own tables were ported.

**Nothing here files a return or posts to the GST portal.** The API produces
files for review and manual upload.

## 1. Company configuration

Set these in `backend/.env` (see `.env.example`):

| Variable | Used for |
|---|---|
| `COMPANY_STATE_CODE` | Place of supply when a party has no state/GSTIN; also the seller state code on e-invoices |
| `COMPANY_GSTIN` | **Required** for all three GST exports; the API returns a clear 400 when missing |
| `COMPANY_NAME`, `COMPANY_ADDRESS`, `COMPANY_EMAIL`, `COMPANY_PHONE` | `SellerDtls` of GST INV-01 |
| `COMPANY_CITY`, `COMPANY_PINCODE` | Seller city/pin on GST INV-01 (optional but recommended) |
| `TALLY_ENDPOINT` | Default local Tally XML server, normally `http://localhost:9000` |
| `TALLY_SALES_LEDGER`, `TALLY_CGST_LEDGER`, `TALLY_SGST_LEDGER`, `TALLY_IGST_LEDGER`, `TALLY_ROUNDOFF_LEDGER` | Ledger names written into imported sales vouchers; must exist in the Tally company |

## 2. Endpoints and UI

All endpoints require a bearer token. The permission is the same one the UI
uses to show the button, so no role sees a button that 403s.

| Endpoint | Permission | UI entry |
|---|---|---|
| `GET /api/reports/gstr-1.json?period=MMYYYY` | `report.read` | Analytics → GST Filing |
| `GET /api/reports/gstr-3b.json?period=MMYYYY` | `report.read` | Analytics → GST Filing |
| `GET /api/invoices/:id/e-invoice.json` | `invoice.read` | Invoice detail → **e-invoice JSON** |
| `GET /api/tally/export/masters?type=parties\|items&version=prime2.1` | `report.read` | Reports & Exports → Tally Export |
| `GET /api/tally/export/vouchers?type=invoices&from=YYYY-MM-DD&to=YYYY-MM-DD` | `report.read` | Reports & Exports → Tally Export |
| `POST /api/tally/sync` | `report.update` | API only (see §5) |

`period` also accepts `YYYY-MM`. The whole calendar month is included using
local midnights, the same convention as the other date-range reports.

## 3. What is in each file

### GSTR-1
A draft JSON with `gstin`, `fp`, `b2b` (registered buyers), `b2cl`
(unregistered inter-state invoices above ₹2,50,000), `b2cs` (aggregated other
B2C), `cdnr`/`cdnur` (processed credit notes), `hsn` (HSN summary) and
`doc_issue`. Line values are net of the invoice's header discount, allocated
proportionally; line tax is scaled so it adds up to the stored header CGST/SGST/IGST
to the paisa. Cancelled invoices and draft credit notes are excluded.

Cess, reverse charge, exports under LUT, nil-rated/exempt supplies and
amendments are **not** inferred: they are omitted or zero rather than guessed.
Missing HSN codes are reported in the `X-GST-Warnings` response header and in
the UI, while the downloaded JSON stays valid for portal upload.

### GSTR-3B
A **worksheet**: `sup_details.osup_det` (outward taxable value and taxes, net of
processed credit notes), `inter_sup.unreg_details` (inter-state B2C by place of
supply), zeroed ITC slots and a derived `sum_tx`. Input tax credit, reverse
charge, interest and prior-period adjustments are not stored by this ERP and
must be edited/verified by the accountant before filing. The UI says so.

### GST INV-01 (e-invoice)
One invoice in the standard `Version: 1.1` shape: `TranDtls`, `DocDtls`,
`SellerDtls`, `BuyerDtls`, `ItemList` and `ValDtls`. Dates are `DD/MM/YYYY`,
place of supply comes from the buyer's GSTIN, and `TotInvVal` is the stored
invoice total including round-off.

### Tally XML
Exports are complete `ENVELOPE → BODY → IMPORTDATA → REQUESTDATA → TALLYMESSAGE`
documents with `TALLYREQUEST=Import Data`, so they can be imported from Tally's
Import Data screen as well as posted to its HTTP server. Dates are `YYYYMMDD`.
Sales vouchers contain flat `ALLINVENTORYENTRIES.LIST` and
`LEDGERENTRIES.LIST` nodes, a party debit for the rounded gross invoice value,
and balancing Sales + CGST/SGST/IGST + round-off entries. Positive round-off
credits the configured `TALLY_ROUNDOFF_LEDGER`; negative round-off debits it.
`Tally.ERP 9` (UDF namespace) and Tally Prime 2.0/2.1 are selectable with
`?version=`.

## 4. Safety properties covered by tests

- GST report ranges are validated before querying; their report-specific cap is
  5,000 rows. Tally vouchers require both dates, allow at most 92 days, 500
  invoices, 100 lines per invoice and 5 MiB of final XML. Master exports cap at
  500 rows and 5 MiB. Oversized requests return 400/413 rather than partial
  downloads.
- Tax amounts on GSTR-1 lines reconcile exactly to the invoice header.
- XML escaping, Tally envelope/flat list structure and positive/negative
  round-off balancing entries are asserted.
- Tally sync limits target hosts to private addresses on the configured port,
  resolves hostnames once, rejects any mixed/public DNS answer and pins the
  socket to the validated private IP. Redirects and environment proxies are
  disabled; URLs with credentials and oversized XML are rejected.
- Export routes are rate-limited separately from ordinary API traffic, and
  every completed export writes an `AuditLog` row with user, period/count and
  version.

Run them with:

```bash
cd backend  && npm test -- tests/unit/gstReturns.test.js tests/unit/tallyXml.test.js tests/api/gstAndTallyExports.test.js
cd frontend && npm test -- tests/components/gstAndEinvoiceDownloads.test.jsx
```

## 5. Direct push to Tally (`POST /api/tally/sync`)

Tally must be running with its XML/HTTP server enabled (usually
`http://<tally-machine>:9000`) on the same LAN. The target port must match the
configured `TALLY_ENDPOINT` port (normally 9000). A hostname must resolve only
to private LAN addresses; public/mixed DNS answers, link-local/metadata
addresses, public URLs and credentials in the URL are rejected. The backend
pins the socket to the address it validated, and redirects and environment
proxies are disabled to prevent DNS-rebinding and proxy bypass.
Send the XML produced by one of the export endpoints as the `data` string:

```json
{
  "endpoint": "http://192.168.1.20:9000",
  "version": "prime2.1",
  "data": "<ENVELOPE>…</ENVELOPE>"
}
```

An HTTP success alone is not proof of a successful import. The sync endpoint
rejects responses with explicit Tally `LINEERROR` or nonzero `ERRORS`, but
other response formats still need to be checked in Tally. The sync response
asks the operator to verify the import results.

Imports are not idempotent: importing the same voucher twice can create
duplicate entries in Tally. Export a period once, check it in Tally, and keep a
record of what was imported.
