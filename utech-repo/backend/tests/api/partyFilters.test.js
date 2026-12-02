import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { getDb, loadApp, makeUser, signInAs } from '../helpers/app';
let app;
let token;
beforeAll(async () => { app = await loadApp(); });
beforeEach(() => { getDb().reset(); token = signInAs(makeUser({ role: 'SUPERADMIN' })); });
describe('party list status filtering', () => {
  it.each([['true', true], ['false', false]])('filters the complete paginated query for %s', async (value, expected) => {
    getDb().when('party.findMany', []);
    getDb().when('party.count', 0);
    const res = await request(app).get(`/api/parties?isActive=${value}&page=2`).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(getDb().calls('party.findMany')[0][0].where.isActive).toBe(expected);
    expect(getDb().calls('party.count')[0][0].where.isActive).toBe(expected);
  });
});

describe('customer invoice export', () => {
  it('applies the customer filter to the workbook query', async () => {
    getDb().when('invoice.findMany', []);
    const res = await request(app).get('/api/reports/invoices.xlsx?partyId=7').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(getDb().calls('invoice.findMany')[0][0].where.partyId).toBe(7);
    expect(res.headers['x-export-truncated']).toBe('false');
  });
  it.each(['garbage', '0', '7x', '-1'])('rejects invalid ID %s without querying all invoices', async (id) => {
    const res = await request(app).get(`/api/reports/invoices.xlsx?partyId=${id}`).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(400);
    expect(getDb().calls('invoice.findMany')).toHaveLength(0);
  });
});
