'use strict';

// Covers three gaps that a skills-directory review flagged as still open:
//   1. email delivery — the ERP recorded in-app notifications but never sent
//      email; the mailer (nodemailer when SMTP is configured, an inspectable
//      outbox file otherwise) closes that, and admins see it on /api/emails.
//   2. reverse charge — the e-invoice builder hard-coded RegRev:'N'; invoices
//      can now carry the RCM flag end to end.
//   3. e-way bill — the challan stored a manual number; eligibility and the
//      Part-A payload are now derived (Fortax GST/e-way skill rules).

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDb, makeUser, signInAs, loadApp } from '../helpers/app';

const OUTBOX = path.join(os.tmpdir(), `utech-outbox-test-${process.pid}.jsonl`);
process.env.EMAIL_OUTBOX_FILE = OUTBOX;
process.env.COMPANY_GSTIN = '27AAPFU0939F1ZV';
process.env.COMPANY_STATE_CODE = '27';
process.env.COMPANY_NAME = 'U-Tech Automation Industries';

let app;
let token;
const auth = (r) => r.set('Authorization', `Bearer ${token}`);
const outboxLines = () => (fs.existsSync(OUTBOX) ? fs.readFileSync(OUTBOX, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

const customer = {
  id: 3, code: 'C-3', name: 'Pune Precision', type: 'CUSTOMER', isActive: true,
  gstin: '27AAPFU0939F1ZV', stateCode: '27', pincode: '411001', email: 'buyer@customer.invalid',
};

const challan = {
  id: 9, number: 'DC-26-00001', date: new Date('2026-03-10'), status: 'DRAFT',
  vehicleNo: null, ewayBillNo: null, party: customer,
  lines: [{ qty: 3, rate: 20000, hsnCode: null, item: { hsnCode: '7304' } }],
  invoice: { number: 'INV-26-00009', subtotal: 60000, total: 70800 },
};

const rcmInvoice = {
  id: 7,
  number: 'INV-26-00007',
  date: new Date(2026, 2, 5),
  status: 'ISSUED',
  reverseCharge: true,
  subtotal: 1000, discount: 0, cgst: 90, sgst: 90, igst: 0, roundOff: 0, total: 1180,
  party: { id: 1, code: 'C-1', name: 'Acme', gstin: '27AAPFU0939F1ZV', stateCode: '27' },
  lines: [{
    itemId: 1, description: 'Round bar', hsnCode: '7304', qty: 2, rate: 500,
    gstRate: 18, amount: 1000, item: { code: 'RB-1', hsnCode: '7304', uom: { code: 'KGS' } },
  }],
};

beforeAll(async () => {
  app = await loadApp();
});

beforeEach(() => {
  if (fs.existsSync(OUTBOX)) fs.unlinkSync(OUTBOX);
  getDb().reset();
  token = signInAs(makeUser({ id: 1, role: 'SUPERADMIN' }));
});

afterEach(() => vi.restoreAllMocks());

describe('e-way bill derivation for dispatch challans', () => {
  it('marks a high-value challan as requiring an e-way bill and prepares Part A', async () => {
    getDb().when('dispatchChallan.findUnique', challan);
    const res = await auth(request(app).get('/api/dispatch/9/eway-bill'));
    expect(res.status).toBe(200);
    expect(res.body.required).toBe(true);
    expect(res.body.intraState).toBe(true);
    expect(res.body.partA).toMatchObject({
      docType: 'INV',
      docNo: 'DC-26-00001',
      fromGstin: '27AAPFU0939F1ZV',
      toGstin: '27AAPFU0939F1ZV',
      toPincode: '411001',
      taxableValue: 60000,
      totalValue: 70800,
      reason: 'SUPPLY',
    });
    expect(res.body.partA.hsnCodes).toEqual(['7304']);
    expect(res.body.warnings.join(' ')).toMatch(/Vehicle number is missing/);
  });

  it('does not require an e-way bill below the notified threshold, and flags a malformed number', async () => {
    getDb().when('dispatchChallan.findUnique', {
      ...challan,
      id: 10,
      invoice: null,
      ewayBillNo: '12345',
      lines: [{ qty: 1, rate: 1000, hsnCode: '7304', item: { hsnCode: '7304' } }],
    });
    const res = await auth(request(app).get('/api/dispatch/10/eway-bill'));
    expect(res.status).toBe(200);
    expect(res.body.required).toBe(false);
    expect(res.body.partA.docType).toBe('CHL');
    expect(res.body.partA.totalValue).toBe(1000);
    expect(res.body.ewayBillNoValid).toBe(false);
    expect(res.body.warnings.join(' ')).toMatch(/not mandatory/);
  });
});

describe('reverse charge invoices', () => {
  it('reports RegRev Y and a review warning in the e-invoice JSON', async () => {
    getDb().when('invoice.findUnique', rcmInvoice);
    const res = await auth(request(app).get('/api/invoices/7/e-invoice.json'));
    expect(res.status).toBe(200);
    expect(res.body.TranDtls.RegRev).toBe('Y');
    expect(res.body.TranDtls.SupTyp).toBe('B2B');
  });

  it('warns on the GSTR-1 export when reverse-charge invoices are in the period', async () => {
    getDb().when('invoice.findMany', [rcmInvoice]);
    getDb().when('salesReturn.findMany', []);
    const res = await auth(request(app).get('/api/reports/gstr-1.json?period=032026'));
    expect(res.status).toBe(200);
    expect(decodeURIComponent(res.headers['x-gst-warnings'] || '')).toMatch(/reverse charge/i);
  });
});

describe('email delivery (outbox mode)', () => {
  it('emails the customer when an invoice is issued and records it in the outbox', async () => {
    getDb().when('party.findUnique', customer);
    getDb().when('numberSequence.findUnique', null);
    getDb().when('invoice.findFirst', null);
    getDb().when('numberSequence.create', { key: 'invoice:INV-26', current: 1 });
    getDb().when('invoice.create', { id: 50, number: 'INV-26-00001', total: 70800, status: 'ISSUED' });

    const res = await auth(request(app).post('/api/invoices')).send({
      date: '2026-03-10',
      partyId: customer.id,
      reverseCharge: true,
      isIntraState: true,
      lines: [{ description: 'Machined bracket', qty: 3, rate: 20000, gstRate: 18 }],
    });
    expect(res.status).toBe(201);

    // the reverse-charge flag must reach the database layer, not vanish in the controller
    const createArgs = getDb().calls('invoice.create')[0];
    expect(createArgs[0].data.reverseCharge).toBe(true);

    const lines = outboxLines();
    const invoiceMail = lines.find((m) => m.meta && m.meta.type === 'INVOICE_ISSUED');
    expect(invoiceMail).toBeTruthy();
    expect(invoiceMail.to).toBe('buyer@customer.invalid');
    expect(invoiceMail.subject).toMatch(/INV-26-00001/);
  });

  it('mirrors role notifications as individual emails without exposing addresses', async () => {
    const { notifyUsers } = require('../../src/utils/notify');
    getDb().when('user.findMany', [
      { id: 1, email: 'a@x.invalid' },
      { id: 2, email: null },
      { id: 3, email: 'b@x.invalid' },
    ]);
    getDb().when('notification.createMany', { count: 3 });

    await notifyUsers(['Admin', 'Plant Head'], {
      type: 'VWO_CREATED', title: 'New vendor work order', body: 'VWO-26-00002 needs review',
      refType: 'VendorWorkOrder', refId: 5,
    });

    const lines = outboxLines();
    expect(lines).toHaveLength(2);
    expect(lines.map((l) => l.to).sort()).toEqual(['a@x.invalid', 'b@x.invalid']);
    expect(lines[0].subject).toBe('New vendor work order');
    expect(lines[0].meta.refId).toBe(5);
    // individual messages: nobody's address is in anyone else's email
    expect(JSON.stringify(lines[0])).not.toContain('b@x.invalid');
  });

  it('exposes the delivery record to admins on /api/emails', async () => {
    const mailer = require('../../src/services/mailer');
    await mailer.sendEmail({ to: 'x@y.invalid', subject: 'GRN received', text: 'GRN-26-00002', meta: { type: 'GRN' } });

    const res = await auth(request(app).get('/api/emails'));
    expect(res.status).toBe(200);
    expect(res.body.status.mode).toBe('outbox');
    expect(res.body.emails[0]).toMatchObject({ to: 'x@y.invalid', subject: 'GRN received' });
  });

  it('never throws when the recipient is missing', async () => {
    const mailer = require('../../src/services/mailer');
    const result = await mailer.sendEmail({ to: '', subject: 'nope' });
    expect(result).toMatchObject({ ok: false, skipped: 'no-recipient' });
    expect(outboxLines()).toHaveLength(0);
  });
});

describe('input tax credit summary', () => {
  it('nets sales GST against GST paid on approved purchases', async () => {
    getDb().when('invoice.findMany', [
      { number: 'INV-1', cgst: 90, sgst: 90, igst: 0, reverseCharge: false },
      { number: 'INV-2', cgst: 100, sgst: 0, igst: 100, reverseCharge: true },
    ]);
    getDb().when('purchaseOrder.findMany', [
      { number: 'PO-1', gstTotal: 50, status: 'RECEIVED' },
    ]);
    const res = await auth(request(app).get('/api/reports/itc-summary?period=032026'));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      period: '032026',
      outputTax: 180,
      outputTaxReverseCharge: 200,
      inputTaxCredit: 50,
      netCashPayable: 130,
      invoiceCount: 2,
      purchaseOrderCount: 1,
    });
  });
});
