'use strict';

// GST return builders shared by the GSTR-1 / GSTR-3B / e-invoice endpoints.
//
// All money is Decimal arithmetic rounded once to paise. Invoice headers are
// authoritative for totals: GSTR line tax amounts are forced to add up to the
// stored header tax, so a filed return can never disagree with the invoice PDF
// because of a rounding difference.
//
// Cess, reverse charge, exports and amendments are NOT inferred — the app has
// no fields for them. Zero/none is written explicitly and the UI warns the
// user to review those sections before filing.

const Decimal = require('decimal.js');
const { gstinHealth } = require('../utils/gstin');
const Money = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
const dec = (v) => new Money(v == null ? 0 : v);
const rs = (v) => dec(v).toDecimalPlaces(2).toNumber();
const qty = (v) => dec(v).toDecimalPlaces(3).toNumber();

// Accept MMYYYY (portal "fp") or YYYY-MM (date picker) and return both the
// portal period and inclusive local date bounds for the whole month.
function parsePeriod(value) {
  const text = String(value || '').trim();
  let month;
  let year;
  let match = text.match(/^(\d{2})(\d{4})$/);
  if (match) {
    month = Number(match[1]);
    year = Number(match[2]);
  } else {
    match = text.match(/^(\d{4})-(\d{2})$/);
    if (match) {
      year = Number(match[1]);
      month = Number(match[2]);
    }
  }
  if (!match || month < 1 || month > 12 || year < 2000 || year > 2100) {
    const err = new Error('Invalid period. Use MMYYYY (e.g. 032026) or YYYY-MM.');
    err.statusCode = 400;
    throw err;
  }
  // local midnight, matching how the rest of the app prints dates (see utils/dates.js)
  const from = new Date(year, month - 1, 1);
  const to = new Date(year, month, 1);
  return { fp: `${String(month).padStart(2, '0')}${year}`, from, to };
}

function fmtDate(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}-${mm}-${d.getFullYear()}`;
}

function fmtEinvoiceDate(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}

function stateCodeOf(gstin) {
  const m = String(gstin || '').trim().slice(0, 2);
  return /^\d{2}$/.test(m) ? m : null;
}

// The header discount is a flat amount with no per-line allocation stored.
// Allocate it in proportion to line value, exactly as utils/gst.calcTaxes does
// for the invoice itself, then make the last line absorb residual paise.
function lineValues(lines, headerDiscount = 0) {
  const amounts = lines.map((l) => dec(l.qty || 0).times(dec(l.rate || 0)).toDecimalPlaces(2));
  const subtotal = amounts.reduce((sum, a) => sum.plus(a), dec(0));
  const disc = Money.min(dec(headerDiscount), subtotal);
  const keep = subtotal.gt(0) ? subtotal.minus(disc).div(subtotal) : dec(1);
  const taxable = amounts.map((a) => a.times(keep).toDecimalPlaces(2));
  if (taxable.length) {
    const delta = subtotal.minus(disc).minus(taxable.reduce((s, a) => s.plus(a), dec(0)));
    taxable[taxable.length - 1] = taxable[taxable.length - 1].plus(delta).toDecimalPlaces(2);
  }
  return taxable;
}

function splitTax(taxable, gstRate, intra, headerAmounts) {
  const exact = dec(taxable).times(dec(gstRate || 0)).div(100);
  const igst = intra ? dec(0) : exact.toDecimalPlaces(2);
  const cgst = intra ? exact.div(2).toDecimalPlaces(2) : dec(0);
  const sgst = intra ? exact.minus(cgst) : dec(0);
  // Prefer the stored header tax so the return reconciles to the PDF.
  return {
    igst: headerAmounts && headerAmounts.igst != null ? dec(headerAmounts.igst) : igst,
    cgst: headerAmounts && headerAmounts.cgst != null ? dec(headerAmounts.cgst) : cgst,
    sgst: headerAmounts && headerAmounts.sgst != null ? dec(headerAmounts.sgst) : sgst,
  };
}

function taxDet(gstRate, taxable, tax) {
  return {
    rt: Number(gstRate || 0),
    txval: rs(taxable),
    camt: rs(tax.cgst),
    samt: rs(tax.sgst),
    iamt: rs(tax.igst),
    csamt: 0,
  };
}

function itemNumber(line, index) {
  return { num: index + 1, itm_det: taxDet(line.gstRate, line._taxable, line._tax) };
}

// Allocate the header tax over lines proportionally to taxable value, with the
// last line taking the residual. Returns a new array; never mutates the input.
function withLineTaxes(lines, invoice) {
  const taxable = lineValues(lines, invoice.discount);
  const totalTaxable = taxable.reduce((s, a) => s.plus(a), dec(0));
  const header = {
    cgst: dec(invoice.cgst), sgst: dec(invoice.sgst), igst: dec(invoice.igst),
  };
  const rows = lines.map((line, i) => ({
    ...line,
    _taxable: taxable[i],
    _tax: splitTax(taxable[i], line.gstRate, Number(invoice.igst || 0) === 0, null),
  }));
  // Scale the per-line split so it sums to the stored header amounts exactly.
  for (const key of ['cgst', 'sgst', 'igst']) {
    if (totalTaxable.lte(0)) break;
    let allocated = dec(0);
    rows.forEach((row, i) => {
      if (i === rows.length - 1) {
        row._tax[key] = header[key].minus(allocated).toDecimalPlaces(2);
      } else {
        const share = header[key].times(row._taxable).div(totalTaxable).toDecimalPlaces(2);
        row._tax[key] = share;
        allocated = allocated.plus(share);
      }
    });
  }
  return rows;
}

function posOf(invoice, companyStateCode) {
  return stateCodeOf(invoice.party && invoice.party.gstin)
    || stateCodeOf(invoice.party && invoice.party.stateCode)
    || companyStateCode
    || '00';
}

function hsnOf(line) {
  return String(line.hsnCode || (line.item && line.item.hsnCode) || '').replace(/\D/g, '') || '';
}

/**
 * Pre-filing review of the register. The portal JSON is built from whatever
 * the books contain; these checks catch the traps a correct-looking total
 * hides (Fortax GSTR-1/3B skill + GitHub GST billing projects). Warnings are
 * advisory: they travel in the X-GST-Warnings header and never block a
 * download, because the CA — not this code — decides how to fix an invoice.
 */
function reviewGstRegister({ invoices = [], salesReturns = [], companyStateCode = null }) {
  const warnings = [];
  const add = (message) => { if (!warnings.includes(message)) warnings.push(message); };
  const buckets = {
    notFinal: [], mismatch: [], negative: [], missingPartyGstin: [], badGstin: [],
  };
  const flag = (key, number) => { if (buckets[key].length < 3) buckets[key].push(number); };
  const more = (key, count) => (count > 3 ? ` (+${count - 3} more)` : '');

  let notFinalCount = 0;
  let mismatchCount = 0;
  let negativeCount = 0;
  let missingGstinCount = 0;
  let badGstinCount = 0;
  const checkedGstins = new Set();

  for (const inv of invoices) {
    if (inv.status !== 'ISSUED' && inv.status !== 'PARTIALLY_PAID') {
      notFinalCount += 1;
      flag('notFinal', `${inv.number} (${inv.status})`);
    }
    const pos = posOf(inv, companyStateCode);
    const cgst = Number(inv.cgst || 0);
    const sgst = Number(inv.sgst || 0);
    const igst = Number(inv.igst || 0);
    if ((pos && companyStateCode && pos !== companyStateCode && (cgst > 0 || sgst > 0) && igst === 0)
      || (pos && companyStateCode && pos === companyStateCode && igst > 0)) {
      mismatchCount += 1;
      flag('mismatch', inv.number);
    }
    if ((inv.lines || []).some((l) => Number(l.qty) <= 0 || Number(l.amount ?? l.val ?? 0) < 0)) {
      negativeCount += 1;
      flag('negative', inv.number);
    }
    const gstin = inv.party && inv.party.gstin ? String(inv.party.gstin).trim().toUpperCase() : '';
    if (!gstin) {
      missingGstinCount += 1;
      flag('missingPartyGstin', inv.number);
    } else if (!checkedGstins.has(gstin)) {
      checkedGstins.add(gstin);
      const health = gstinHealth(gstin);
      if (!health.checksumValid) {
        badGstinCount += 1;
        flag('badGstin', gstin);
      }
    }
  }

  if (notFinalCount) add(`Review before filing: ${notFinalCount} document(s) are not final issued invoices${more('notFinal', notFinalCount)} — ${buckets.notFinal.join(', ')}.`);
  if (mismatchCount) add(`Tax head may not match place of supply on ${mismatchCount} invoice(s)${more('mismatch', mismatchCount)} — ${buckets.mismatch.join(', ')}. IGST is due for other states, CGST+SGST within the state.`);
  if (negativeCount) add(`Check minus/zero lines on ${negativeCount} invoice(s)${more('negative', negativeCount)} — ${buckets.negative.join(', ')}. Discounts and refunds need a credit note, not a negative line.`);
  if (missingGstinCount) add(`${missingGstinCount} invoice(s)${more('missingPartyGstin', missingGstinCount)} have no buyer GSTIN — confirm B2C place of supply before filing.`);
  if (badGstinCount) add(`${badGstinCount} GSTIN(s) failed the local check-digit test${more('badGstin', badGstinCount)} — ${buckets.badGstin.join(', ')}. Verify the digits before upload.`);

  const hasReturns = salesReturns.some((r) => r.status === 'PROCESSED');
  if (hasReturns) add('Credit notes are reported in the CDN section only when processed; confirm the original invoice number and reason match the portal record.');
  if (invoices.some((inv) => (inv.lines || []).some((l) => !hsnOf(l)))) {
    add('Confirm the HSN summary digit rule for this period (4 digits up to ₹5 crore aggregate turnover, 6 digits above) before filing.');
  }
  return warnings;
}

function dedupeWarnings(warnings) {
  return [...new Set(warnings.filter(Boolean))];
}

/**
 * GSTR-1 "draft for filing" JSON. Sections the app cannot know (amendments,
 * reverse charge, nil-rated/exempt, exports under LUT, cess) are omitted or
 * zero rather than guessed. Missing HSN codes are reported in the warnings
 * array so the UI can tell the user to fix the item master before filing.
 */
function buildGstr1({ companyGstin, companyStateCode, period, invoices = [], salesReturns = [] }) {
  const fp = period && period.fp ? period.fp : parsePeriod(period).fp;
  const b2b = new Map();
  const b2cl = new Map();
  const b2cs = new Map();
  const cdnr = new Map();
  const hsn = new Map();
  const warnings = [];
  let gt = dec(0);
  let invCount = 0;
  let invValue = dec(0);
  let missingHsn = 0;

  const addHsn = (row, tax) => {
    const code = hsnOf(row);
    if (!code) missingHsn += 1;
    const uom = String((row.item && row.item.uom && row.item.uom.code) || 'NOS');
    const key = `${code}|${Number(row.gstRate || 0)}|${uom}`;
    const entry = hsn.get(key) || {
      hsn_sc: code, desc: row.description || (row.item && row.item.name) || '',
      uqc: uom, qty: 0, val: dec(0), tax: { cgst: dec(0), sgst: dec(0), igst: dec(0) },
    };
    entry.qty = qty(dec(entry.qty).plus(dec(row.qty || 0)));
    entry.val = entry.val.plus(dec(row._taxable)).plus(tax.cgst).plus(tax.sgst).plus(tax.igst);
    entry.tax.cgst = entry.tax.cgst.plus(tax.cgst);
    entry.tax.sgst = entry.tax.sgst.plus(tax.sgst);
    entry.tax.igst = entry.tax.igst.plus(tax.igst);
    hsn.set(key, entry);
  };

  for (const invoice of invoices) {
    if (invoice.status === 'CANCELLED') continue;
    const pos = posOf(invoice, companyStateCode);
    if (pos === '00' && !companyStateCode) warnings.push(`Invoice ${invoice.number}: no place of supply`);
    const rows = withLineTaxes(invoice.lines || [], invoice);
    const taxableTotal = rows.reduce((s, r) => s.plus(r._taxable), dec(0));
    const value = dec(invoice.total || 0);
    gt = gt.plus(value);
    invCount += 1;
    invValue = invValue.plus(value);

    const inv = {
      inum: invoice.number,
      idt: fmtDate(invoice.date),
      val: rs(value),
      pos,
      rchrg: 'N',
      inv_typ: 'R',
      itms: rows.map(itemNumber),
    };
    const ctin = invoice.party && invoice.party.gstin ? String(invoice.party.gstin).trim() : '';
    if (ctin) {
      const group = b2b.get(ctin) || { ctin, cfs: 'N', inv: [] };
      group.inv.push(inv);
      b2b.set(ctin, group);
    } else if (Number(invoice.igst || 0) > 0 && value.gte(250000)) {
      const group = b2cl.get(pos) || { pos, inv: [] };
      group.inv.push(inv);
      b2cl.set(pos, group);
    } else {
      // B2CS is an aggregate: one row per place/rate/supply type.
      const key = `${pos}|${Number(invoice.lines?.[0]?.gstRate || 0)}|${Number(invoice.igst || 0) > 0 ? 'INTER' : 'INTRA'}`;
      const entry = b2cs.get(key) || {
        sply_tp: Number(invoice.igst || 0) > 0 ? 'INTER' : 'INTRA',
        pos, typ: 'OE', rt: Number(invoice.lines?.[0]?.gstRate || 0),
        txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0,
      };
      entry.txval = rs(dec(entry.txval).plus(taxableTotal));
      entry.iamt = rs(dec(entry.iamt).plus(dec(invoice.igst)));
      entry.camt = rs(dec(entry.camt).plus(dec(invoice.cgst)));
      entry.samt = rs(dec(entry.samt).plus(dec(invoice.sgst)));
      b2cs.set(key, entry);
    }
    for (const row of rows) addHsn(row, row._tax);
  }

  // Processed credit notes only: a draft/approved return has not been issued
  // to the customer and must not be reported to GSTN yet.
  for (const ret of salesReturns) {
    if (ret.status !== 'PROCESSED') continue;
    const rows = withLineTaxes(ret.lines || [], ret);
    const groupKey = ret.party && ret.party.gstin ? String(ret.party.gstin).trim() : posOf(ret, companyStateCode);
    const group = cdnr.get(groupKey) || (
      ret.party && ret.party.gstin
        ? { ctin: groupKey, nt: [] }
        : { pos: groupKey, nt: [] }
    );
    group.nt.push({
      ntty: 'C',
      nt_num: ret.number,
      nt_dt: fmtDate(ret.date),
      rsn: ret.reason || 'Sales return',
      inum: ret.invoice ? ret.invoice.number : '',
      idt: fmtDate(ret.invoice && ret.invoice.date),
      val: rs(ret.total),
      itms: rows.map(itemNumber),
    });
    cdnr.set(groupKey, group);
  }

  const hsnData = [...hsn.values()].map((e, i) => ({
    num: i + 1,
    hsn_sc: e.hsn_sc,
    desc: e.desc,
    uqc: e.uqc,
    qty: e.qty,
    val: rs(e.val),
    txval: rs(e.val.minus(e.tax.cgst).minus(e.tax.sgst).minus(e.tax.igst)),
    iamt: rs(e.tax.igst), camt: rs(e.tax.cgst), samt: rs(e.tax.sgst), csamt: 0,
  }));

  if (missingHsn) warnings.push(`${missingHsn} line(s) have no HSN code — fill Item → HSN before filing.`);
  warnings.push(...reviewGstRegister({ invoices, salesReturns, companyStateCode }));
  if (invoices.some((i) => i.reverseCharge)) {
    warnings.push('Some invoices are marked reverse charge — GSTR-1 puts outward RCM supplies in a separate table. Review those rows on the portal before filing.');
  }

  return {
    gstin: companyGstin,
    fp,
    gt: rs(gt),
    cur_gt: rs(gt),
    b2b: [...b2b.values()],
    b2cl: [...b2cl.values()],
    b2cs: [...b2cs.values()],
    cdnr: [...cdnr.values()].filter((g) => g.ctin),
    cdnur: [...cdnr.values()].filter((g) => g.pos),
    hsn: { data: hsnData },
    doc_issue: {
      doc_det: [{
        doc_nm: 'Tax Invoice',
        doc_cnt: invCount,
        doc_val: rs(invValue),
      }],
    },
    warnings: dedupeWarnings(warnings),
  };
}

const ZERO_TAX = () => ({ txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 });

/**
 * GSTR-3B worksheet. Outward supplies and tax liability are derived from
 * issued invoices minus processed credit notes. ITC, reverse charge and
 * interest cannot be derived from this app's data and are written as zeros —
 * the filing UI must say so, not imply the return is complete.
 */
function buildGstr3b({ companyGstin, period, invoices = [], salesReturns = [] }) {
  const fp = period && period.fp ? period.fp : parsePeriod(period).fp;
  const totals = { ...ZERO_TAX() };
  const byPos = new Map();
  for (const invoice of invoices) {
    if (invoice.status === 'CANCELLED') continue;
    const rows = withLineTaxes(invoice.lines || [], invoice);
    totals.txval = rs(dec(totals.txval).plus(rows.reduce((s, r) => s.plus(r._taxable), dec(0))));
    totals.camt = rs(dec(totals.camt).plus(dec(invoice.cgst)));
    totals.samt = rs(dec(totals.samt).plus(dec(invoice.sgst)));
    totals.iamt = rs(dec(totals.iamt).plus(dec(invoice.igst)));
    if (Number(invoice.igst || 0) > 0 && !(invoice.party && invoice.party.gstin)) {
      const pos = posOf(invoice, null);
      const row = byPos.get(pos) || { pos, txval: 0, iamt: 0 };
      row.txval = rs(dec(row.txval).plus(rows.reduce((s, r) => s.plus(r._taxable), dec(0))));
      row.iamt = rs(dec(row.iamt).plus(dec(invoice.igst)));
      byPos.set(pos, row);
    }
  }
  for (const ret of salesReturns) {
    if (ret.status !== 'PROCESSED') continue;
    const rows = withLineTaxes(ret.lines || [], ret);
    totals.txval = rs(dec(totals.txval).minus(rows.reduce((s, r) => s.plus(r._taxable), dec(0))));
    totals.camt = rs(dec(totals.camt).minus(dec(ret.cgst)));
    totals.samt = rs(dec(totals.samt).minus(dec(ret.sgst)));
    totals.iamt = rs(dec(totals.iamt).minus(dec(ret.igst)));
  }
  return {
    gstin: companyGstin,
    ret_period: fp,
    sup_details: { osup_det: totals, osup_nil_exmp: ZERO_TAX(), isup_rev: ZERO_TAX(), osup_zero: ZERO_TAX(), osup_nongst: ZERO_TAX() },
    inter_sup: { unreg_details: [...byPos.values()], comp_details: [], uin_details: [] },
    itc_elg: {
      itc_avl: ['IMPG', 'IMPS', 'IPD', 'IDP', 'OTH'].map((ty) => ({ ty, ...ZERO_TAX() })),
      itc_rev: [],
      itc_lost: [],
    },
    inward_sup: { isup_rev: ZERO_TAX() },
    sum_tx: {
      cgst: Math.max(0, totals.camt),
      sgst: Math.max(0, totals.samt),
      igst: Math.max(0, totals.iamt),
      cess: 0,
    },
    warnings: dedupeWarnings([
      'ITC, reverse charge, interest and prior-period adjustments are NOT derived by UTech ERP — review and edit before filing.',
      ...reviewGstRegister({ invoices, salesReturns, companyStateCode: stateCodeOf(companyGstin) }),
    ]),
  };
}

/** GST INV-01 (e-invoice) JSON for one sales invoice. */
function buildEinvoice({ companyGstin, companyStateCode, company = {}, invoice }) {
  if (!companyGstin) {
    const err = new Error('COMPANY_GSTIN is not configured — set it on the server before generating e-invoices.');
    err.statusCode = 400;
    throw err;
  }
  if (!invoice) {
    const err = new Error('Invoice not found');
    err.statusCode = 404;
    throw err;
  }
  if (invoice.status === 'CANCELLED') {
    const err = new Error('Cancelled invoices cannot be sent for an IRN');
    err.statusCode = 400;
    throw err;
  }
  const party = invoice.party || {};
  const buyerGstin = party.gstin ? String(party.gstin).trim() : '';
  const pos = stateCodeOf(party.gstin) || stateCodeOf(party.stateCode) || companyStateCode || '00';
  const rows = withLineTaxes(invoice.lines || [], invoice);
  const warnings = [];
  if (!buyerGstin) warnings.push('Buyer has no GSTIN — e-invoicing is mandatory only for B2B supplies.');

  const items = rows.map((row, i) => ({
    Slno: String(i + 1),
    PrdDesc: row.description || (row.item && row.item.name) || 'Item',
    IsServc: 'N',
    HsnCd: hsnOf(row),
    Qty: qty(row.qty),
    Unit: String((row.item && row.item.uom && row.item.uom.code) || 'NOS').slice(0, 6).toUpperCase(),
    UnitPrice: rs(row.rate),
    AssAmt: rs(row._taxable),
    GstRt: Number(row.gstRate || 0),
    IgstAmt: rs(row._tax.igst),
    CgstAmt: rs(row._tax.cgst),
    SgstAmt: rs(row._tax.sgst),
    TotAmt: rs(dec(row._taxable).plus(row._tax.igst).plus(row._tax.cgst).plus(row._tax.sgst)),
  }));
  if (items.some((i) => !i.HsnCd)) warnings.push('At least one line has no HSN code — fill it before generating an IRN.');
  if (invoice.reverseCharge) {
    warnings.push('RegRev is Y — this supply is under reverse charge. Confirm it is actually notified under section 9(3)/9(4) and report it in the correct GSTR-1 table.');
  }

  return {
    Version: '1.1',
    TranDtls: {
      TaxSch: 'GST',
      SupTyp: buyerGstin ? 'B2B' : 'B2C',
      RegRev: invoice.reverseCharge ? 'Y' : 'N',
      EcmGstin: null,
      IgstOnIntra: 'N',
    },
    DocDtls: { Typ: 'INV', No: invoice.number, Dt: fmtEinvoiceDate(invoice.date) },
    SellerDtls: {
      Gstin: companyGstin,
      LglNm: company.name || 'U-Tech Automation Industries',
      TrdNm: company.name || 'U-Tech Automation Industries',
      Addr1: (company.address || '').slice(0, 100),
      Loc: (company.city || '').slice(0, 50),
      Pin: Number(company.pincode || 0) || 0,
      Stcd: String(companyStateCode || '').slice(0, 2),
      Ph: company.phone || '',
      Em: company.email || '',
    },
    BuyerDtls: {
      Gstin: buyerGstin,
      LglNm: party.name || '',
      TrdNm: party.nickName || party.name || '',
      Pos: pos,
      Addr1: (party.addressLine1 || '').slice(0, 100),
      Loc: party.city || '',
      Pin: Number(party.pincode || 0) || 0,
      Stcd: stateCodeOf(buyerGstin) || stateCodeOf(party.stateCode) || '',
    },
    ItemList: items,
    ValDtls: {
      AssVal: rs(dec(invoice.subtotal || 0).minus(dec(invoice.discount || 0))),
      CgstVal: rs(invoice.cgst),
      SgstVal: rs(invoice.sgst),
      IgstVal: rs(invoice.igst),
      CesVal: 0,
      StCesVal: 0,
      Discount: rs(invoice.discount),
      OthChrg: 0,
      RndOffAmt: rs(invoice.roundOff),
      TotInvVal: rs(invoice.total),
    },
    warnings,
  };
}

module.exports = {
  parsePeriod, buildGstr1, buildGstr3b, buildEinvoice,
  // exported for unit tests of the rounding rules
  lineValues, withLineTaxes,
};
