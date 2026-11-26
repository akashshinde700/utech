'use strict';

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import { getDb, makeUser, signInAs, loadApp } from '../helpers/app';

let app;
let token;
const auth = (r) => r.set('Authorization', `Bearer ${token}`);

beforeAll(async () => { app = await loadApp(); });
beforeEach(() => {
  getDb().reset();
  token = signInAs(makeUser({ id: 1, role: 'SUPERADMIN' }));
});

describe('production plan — demand exploded through BOM', () => {
  beforeEach(() => {
    getDb().when('jobcard.findMany', [
      { id: 1, number: 'JC-1', itemId: 10, qtyOrdered: 5, qtyProduced: 1, status: 'IN_PROGRESS' },
    ]);
    getDb().when('backOrder.findMany', [
      { id: 2, number: 'BO-1', partyId: 1, lines: [{ itemId: 10, qtyOrdered: 3, qtyFulfilled: 1 }] },
    ]);
    getDb().when('item.findMany', [
      { id: 10, code: 'FIN-1', name: 'Finished part', currentStock: 0, minStock: 0 },
      { id: 20, code: 'RB-1', name: 'Round bar', currentStock: 100, minStock: 10 },
    ]);
    getDb().when('bom.findMany', [{
      id: 5, code: 'BOM-1', finishedItemId: 10,
      items: [{ itemId: 20, qty: 2, item: { id: 20, code: 'RB-1', name: 'Round bar', currentStock: 100 } }],
    }]);
  });

  it('combines jobcard and back-order demand and multiplies it by BOM quantity', async () => {
    const res = await auth(request(app).get('/api/production/plan'));
    expect(res.status).toBe(200);
    expect(res.body.demand[0]).toMatchObject({ itemId: 10, pendingQty: 6, bomCode: 'BOM-1' });
    expect(res.body.materials[0]).toMatchObject({ itemId: 20, requiredQty: 12, onHandQty: 100, shortQty: 0 });
    expect(res.body.totals).toMatchObject({ finishedItems: 1, pendingQty: 6 });
  });

  it('warns about demand that has no BOM instead of silently omitting it', async () => {
    getDb().when('bom.findMany', []);
    const res = await auth(request(app).get('/api/production/plan'));
    expect(res.body.materials).toEqual([]);
    expect(res.body.warnings.join(' ')).toMatch(/No BOM/);
  });
});

describe('purchase suggestions — reorder level to draft PO', () => {
  beforeEach(() => {
    getDb().when('item.findMany', [
      { id: 1, code: 'RB-1', name: 'Round bar', isActive: true, currentStock: 3, minStock: 10, purchaseRate: 100, gstRate: 18, uom: { code: 'KGS' } },
      { id: 2, code: 'OK-1', name: 'In stock', isActive: true, currentStock: 20, minStock: 5, purchaseRate: 50, gstRate: 18, uom: { code: 'NOS' } },
    ]);
    getDb().when('grnLine.findMany', [{
      itemId: 1, rate: 120, qtyAccepted: 2,
      grn: { date: new Date(2026, 9, 1), partyId: 3, party: { id: 3, name: 'Vendor A', type: 'VENDOR' } },
    }]);
    getDb().when('party.findUnique', { id: 3, name: 'Vendor A', type: 'VENDOR', isActive: true });
  });

  it('uses the last accepted GRN rate and supplier for an item below reorder level', async () => {
    const res = await auth(request(app).get('/api/purchase-orders/suggestions'));
    expect(res.status).toBe(200);
    expect(res.body.suggestions).toHaveLength(1);
    expect(res.body.suggestions[0]).toMatchObject({
      itemId: 1, currentStock: 3, minStock: 10, shortQty: 7,
      suggestedQty: 17, rate: 120, rateSource: 'last GRN', vendorId: 3,
    });
  });

  it('uses lead-time demand and safety stock when six months of usage exist', async () => {
    getDb().when('stockLedger.findMany', Array.from({ length: 6 }, (_, i) => ({
      itemId: 1,
      date: new Date(Date.now() - i * 30 * 86400000),
      qtyOut: 150,
    })));
    getDb().when('grnLine.findMany', [{
      itemId: 1, rate: 120, qtyAccepted: 2,
      grn: {
        date: new Date(2026, 9, 15), po: { date: new Date(2026, 9, 1) },
        partyId: 3, party: { id: 3, name: 'Vendor A', type: 'VENDOR' },
      },
    }]);

    const res = await auth(request(app).get('/api/purchase-orders/suggestions'));
    expect(res.status).toBe(200);
    const row = res.body.suggestions[0];
    expect(row.method).toBe('lead-time ROP');
    expect(row.leadTimeDays).toBe(14);
    expect(row.avgDailyUsage).toBeCloseTo(5, 3);
    expect(row.reorderPoint).toBeGreaterThan(20);
    expect(row.suggestedQty).toBeCloseTo(row.reorderPoint - 3, 2);
  });

  it('creates one pending-approval PO with server-computed totals', async () => {
    const res = await auth(request(app).post('/api/purchase-orders/suggestions/purchase-order').send({
      partyId: 3,
      date: '2026-11-26',
      items: [{ itemId: 1, qty: 17, rate: 120, gstRate: 18 }],
    }));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const data = getDb().calls('purchaseOrder.create')[0][0].data;
    expect(data.status).toBe('PENDING_APPROVAL');
    expect(data.subtotal).toBe(2040);
    expect(data.total).toBeCloseTo(2407.2, 2);
    expect(data.lines.create[0]).toMatchObject({ itemId: 1, qty: 17, rate: 120, amount: 2040 });
  });

  it('refuses a customer, an unknown item and a zero rate', async () => {
    const post = (body) => auth(request(app).post('/api/purchase-orders/suggestions/purchase-order').send(body));

    getDb().when('party.findUnique', { id: 3, type: 'CUSTOMER', isActive: true });
    const customer = await post({ partyId: 3, items: [{ itemId: 1, qty: 1, rate: 10 }] });
    expect(customer.status).toBe(400);

    getDb().when('party.findUnique', { id: 3, type: 'VENDOR', isActive: true });
    getDb().when('item.findMany', []);
    const unknown = await post({ partyId: 3, items: [{ itemId: 999, qty: 1, rate: 10 }] });
    expect(unknown.status).toBe(400);

    getDb().when('item.findMany', [{ id: 1, name: 'Round bar', purchaseRate: 100, gstRate: 18 }]);
    const zeroRate = await post({ partyId: 3, items: [{ itemId: 1, qty: 1, rate: 0 }] });
    expect(zeroRate.status).toBe(400);
  });
});

describe('receivables ageing', () => {
  it('buckets open balances by days past the due date', async () => {
    const party = { id: 1, code: 'C-1', name: 'Acme' };
    const invoice = (id, dueDate, total, amountPaid) => ({
      id, number: `INV-${id}`, dueDate, total, amountPaid, partyId: 1, party,
    });
    getDb().when('invoice.findMany', [
      invoice(1, new Date(2026, 10, 26), 100, 0),   // current
      invoice(2, new Date(2026, 9, 27), 200, 0),    // 30 days
      invoice(3, new Date(2026, 8, 26), 300, 0),    // 61 days
      invoice(4, new Date(2026, 5, 1), 400, 0),     // >90 days
      invoice(5, new Date(2026, 9, 1), 900, 900),   // fully paid — excluded
    ]);

    const res = await auth(request(app).get('/api/reports/receivables-aging.json?asOf=2026-11-26'));
    expect(res.status).toBe(200);
    expect(res.body.totals).toMatchObject({ current: 100, '1-30': 200, '61-90': 300, '90+': 400, total: 1000 });
    expect(res.body.openInvoices).toBe(4);
    expect(res.body.parties[0]).toMatchObject({ code: 'C-1', name: 'Acme' });
    expect(res.body.parties[0].invoices).toHaveLength(4);
  });

  it('rejects a malformed asOf date', async () => {
    const res = await auth(request(app).get('/api/reports/receivables-aging.json?asOf=26-11-2026'));
    expect(res.status).toBe(400);
  });
});
