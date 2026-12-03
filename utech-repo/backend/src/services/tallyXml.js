'use strict';

// Minimal Tally XML import envelope. Tally's HTTP interface expects an
// <ENVELOPE> with <IMPORTDATA>/<REQUESTDATA>/<TALLYMESSAGE>; a bare
// <TALLYMESSAGE> is an export fragment and is not accepted by Import Data.
// The old exporter emitted the bare fragment, a hyphenated date and nested
// <LEDGERENTRIES> wrappers, so a "successful" download failed silently in Tally.

function xmlEscape(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Tally dates are YYYYMMDD, not YYYY-MM-DD and not ISO timestamps.
function tallyDate(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

function envelope(messages, { reportName = 'All Masters', namespace = 'TALLY' } = {}) {
  const body = Array.isArray(messages) ? messages.join('\n') : String(messages || '');
  return `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
  <HEADER>
    <TALLYREQUEST>Import Data</TALLYREQUEST>
  </HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>${xmlEscape(reportName)}</REPORTNAME>
        <STATICVARIABLES>
          <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
        </STATICVARIABLES>
      </REQUESTDESC>
      <REQUESTDATA>
        <TALLYMESSAGE xmlns="${xmlEscape(namespace)}">
${body}
        </TALLYMESSAGE>
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;
}

function ledgerXml(party, parent = 'Sundry Debtors') {
  const ledgerParent = String(party.type || '').toUpperCase() === 'VENDOR'
    ? 'Sundry Creditors'
    : parent;
  const address = [party.addressLine1, party.addressLine2, party.city, party.state, party.pincode]
    .filter(Boolean).map(xmlEscape).join(', ');
  return `      <LEDGER>
        <NAME>${xmlEscape(party.code)}</NAME>
        <PARENT>${xmlEscape(ledgerParent)}</PARENT>
        <ADDRESS>${address}</ADDRESS>
        <COUNTRY>${xmlEscape(party.country || 'India')}</COUNTRY>
        ${party.gstin ? `<GSTIN>${xmlEscape(party.gstin)}</GSTIN>` : ''}
        ${party.pan ? `<PANNUMBER>${xmlEscape(party.pan)}</PANNUMBER>` : ''}
        <PINCODE>${xmlEscape(party.pincode)}</PINCODE>
        <STATE>${xmlEscape(party.state)}</STATE>
      </LEDGER>`;
}

function stockItemXml(item) {
  return `      <STOCKITEM>
        <NAME>${xmlEscape(item.code)}</NAME>
        <PARENT>Stock Items</PARENT>
        <BASEUNITS>${xmlEscape((item.uom && item.uom.code) || 'Nos')}</BASEUNITS>
        ${item.hsnCode ? `<HSNCODE>${xmlEscape(item.hsnCode)}</HSNCODE>` : ''}
        <GSTAPPLICABILITY>${Number(item.gstRate) > 0 ? 'Yes' : 'No'}</GSTAPPLICABILITY>
        <GSTRATE>${Number(item.gstRate || 0)}</GSTRATE>
        <RATE>${Number(item.saleRate || 0)}</RATE>
      </STOCKITEM>`;
}

function ledgerEntry(name, isDebit, amount) {
  return `        <LEDGERENTRIES.LIST>
          <LEDGERNAME>${xmlEscape(name)}</LEDGERNAME>
          <ISDEBIT>${isDebit ? 'Yes' : 'No'}</ISDEBIT>
          <AMOUNT>${Number(amount || 0).toFixed(2)}</AMOUNT>
        </LEDGERENTRIES.LIST>`;
}

/**
 * Sales voucher. Inventory lines carry the taxable (net-of-discount) value;
 * the party ledger is debited the gross invoice value; Sales and tax ledgers
 * are credited the balancing amounts. Without the Sales + tax credits the
 * voucher is unbalanced and Tally rejects or misstates the GST ledger.
 */
function voucherXml(invoice, config = {}) {
  const {
    salesLedger = 'Sales', cgstLedger = 'CGST', sgstLedger = 'SGST', igstLedger = 'IGST',
    roundOffLedger = 'Round Off',
  } = config;
  const subtotal = Number(invoice.subtotal || 0);
  const taxable = subtotal - Number(invoice.discount || 0);
  const roundOff = Number(invoice.roundOff || 0);
  // Invoice lines are stored before the header discount; Tally needs the
  // net-of-discount value so stock credits plus tax credits equal the debit.
  const factor = subtotal > 0 ? taxable / subtotal : 1;
  const lines = (invoice.lines || []).map((line) => `        <ALLINVENTORYENTRIES.LIST>
          <STOCKITEMNAME>${xmlEscape((line.item && line.item.code) || line.description)}</STOCKITEMNAME>
          <ISDEBIT>No</ISDEBIT>
          <RATE>${Number(line.rate || 0).toFixed(2)}</RATE>
          <ACTUALQTY>${Number(line.qty || 0)}</ACTUALQTY>
          <BILLEDQTY>${Number(line.qty || 0)}</BILLEDQTY>
          <AMOUNT>${(Number(line.amount || 0) * factor).toFixed(2)}</AMOUNT>
        </ALLINVENTORYENTRIES.LIST>`).join('\n');

  const cgst = Number(invoice.cgst || 0);
  const sgst = Number(invoice.sgst || 0);
  const igst = Number(invoice.igst || 0);
  const entries = [
    ledgerEntry(invoice.party && invoice.party.code, true, invoice.total),
    ledgerEntry(salesLedger, false, taxable),
    cgst > 0 ? ledgerEntry(cgstLedger, false, cgst) : '',
    sgst > 0 ? ledgerEntry(sgstLedger, false, sgst) : '',
    igst > 0 ? ledgerEntry(igstLedger, false, igst) : '',
    // Positive round-off increases the receivable and is a credit; negative
    // round-off reduces it and is a debit. Keep the XML amount positive and
    // express the direction using Tally's ISDEBIT flag.
    roundOff !== 0 ? ledgerEntry(roundOffLedger, roundOff < 0, Math.abs(roundOff)) : '',
  ].filter(Boolean).join('\n');

  return `      <VOUCHER>
        <DATE>${tallyDate(invoice.date)}</DATE>
        <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>
        <VOUCHERNUMBER>${xmlEscape(invoice.number)}</VOUCHERNUMBER>
        <PARTYLEDGERNAME>${xmlEscape(invoice.party && invoice.party.code)}</PARTYLEDGERNAME>
        <NARRATION>${xmlEscape(invoice.notes)}</NARRATION>
${lines}
${entries}
      </VOUCHER>`;
}

module.exports = {
  xmlEscape, tallyDate, envelope, ledgerXml, stockItemXml, voucherXml, ledgerEntry,
};
