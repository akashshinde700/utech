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
  getDb().when('item.findMany', [
    { id: 1, code: 'RB-1', name: 'Round bar', type: 'RAW_MATERIAL', currentStock: 5, minStock: 10, purchaseRate: 100, uom: { code: 'KGS' } },
    { id: 2, code: 'SC-1', name: 'Scrap bolt', type: 'CONSUMABLE', currentStock: 2, minStock: 1, purchaseRate: 10, uom: { code: 'NOS' } },
  ]);
  const movements = [];
  for (let m = 0; m < 4; m += 1) {
    const date = new Date(new Date().getFullYear(), new Date().getMonth() - m, 10);
    movements.push({ itemId: 1, date, qtyOut: 100 });
    movements.push({ itemId: 2, date, qtyOut: 10 });
  }
  getDb().when('stockLedger.findMany', movements);
});

describe('ABC / XYZ / EOQ inventory analysis', () => {
  it('classifies by consumption value, computes EOQ/ROP and a count cadence', async () => {
    const res = await auth(request(app).get('/api/dashboard/inventory-abc.json'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const [first, second] = res.body.items;
    expect(first).toMatchObject({ itemId: 1, abc: 'A', cycleCount: 'weekly' });
    expect(first.annualQty).toBe(400);
    expect(first.annualValue).toBe(40000);
    expect(first.eoq).toBeGreaterThan(0);
    expect(first.reorderPoint).toBeGreaterThan(0);
    expect(second).toMatchObject({ abc: 'C', cycleCount: 'quarterly' });
    expect(res.body.totals).toMatchObject({ items: 2, aItems: 1, cItems: 1 });
    expect(res.body.warnings.join(' ')).toMatch(/EOQ assumes/);
  });

  it('does not invent a variability class from a single month of history', async () => {
    getDb().when('stockLedger.findMany', [{ itemId: 1, date: new Date(), qtyOut: 10 }]);
    const res = await auth(request(app).get('/api/dashboard/inventory-abc.json'));
    expect(res.body.items[0].xyz).toBe(null);
    expect(res.body.warnings.join(' ')).toMatch(/no XYZ class/);
  });

  it('requires item.read like the item master it reports on', async () => {
    token = signInAs(makeUser({ id: 2, role: 'USER', permissions: [] }));
    const res = await auth(request(app).get('/api/dashboard/inventory-abc.json'));
    expect(res.status).toBe(403);
  });
});
