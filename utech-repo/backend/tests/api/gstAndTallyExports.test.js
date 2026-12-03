'use strict';

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { getDb, makeUser, signInAs, loadApp } from '../helpers/app';

let app;
let token;
const auth = (r) => r.set('Authorization', `Bearer ${token}`);

const invoice = {
  id: 7,
  number: 'INV-26-00007',
  date: new Date(2026, 2, 5),
  status: 'ISSUED',
  subtotal: 1000,
  discount: 0,
  cgst: 90,
  sgst: 90,
  igst: 0,
  roundOff: 0,
  total: 1180,
  notes: 'Machining',
  party: { id: 1, code: 'C-1', name: 'Acme', gstin: '27AAPFU0939F1ZV', stateCode: '27' },
  lines: [{
    itemId: 1, description: 'Round bar', hsnCode: '7304', qty: 2, rate: 500,
    gstRate: 18, amount: 1000, item: { code: 'RB-1', hsnCode: '7304', uom: { code: 'KGS' } },
  }],
};

beforeAll(async () => {
  process.env.COMPANY_GSTIN = '27AAPFU0939F1ZV';
  process.env.COMPANY_NAME = 'U-Tech Automation Industries';
  app = await loadApp();
});

beforeEach(() => {
  getDb().reset();
  token = signInAs(makeUser({ id: 1, role: 'SUPERADMIN' }));
  getDb().when('invoice.findMany', [invoice]);
  getDb().when('salesReturn.findMany', []);
  getDb().when('invoice.findUnique', invoice);
  getDb().when('party.findMany', [{ code: 'C-1', name: 'Acme', type: 'CUSTOMER', isActive: true }]);
  getDb().when('item.findMany', [{ code: 'RB-1', name: 'Round bar', isActive: true, hsnCode: '7304', gstRate: 18, saleRate: 100, uom: { code: 'KGS' } }]);
});

afterEach(() => vi.restoreAllMocks());

describe('GST filing exports', () => {
  it('downloads a GSTR-1 JSON with real invoice data and audit trail', async () => {
    const res = await auth(request(app).get('/api/reports/gstr-1.json?period=032026'));
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toContain('gstr1-032026.json');
    expect(res.body).toMatchObject({
      gstin: '27AAPFU0939F1ZV',
      fp: '032026',
      b2b: [{ ctin: '27AAPFU0939F1ZV', inv: [{ inum: 'INV-26-00007', val: 1180 }] }],
    });
    expect(getDb().calls('auditLog.create')).toHaveLength(1);
  });

  it('downloads a GSTR-3B worksheet and an e-invoice JSON', async () => {
    const g3b = await auth(request(app).get('/api/reports/gstr-3b.json?period=2026-03'));
    expect(g3b.status).toBe(200);
    expect(g3b.body.sup_details.osup_det).toMatchObject({ txval: 1000, camt: 90, samt: 90 });

    const einv = await auth(request(app).get('/api/invoices/7/e-invoice.json'));
    expect(einv.status).toBe(200);
    expect(einv.body).toMatchObject({
      Version: '1.1',
      DocDtls: { No: 'INV-26-00007', Dt: '05/03/2026' },
      ValDtls: { TotInvVal: 1180 },
    });
  });

  it('awaits the audit write on an XLSX export, so a completed download is always recorded', async () => {
    const res = await auth(request(app).get('/api/reports/invoices.xlsx'));
    expect(res.status).toBe(200);
    const calls = getDb().calls('auditLog.create');
    expect(calls).toHaveLength(1);
    expect(calls[0][0].data).toMatchObject({ action: 'export', entity: 'Invoice' });
    expect(JSON.parse(calls[0][0].data.payload)).toMatchObject({ count: 1 });
  });

  it('refuses a missing or malformed period instead of exporting every invoice', async () => {
    const missing = await auth(request(app).get('/api/reports/gstr-1.json'));
    expect(missing.status).toBe(400);
    const bad = await auth(request(app).get('/api/reports/gstr-1.json?period=132026'));
    expect(bad.status).toBe(400);
    expect(getDb().calls('invoice.findMany')).toHaveLength(0);
  });
});

describe('Tally export and sync', () => {
  it('serves a complete Import Data envelope instead of a bare message', async () => {
    const res = await auth(request(app).get('/api/tally/export/vouchers?type=invoices&from=2026-03-01&to=2026-03-31'));
    expect(res.status).toBe(200);
    expect(res.text).toContain('<TALLYREQUEST>Import Data</TALLYREQUEST>');
    expect(res.text).toContain('<REPORTNAME>Vouchers</REPORTNAME>');
    expect(res.text).toContain('<DATE>20260305</DATE>');
    expect(res.text).toContain('<VOUCHERNUMBER>INV-26-00007</VOUCHERNUMBER>');
  });

  it('requires a bounded date range before running a voucher query', async () => {
    const missing = await auth(request(app).get('/api/tally/export/vouchers?type=invoices'));
    expect(missing.status).toBe(400);
    expect(getDb().calls('invoice.findMany')).toHaveLength(0);

    const malformed = await auth(request(app).get('/api/tally/export/vouchers?type=invoices&from=not-a-date&to=2026-03-31'));
    expect(malformed.status).toBe(400);
    expect(getDb().calls('invoice.findMany')).toHaveLength(0);
  });

  it('caps invoice count and requested line count before building XML', async () => {
    getDb().when('invoice.findMany', Array.from({ length: 501 }, (_, index) => ({ ...invoice, id: index + 1 })));
    const tooMany = await auth(request(app).get('/api/tally/export/vouchers?type=invoices&from=2026-03-01&to=2026-03-31'));
    expect(tooMany.status).toBe(413);
    expect(getDb().calls('invoice.findMany')[0][0].take).toBe(501);
  });

  it('refuses to sync to a public endpoint (SSRF guard)', async () => {
    const post = vi.spyOn(require('axios'), 'post').mockResolvedValue({ data: 'ok' });
    const res = await auth(request(app).post('/api/tally/sync').send({
      endpoint: 'http://169.254.169.254/latest/meta-data', data: '<ENVELOPE/>',
    }));
    expect(res.status).toBe(400);
    expect(post).not.toHaveBeenCalled();
  });

  it.each(['http://10.attacker.example', 'http://192.168.attacker.example', 'http://172.16.attacker.example'])('rejects public DNS names masquerading as private IPs: %s', async (endpoint) => {
    const post = vi.spyOn(require('axios'), 'post');
    const res = await auth(request(app).post('/api/tally/sync').send({ endpoint, data: '<ENVELOPE/>' }));
    expect(res.status).toBe(400);
    expect(post).not.toHaveBeenCalled();
  });

  it('rejects mixed private and public DNS answers before making an outbound request', async () => {
    vi.spyOn(require('node:dns').promises, 'lookup').mockResolvedValue([
      { address: '192.168.1.30', family: 4 },
      { address: '198.51.100.25', family: 4 },
    ]);
    const post = vi.spyOn(require('axios'), 'post');
    const res = await auth(request(app).post('/api/tally/sync').send({
      endpoint: 'http://tally.local:9000', data: '<ENVELOPE/>',
    }));
    expect(res.status).toBe(400);
    expect(post).not.toHaveBeenCalled();
  });

  it('pins the Tally socket to the validated private DNS address', async () => {
    vi.spyOn(require('node:dns').promises, 'lookup').mockResolvedValue([
      { address: '192.168.1.30', family: 4 },
    ]);
    vi.spyOn(require('axios'), 'post').mockImplementation((_url, _data, config) => new Promise((resolve, reject) => {
      expect(config.proxy).toBe(false);
      expect(config.maxRedirects).toBe(0);
      config.httpAgent.options.lookup('tally.local', {}, (error, address, family) => {
        if (error) return reject(error);
        expect(address).toBe('192.168.1.30');
        expect(family).toBe(4);
        resolve({ data: '<ENVELOPE><RESPONSE>ok</RESPONSE></ENVELOPE>' });
      });
    }));
    const res = await auth(request(app).post('/api/tally/sync').send({
      endpoint: 'http://tally.local:9000', data: '<ENVELOPE/>',
    }));
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  it.each(['<RESPONSE><ERRORS>1</ERRORS></RESPONSE>', '<RESPONSE><ERRORS>001</ERRORS></RESPONSE>', '<RESPONSE><LINEERROR>Ledger not found</LINEERROR></RESPONSE>'])('does not report success for a Tally import error', async (data) => {
    vi.spyOn(require('axios'), 'post').mockResolvedValue({ data });
    const res = await auth(request(app).post('/api/tally/sync').send({ endpoint: 'http://localhost:9000', data: '<ENVELOPE/>' }));
    expect(res.status).toBe(502);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toMatch(/import errors/i);
  });

  it('disables redirects when pushing XML to the configured Tally server', async () => {
    const post = vi.spyOn(require('axios'), 'post').mockImplementation((_url, _data, config) => {
      // A 302 followed to a public host would defeat the endpoint allow-list.
      expect(config.maxRedirects).toBe(0);
      return Promise.resolve({ data: '<ENVELOPE><RESPONSE>ok</RESPONSE></ENVELOPE>' });
    });
    const res = await auth(request(app).post('/api/tally/sync').send({
      endpoint: 'http://localhost:9000', data: '<ENVELOPE/>',
    }));
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(post).toHaveBeenCalledTimes(1);
  });
});
