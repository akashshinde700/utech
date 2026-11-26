'use strict';

import { describe, it, expect } from 'vitest';
import {
  parsePeriod, buildGstr1, buildGstr3b, buildEinvoice, lineValues,
} from '../../src/services/gstReturns';

const COMPANY = { companyGstin: '27AAPFU0939F1ZV', companyStateCode: '27' };
const PERIOD = parsePeriod('032026');

const item = { id: 1, code: 'RB-1', name: 'Round bar', hsnCode: '7304', uom: { code: 'KGS' } };
const intraInvoice = {
  id: 1,
  number: 'INV-001',
  date: new Date(2026, 2, 5),
  status: 'ISSUED',
  subtotal: 100000,
  discount: 0,
  cgst: 9000,
  sgst: 9000,
  igst: 0,
  roundOff: 0,
  total: 118000,
  party: { name: 'Registered Buyer', gstin: '29AABCU9603R1ZM', stateCode: '29' },
  lines: [{ description: 'Round bar', qty: 10, rate: 10000, gstRate: 18, hsnCode: '7304', item }],
};
const interInvoice = {
  ...intraInvoice,
  id: 2,
  number: 'INV-002',
  party: { name: 'Walk-in Customer', gstin: null, stateCode: null },
  subtotal: 300000,
  cgst: 0,
  sgst: 0,
  igst: 54000,
  total: 354000,
  lines: [{ description: 'Round bar', qty: 1, rate: 300000, gstRate: 18, item }],
};
const creditNote = {
  id: 3,
  number: 'SR-001',
  date: new Date(2026, 2, 20),
  status: 'PROCESSED',
  subtotal: 1000,
  discount: 0,
  cgst: 90,
  sgst: 90,
  igst: 0,
  total: 1180,
  reason: 'Damaged goods',
  party: intraInvoice.party,
  invoice: { number: 'INV-001', date: intraInvoice.date },
  lines: [{ description: 'Round bar', qty: 1, rate: 1000, gstRate: 18, hsnCode: '7304', item }],
};

describe('parsePeriod', () => {
  it('accepts both the portal and date-picker shapes, inclusive of the whole month', () => {
    expect(parsePeriod('032026')).toMatchObject({ fp: '032026' });
    expect(parsePeriod('2026-03')).toMatchObject({ fp: '032026' });
    expect(parsePeriod('032026').to.getMonth()).toBe(3); // April, exclusive
  });

  it('rejects impossible periods instead of silently filing the wrong month', () => {
    for (const bad of ['', '132026', '2026-13', '03202', '322026']) {
      expect(() => parsePeriod(bad)).toThrow(/Invalid period/);
    }
  });
});

describe('lineValues', () => {
  it('allocates a header discount proportionally and keeps paise exact', () => {
    const rows = lineValues([
      { qty: 1, rate: 100.05 },
      { qty: 1, rate: 100.05 },
      { qty: 1, rate: 100.05 },
    ], 100);
    const total = rows.reduce((s, v) => s + v.toNumber(), 0);
    expect(total).toBeCloseTo(200.15, 2);
  });
});

describe('buildGstr1', () => {
  const payload = buildGstr1({ ...COMPANY, period: PERIOD, invoices: [intraInvoice], salesReturns: [creditNote] });

  it('groups registered buyers into b2b with tax split matching the invoice header', () => {
    expect(payload.b2b).toHaveLength(1);
    expect(payload.b2b[0].ctin).toBe('29AABCU9603R1ZM');
    const inv = payload.b2b[0].inv[0];
    expect(inv).toMatchObject({ inum: 'INV-001', idt: '05-03-2026', pos: '29', inv_typ: 'R', val: 118000 });
    expect(inv.itms[0].itm_det).toMatchObject({ txval: 100000, rt: 18, camt: 9000, samt: 9000, iamt: 0 });
  });

  it('reports processed credit notes only', () => {
    expect(payload.cdnr[0].nt[0]).toMatchObject({ ntty: 'C', nt_num: 'SR-001', rsn: 'Damaged goods', val: 1180 });
    const drafts = buildGstr1({
      ...COMPANY, period: PERIOD, invoices: [], salesReturns: [{ ...creditNote, status: 'DRAFT' }],
    });
    expect(drafts.cdnr).toEqual([]);
  });

  it('builds the HSN summary and document count', () => {
    expect(payload.hsn.data[0]).toMatchObject({ hsn_sc: '7304', qty: 10, val: 118000, camt: 9000, samt: 9000 });
    expect(payload.doc_issue.doc_det[0]).toMatchObject({ doc_cnt: 1, doc_val: 118000 });
  });

  it('puts unregistered inter-state sales above 2.5 lakh into b2cl', () => {
    const out = buildGstr1({ ...COMPANY, period: PERIOD, invoices: [interInvoice], salesReturns: [] });
    expect(out.b2cl[0].inv[0].itms[0].itm_det.iamt).toBe(54000);
    expect(out.b2b).toEqual([]);
  });

  it('warns about missing HSN instead of inventing a code', () => {
    const noHsn = buildGstr1({
      ...COMPANY, period: PERIOD,
      invoices: [{ ...intraInvoice, lines: [{ ...intraInvoice.lines[0], hsnCode: null, item: { ...item, hsnCode: null } }] }],
      salesReturns: [],
    });
    expect(noHsn.hsn.data[0].hsn_sc).toBe('');
    expect(noHsn.warnings.join(' ')).toMatch(/HSN/);
  });

  it('makes line taxes add up to the stored header tax after rounding', () => {
    const inv = {
      ...intraInvoice,
      subtotal: 100,
      cgst: 9,
      sgst: 9,
      total: 118,
      lines: [1, 2, 3].map((qty) => ({ description: 'odd', qty, rate: 16.67, gstRate: 18 })),
    };
    const out = buildGstr1({ ...COMPANY, period: PERIOD, invoices: [inv], salesReturns: [] });
    const itms = out.b2b[0].inv[0].itms;
    expect(itms.reduce((s, i) => s + i.itm_det.camt, 0)).toBeCloseTo(9, 2);
    expect(itms.reduce((s, i) => s + i.itm_det.samt, 0)).toBeCloseTo(9, 2);
  });
});

describe('buildGstr3b', () => {
  it('sums outward supplies and subtracts processed credit notes', () => {
    const out = buildGstr3b({ ...COMPANY, period: PERIOD, invoices: [intraInvoice], salesReturns: [creditNote] });
    expect(out.sup_details.osup_det).toMatchObject({ txval: 99000, camt: 8910, samt: 8910 });
    expect(out.itc_elg.itc_avl).toHaveLength(5);
    expect(out.warnings.join(' ')).toMatch(/ITC/);
  });
});

describe('buildEinvoice', () => {
  it('builds a GST INV-01 payload with seller, buyer and per-line tax', () => {
    const out = buildEinvoice({
      ...COMPANY,
      company: { name: 'U-Tech Automation Industries', address: 'Chikhali, Pune', pincode: 411062 },
      invoice: intraInvoice,
    });
    expect(out.Version).toBe('1.1');
    expect(out.TranDtls).toMatchObject({ TaxSch: 'GST', SupTyp: 'B2B' });
    expect(out.DocDtls).toMatchObject({ Typ: 'INV', No: 'INV-001', Dt: '05/03/2026' });
    expect(out.SellerDtls).toMatchObject({ Gstin: COMPANY.companyGstin, Stcd: '27', Pin: 411062 });
    expect(out.BuyerDtls).toMatchObject({ Gstin: '29AABCU9603R1ZM', Pos: '29' });
    expect(out.ItemList[0]).toMatchObject({ HsnCd: '7304', AssAmt: 100000, CgstAmt: 9000, SgstAmt: 9000 });
    expect(out.ValDtls.TotInvVal).toBe(118000);
  });

  it('refuses a cancelled invoice and a missing company GSTIN', () => {
    expect(() => buildEinvoice({ ...COMPANY, invoice: { ...intraInvoice, status: 'CANCELLED' } })).toThrow(/Cancelled/);
    expect(() => buildEinvoice({ companyGstin: '', invoice: intraInvoice })).toThrow(/COMPANY_GSTIN/);
  });
});

describe('pre-filing review warnings', () => {
  it('flags a tax head that disagrees with the place of supply', () => {
    const wrongHead = {
      ...intraInvoice,
      // Buyer in Karnataka (29) but CGST/SGST charged, no IGST.
      party: { name: 'Other state', gstin: '29AABCU9603R1ZM', stateCode: '29' },
      cgst: 9000, sgst: 9000, igst: 0,
    };
    const out = buildGstr1({ ...COMPANY, period: PERIOD, invoices: [wrongHead], salesReturns: [] });
    expect(out.warnings.join(' ')).toMatch(/place of supply/i);
    expect(out.warnings.join(' ')).toMatch(/INV-001/);
  });

  it('flags non-final documents, negative lines and a GSTIN typo without changing the JSON', () => {
    const draft = {
      ...intraInvoice, status: 'DRAFT',
      party: { name: 'Typo buyer', gstin: '27AAPFU0939F1Z5', stateCode: '27' },
      lines: [{ ...intraInvoice.lines[0], qty: -1, amount: -10000 }],
    };
    const out = buildGstr1({ ...COMPANY, period: PERIOD, invoices: [draft], salesReturns: [] });
    const text = out.warnings.join(' ');
    expect(text).toMatch(/not final issued/i);
    expect(text).toMatch(/minus\/zero lines/i);
    expect(text).toMatch(/check-digit/i);
    // advisory warnings never alter the portal payload
    expect(out.b2b[0].inv[0].inum).toBe('INV-001');
  });

  it('carries the same review warnings into the 3B worksheet', () => {
    // Buyer in Maharashtra (home state) but IGST charged — should be CGST+SGST.
    const wrongHead = {
      ...intraInvoice,
      party: { name: 'Home state buyer', gstin: '27AAPFU0939F1ZV', stateCode: '27' },
      igst: 9000, cgst: 0, sgst: 0,
    };
    const out = buildGstr3b({ ...COMPANY, period: PERIOD, invoices: [wrongHead], salesReturns: [] });
    const text = out.warnings.join(' ');
    expect(text).toMatch(/ITC/);
    expect(text).toMatch(/place of supply/i);
  });
});
