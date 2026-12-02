'use strict';

// Vendor portal + scorecard: the external vendor login sees ONLY its own
// party's documents, can acknowledge purchase orders, and the automated
// scorecard is computed from real GRN/PO data (no manual scores).

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { getDb, makeUser, signInAs, loadApp } from '../helpers/app';

process.env.COMPANY_GSTIN = '27AAPFU0939F1ZV';
process.env.COMPANY_STATE_CODE = '27';

let app;
let token;
const auth = (r) => r.set('Authorization', `Bearer ${token}`);

const MY_PARTY = 7;
const OTHER_PARTY = 9;

const myPo = {
  id: 21, number: 'PO-26-00021', partyId: MY_PARTY, status: 'APPROVED',
  date: new Date('2026-03-01'), expectedDate: new Date('2026-03-10'),
  total: 50000, acknowledgedAt: null,
  grns: [],
  lines: [{ description: 'Round bar', qty: 100, rate: 500 }],
};

beforeAll(async () => {
  app = await loadApp();
});

beforeEach(() => {
  getDb().reset();
  token = signInAs(makeUser({
    id: 30,
    role: 'VENDOR',
    permissions: ['vendorPortal.read', 'vendorPortal.update'],
    email: 'vendor@utech.local',
    partyId: MY_PARTY,
  }));
});

afterEach(() => vi.restoreAllMocks());

describe('vendor portal scoping', () => {
  it('rejects logins with no party binding', async () => {
    token = signInAs(makeUser({ id: 31, role: 'VENDOR', permissions: ['vendorPortal.read'] }));
    const res = await auth(request(app).get('/api/vendor-portal/summary'));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/not bound to a vendor party/);
  });

  it('lists only the vendor party purchase orders', async () => {
    getDb().when('purchaseOrder.findMany', [myPo]);
    const res = await auth(request(app).get('/api/vendor-portal/purchase-orders'));
    expect(res.status).toBe(200);
    expect(res.body.items[0].number).toBe('PO-26-00021');
    const args = getDb().calls('purchaseOrder.findMany')[0];
    expect(args[0].where.partyId).toBe(MY_PARTY);
    expect(args[0].where.status.in).toContain('APPROVED');
  });

  it('summary counts and grade come from scoped queries', async () => {
    getDb().when('purchaseOrder.count', 3);
    getDb().when('gRN.count', 2);
    getDb().when('vendorWorkOrder.count', 1);
    getDb().when('purchaseOrder.findMany', []);
    getDb().when('purchaseReturn.findMany', []);
    const res = await auth(request(app).get('/api/vendor-portal/summary'));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      openPurchaseOrders: 3,
      goodsReceipts: 2,
      openWorkOrders: 1,
      riskBand: 'INSUFFICIENT_DATA',
    });
  });
});

describe('purchase order acknowledgment', () => {
  it('records the acknowledgment once, audits and notifies buyers', async () => {
    getDb().when('purchaseOrder.findUnique', { ...myPo, party: { id: MY_PARTY, name: 'XYZ Traders' } });
    getDb().when('purchaseOrder.update', { id: myPo.id, number: myPo.number, acknowledgedAt: new Date() });
    getDb().when('user.findMany', [{ id: 1, email: 'buyer@utech.local' }]);

    const res = await auth(request(app).post(`/api/vendor-portal/purchase-orders/${myPo.id}/acknowledge`));
    expect(res.status).toBe(200);
    expect(res.body.acknowledgedAt).toBeTruthy();

    const updateArgs = getDb().calls('purchaseOrder.update')[0];
    expect(updateArgs[0].where.id).toBe(myPo.id);
    expect(updateArgs[0].data.acknowledgedAt).toBeTruthy();
    expect(getDb().calls('auditLog.create')).toHaveLength(1);
    expect(getDb().calls('notification.createMany')).toHaveLength(1);
  });

  it('never touches another vendor order', async () => {
    getDb().when('purchaseOrder.findUnique', { ...myPo, id: 22, partyId: OTHER_PARTY, party: { id: OTHER_PARTY, name: 'Other' } });
    const res = await auth(request(app).post('/api/vendor-portal/purchase-orders/22/acknowledge'));
    expect(res.status).toBe(404);
    expect(getDb().calls('purchaseOrder.update')).toHaveLength(0);
  });

  it('refuses a second acknowledgment', async () => {
    getDb().when('purchaseOrder.findUnique', {
      ...myPo, acknowledgedAt: new Date(), party: { id: MY_PARTY, name: 'XYZ Traders' },
    });
    const res = await auth(request(app).post(`/api/vendor-portal/purchase-orders/${myPo.id}/acknowledge`));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/already acknowledged/);
  });
});

describe('vendor scorecard', () => {
  function po(number, total, expectedDate, acknowledgedAt, grns) {
    return { id: number, number, number, partyId: MY_PARTY, status: 'RECEIVED', total, expectedDate, acknowledgedAt, grns };
  }

  it('grades quality 50 / delivery 35 / returns 15 from receipts', async () => {
    const rows = [
      // on-time + accepted
      po('PO-1', 10000, '2026-03-10', new Date('2026-03-02'), [{ id: 1, status: 'ACCEPTED', date: new Date('2026-03-09') }]),
      // late (expected 10th, received 20th) but accepted
      po('PO-2', 20000, '2026-03-10', null, [{ id: 2, status: 'ACCEPTED', date: new Date('2026-03-20') }]),
      // rejected receipt, also late (expected 10th, refused on the 14th)
      po('PO-3', 5000, '2026-03-10', null, [{ id: 3, status: 'REJECTED', date: new Date('2026-03-14') }]),
    ];
    getDb().when('party.findUnique', { id: MY_PARTY, name: 'XYZ Traders', code: 'P-0003' });
    getDb().when('purchaseOrder.findMany', rows);
    getDb().when('purchaseReturn.findMany', [{ id: 1, total: 5000 }]);
    const res = await auth(request(app).get('/api/vendor-portal/scorecard'));
    expect(res.status).toBe(200);
    expect(res.body.metrics.receipts).toBe(3);
    expect(res.body.metrics.acceptanceRate).toBeCloseTo(2 / 3);
    expect(res.body.metrics.onTimeRate).toBeCloseTo(1 / 3);
    expect(res.body.metrics.returnRate).toBeCloseTo(1 / 3);
    expect(res.body.grade).toBeGreaterThan(30);
    expect(res.body.grade).toBeLessThan(60);
    expect(res.body.riskBand).toBe('HIGH');
    expect(res.body.flags.join(' ')).toMatch(/reject|late|return/i);
    expect(res.body.spend).toBe(35000);
  });

  it('declares insufficient data instead of pretending', async () => {
    getDb().when('party.findUnique', { id: MY_PARTY, name: 'XYZ Traders', code: 'P-0003' });
    getDb().when('purchaseOrder.findMany', [po('PO-1', 10000, '2026-03-10', null, [{ id: 1, status: 'ACCEPTED', date: new Date('2026-03-09') }])]);
    getDb().when('purchaseReturn.findMany', []);
    const res = await auth(request(app).get('/api/vendor-portal/scorecard'));
    expect(res.status).toBe(200);
    expect(res.body.grade).toBeNull();
    expect(res.body.riskBand).toBe('INSUFFICIENT_DATA');
    expect(res.body.note).toMatch(/INSUFFICIENT|grade needs/i);
  });

  it('a strong vendor lands in the LOW risk band', async () => {
    const rows = [1, 2, 3, 4].map((i) =>
      po(`PO-${i}`, 10000, '2026-03-20', new Date('2026-03-02'), [{ id: i, status: 'ACCEPTED', date: new Date('2026-03-15') }]));
    getDb().when('party.findUnique', { id: MY_PARTY, name: 'XYZ Traders', code: 'P-0003' });
    getDb().when('purchaseOrder.findMany', rows);
    getDb().when('purchaseReturn.findMany', []);
    const res = await auth(request(app).get('/api/vendor-portal/scorecard'));
    expect(res.body.grade).toBeGreaterThanOrEqual(90);
    expect(res.body.riskBand).toBe('LOW');
    expect(res.body.flags).toHaveLength(0);
  });
});

describe('EWB bulk JSON download', () => {
  it('wraps the derived Part A in the portal billLists shape', async () => {
    token = signInAs(makeUser({ id: 1, role: 'SUPERADMIN' }));
    getDb().when('dispatchChallan.findUnique', {
      id: 9, number: 'DC-26-00001', date: new Date('2026-03-10'), vehicleNo: 'MH12AB1234', ewayBillNo: null,
      party: { id: 3, name: 'XYZ Traders', gstin: '27AAEPM1234F1ZL', pincode: '440001', addressLine1: 'MIDC', city: 'Nagpur' },
      lines: [{ qty: 3, rate: 20000, hsnCode: null, uomCode: 'PCS', item: { name: 'Bracket', hsnCode: '7304', uom: { code: 'PCS' } } }],
      invoice: { number: 'INV-26-00009', subtotal: 60000, total: 70800 },
    });
    const res = await auth(request(app).get('/api/dispatch/9/eway-bill.json'));
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toContain('eway-bill-DC-26-00001.json');
    const bill = res.body.billLists[0];
    expect(bill.docNo).toBe('DC-26-00001');
    expect(bill.toGstin).toBe('27AAEPM1234F1ZL');
    expect(bill.toPincode).toBe(440001);
    expect(bill.itemList[0]).toMatchObject({ hsnCode: '7304', unit: 'PCS', qty: 3 });
    expect(res.body.version).toBe('1.0.0421');
  });
});

describe('staff-side party scorecard', () => {
  it('denies customer-only readers access to vendor purchase metrics', async () => {
    token = signInAs(makeUser({ role: 'Customer Clerk', permissions: ['customerParty.read'] }));
    getDb().when('party.findUnique', { id: MY_PARTY, type: 'BOTH' });
    const res = await auth(request(app).get(`/api/parties/${MY_PARTY}/scorecard`));
    expect(res.status).toBe(403);
    expect(getDb().calls('purchaseOrder.findMany')).toHaveLength(0);
  });

  it('refuses scorecards for customer-only parties', async () => {
    token = signInAs(makeUser({ role: 'Buyer', permissions: ['vendorParty.read'] }));
    getDb().when('party.findUnique', { id: MY_PARTY, type: 'CUSTOMER' });
    const res = await auth(request(app).get(`/api/parties/${MY_PARTY}/scorecard`));
    expect(res.status).toBe(404);
    expect(getDb().calls('purchaseOrder.findMany')).toHaveLength(0);
  });

  it('requires a party-read permission and returns the same card', async () => {
    token = signInAs(makeUser({ id: 1, role: 'SUPERADMIN' }));
    getDb().when('party.findUnique', { id: MY_PARTY, name: 'XYZ Traders', code: 'P-0003', type: 'VENDOR' });
    getDb().when('purchaseOrder.findMany', []);
    getDb().when('purchaseReturn.findMany', []);
    const res = await auth(request(app).get(`/api/parties/${MY_PARTY}/scorecard`));
    expect(res.status).toBe(200);
    expect(res.body.party.name).toBe('XYZ Traders');
    expect(res.body.riskBand).toBe('INSUFFICIENT_DATA');
  });
});
