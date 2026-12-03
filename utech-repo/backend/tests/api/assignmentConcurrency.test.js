'use strict';

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import { getDb, makeUser, signInAs, loadApp } from '../helpers/app';

let app;
const operator = makeUser({ id: 7, role: 'OPERATOR', permissions: ['assignment.update'], hierarchyLevel: 6 });
const assigner = makeUser({ id: 9, role: 'SUPERADMIN', hierarchyLevel: 0 });
const assignment = {
  id: 1,
  status: 'ASSIGNED',
  assignedToId: operator.id,
  assignedById: assigner.id,
  attachmentId: 12,
  attachment: { filename: 'drawing.pdf' },
  assignedBy: { name: 'Manager' },
};

beforeAll(async () => {
  app = await loadApp();
});

function setupTransitionRace() {
  const state = { status: 'ASSIGNED' };
  let initialReads = 0;
  let releaseInitialReads;
  const bothInitialReadsReady = new Promise((resolve) => { releaseInitialReads = resolve; });
  getDb().when('assignment.findUnique', async ([args]) => {
    // Hold both requests until they have observed the same stale ASSIGNED
    // snapshot; otherwise the fake's fast first update can make the second
    // request pre-read IN_PROGRESS and exercise a 400 transition check instead
    // of the conditional-write conflict path this test is meant to cover.
    if (initialReads < 2) {
      initialReads += 1;
      if (initialReads === 2) releaseInitialReads();
      await bothInitialReadsReady;
      return { ...assignment, status: 'ASSIGNED' };
    }
    return { ...assignment, status: state.status };
  });
  getDb().when('assignment.updateMany', ([args]) => {
    const expected = args.where.status;
    const matches = Array.isArray(expected?.in)
      ? expected.in.includes(state.status)
      : expected === state.status;
    if (!matches) return { count: 0 };
    state.status = args.data.status;
    return { count: 1 };
  });
  return state;
}

beforeEach(() => {
  getDb().reset();
  getDb().when('user.findUnique', ([args]) => args.where.id === operator.id ? operator : assigner);
});

const withAuth = (token, req) => req.set('Authorization', `Bearer ${token}`);

describe('assignment conditional status transitions', () => {
  it('allows only one of two concurrent starts to claim ASSIGNED', async () => {
    const state = setupTransitionRace();
    const token = signInAs(operator);
    // signInAs sets a single canned user response; replace it with an id-aware
    // resolver so both the operator and manager identities remain valid.
    getDb().when('user.findUnique', ([args]) => args.where.id === operator.id ? operator : assigner);

    const responses = await Promise.all([
      withAuth(token, request(app).post('/api/assignments/1/start')).send({}),
      withAuth(token, request(app).post('/api/assignments/1/start')).send({}),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(state.status).toBe('IN_PROGRESS');
    expect(getDb().calls('assignment.updateMany')).toHaveLength(2);
    for (const [args] of getDb().calls('assignment.updateMany')) {
      expect(args.where).toMatchObject({ id: 1, assignedToId: operator.id, status: { in: ['ASSIGNED', 'REOPENED'] } });
    }
  });

  it('does not let start and cancel both commit from the same ASSIGNED snapshot', async () => {
    const state = setupTransitionRace();
    const operatorToken = signInAs(operator);
    const assignerToken = signInAs(assigner);
    getDb().when('user.findUnique', ([args]) => args.where.id === operator.id ? operator : assigner);

    const responses = await Promise.all([
      withAuth(operatorToken, request(app).post('/api/assignments/1/start')).send({}),
      withAuth(assignerToken, request(app).delete('/api/assignments/1')),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(['IN_PROGRESS', 'CANCELLED']).toContain(state.status);
  });
});
