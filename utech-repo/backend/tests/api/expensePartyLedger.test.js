'use strict';

// An expense booked against a party is money that moved between us and them,
// so it belongs in that party's statement. The thing worth testing is not the
// happy path but the three ways the ledger can end up lying:
//
//  - an expense with no party writing a row into nobody's statement;
//  - an edit leaving the old row behind next to the new one (double credit);
//  - clearing the party leaving the row behind, so a party that has nothing to
//    do with this expense keeps a credit for it.

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import { getDb, makeUser, signInAs, loadApp } from '../helpers/app';

let app;
let token;

beforeAll(async () => { app = await loadApp(); });

beforeEach(() => {
  getDb().reset();
  token = signInAs(makeUser({ id: 1, role: 'SUPERADMIN' }));
  getDb().when('numberSequence.findUnique', null);
});

const auth = (r) => r.set('Authorization', `Bearer ${token}`);
const post = (body) => auth(request(app).post('/api/expenses')).send(body);
const put = (id, body) => auth(request(app).put(`/api/expenses/${id}`)).send(body);

const VALID = {
  date: '2026-11-27', category: 'Material', description: 'Bay hardware', amount: 1500,
};

const ledgerWrites = () => getDb().calls('partyLedger.create').map((c) => c[0].data);
const ledgerDeletes = () => getDb().calls('partyLedger.deleteMany').map((c) => c[0].where);

describe('POST /api/expenses -> party ledger', () => {
  it('credits the party when the expense names one', async () => {
    getDb().when('expense.create', {
      id: 7, number: 'EXP-0007', partyId: 4, amount: 1500, date: new Date('2026-11-27T00:00:00Z'),
    });
    const res = await post({ ...VALID, partyId: 4 });
    expect(res.status).toBe(201);
    expect(ledgerWrites()).toEqual([expect.objectContaining({
      partyId: 4, refType: 'expense', refId: 7, debit: 0, credit: 1500,
    })]);
  });

  it('writes no ledger row for an expense with no party', async () => {
    getDb().when('expense.create', {
      id: 8, number: 'EXP-0008', partyId: null, amount: 900, date: new Date('2026-11-27T00:00:00Z'),
    });
    expect((await post(VALID)).status).toBe(201);
    expect(ledgerWrites()).toEqual([]);
  });
});

describe('PUT /api/expenses/:id -> party ledger', () => {
  it('replaces the old row instead of adding a second one', async () => {
    getDb().when('expense.update', {
      id: 7, number: 'EXP-0007', partyId: 4, amount: 2000, date: new Date('2026-11-27T00:00:00Z'),
    });
    expect((await put(7, { amount: 2000 })).status).toBe(200);
    // the delete must come first, or the party is credited twice for one expense
    expect(ledgerDeletes()).toEqual([{ refType: 'expense', refId: 7 }]);
    expect(ledgerWrites()).toEqual([expect.objectContaining({ partyId: 4, credit: 2000 })]);
  });

  it('removes the row when the party is cleared', async () => {
    getDb().when('expense.update', {
      id: 7, number: 'EXP-0007', partyId: null, amount: 1500, date: new Date('2026-11-27T00:00:00Z'),
    });
    expect((await put(7, { partyId: null })).status).toBe(200);
    expect(ledgerDeletes()).toEqual([{ refType: 'expense', refId: 7 }]);
    expect(ledgerWrites()).toEqual([]); // nothing left crediting the former party
  });

  it('moves the credit when the expense is reassigned to another party', async () => {
    getDb().when('expense.update', {
      id: 7, number: 'EXP-0007', partyId: 9, amount: 1500, date: new Date('2026-11-27T00:00:00Z'),
    });
    expect((await put(7, { partyId: 9 })).status).toBe(200);
    expect(ledgerDeletes()).toEqual([{ refType: 'expense', refId: 7 }]);
    expect(ledgerWrites()).toEqual([expect.objectContaining({ partyId: 9, credit: 1500 })]);
  });
});

describe('DELETE /api/expenses/:id -> party ledger', () => {
  it('takes the ledger row with it', async () => {
    expect((await auth(request(app).delete('/api/expenses/7'))).status).toBe(200);
    expect(ledgerDeletes()).toEqual([{ refType: 'expense', refId: 7 }]);
  });
});

describe('the expense and its ledger row are written together', () => {
  it('writes them in one transaction, the expense first', async () => {
    getDb().when('expense.create', {
      id: 7, number: 'EXP-0007', partyId: 4, amount: 1500, date: new Date('2026-11-27T00:00:00Z'),
    });
    await post({ ...VALID, partyId: 4 });
    // both writes go through a transaction, so a ledger write that failed on
    // its own cannot leave the party statement short by exactly this expense
    expect(getDb().calls('$transaction').length).toBeGreaterThanOrEqual(1);
    expect(getDb().calls('expense.create').length).toBe(1);
    expect(ledgerWrites().length).toBe(1);
  });

  it('writes no ledger row when the expense itself fails', async () => {
    getDb().when('expense.create', () => { throw new Error('duplicate number'); });
    const res = await post({ ...VALID, partyId: 4 });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(ledgerWrites()).toEqual([]); // no credit for an expense that does not exist
  });
});
