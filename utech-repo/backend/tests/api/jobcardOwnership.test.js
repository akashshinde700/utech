'use strict';

// Regression for the full-flow audit finding: the jobcard controller kept a
// hand-rolled copy of the access rule (assertOwnership) that compared a
// Project Engineer only against assignedOperatorId — the engineer recorded in
// projectEngineerId was 403'd from their own project even after the shared
// utils/jobcardAccess.js rule was fixed. The controller now delegates to that
// single rule, and the PE list filter mirrors it (operator, recorded engineer,
// or the drawing-assignment/task chain).

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import { getDb, makeUser, signInAs, loadApp } from '../helpers/app';

let app;

const JC = {
  id: 5,
  number: 'JC-26-00005',
  status: 'IN_PROGRESS',
  workStatus: 'IN_PROGRESS',
  assignedOperatorId: null,
  projectEngineerId: 30,
  checklist: null,
  operations: [],
};

beforeAll(async () => {
  app = await loadApp();
});

beforeEach(() => {
  getDb().reset();
});

function peUser({ id = 30 } = {}) {
  return makeUser({ id, role: 'Project Engineer', permissions: ['jobcard.read'], hierarchyLevel: 3 });
}

describe('project access — the recorded Project Engineer', () => {
  it('reads their own project (projectEngineerId) — was 403 before the fix', async () => {
    getDb().when('jobcard.findUnique', { ...JC });
    const token = signInAs(peUser());
    const res = await request(app).get('/api/jobcards/5').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(5);
  });

  it('still cannot read a project recorded under another engineer', async () => {
    getDb().when('jobcard.findUnique', { ...JC, projectEngineerId: 99 });
    const res = await request(app).get('/api/jobcards/5')
      .set('Authorization', `Bearer ${signInAs(peUser())}`);
    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/not assigned to you/);
  });

  it('still cannot read a project they have no chain into', async () => {
    getDb().when('jobcard.findUnique', { ...JC, projectEngineerId: null });
    const res = await request(app).get('/api/jobcards/5')
      .set('Authorization', `Bearer ${signInAs(peUser())}`);
    expect(res.status).toBe(403);
  });

  it('is admitted through the drawing-assignment chain as before', async () => {
    getDb().when('jobcard.findUnique', { ...JC, projectEngineerId: null });
    getDb().when('assignment.count', 1);
    const res = await request(app).get('/api/jobcards/5')
      .set('Authorization', `Bearer ${signInAs(peUser())}`);
    expect(res.status).toBe(200);
  });

  it('sees projects recorded under their name in the list filter', async () => {
    getDb().when('jobcard.findMany', [{ ...JC }]);
    const res = await request(app).get('/api/jobcards?pageSize=10')
      .set('Authorization', `Bearer ${signInAs(peUser())}`);
    expect(res.status).toBe(200);
    expect(res.body.items.map((r) => r.id)).toContain(5);
    // the filter must cover all three admission routes, not just operator
    const where = getDb().calls('jobcard.findMany')[0][0].where;
    const and = where.AND || [];
    const peBranch = and.find((c) => c.OR);
    expect(peBranch.OR).toEqual(
      expect.arrayContaining([
        { assignedOperatorId: 30 },
        { projectEngineerId: 30 },
      ]),
    );
  });
});

describe('project access — operator and department-scoped behaviour unchanged', () => {
  it('lets an operator read the project they operate', async () => {
    getDb().when('jobcard.findUnique', { ...JC, assignedOperatorId: 40, projectEngineerId: null });
    const res = await request(app).get('/api/jobcards/5')
      .set('Authorization', `Bearer ${signInAs(makeUser({ id: 40, role: 'OPERATOR', permissions: ['jobcard.read'] }))}`);
    expect(res.status).toBe(200);
  });

  it('still rejects an operator with no chain into the project', async () => {
    getDb().when('jobcard.findUnique', { ...JC, assignedOperatorId: 41, projectEngineerId: null });
    getDb().when('assignment.count', 0);
    getDb().when('jobcardOperationAssignee.count', 0);
    const res = await request(app).get('/api/jobcards/5')
      .set('Authorization', `Bearer ${signInAs(makeUser({ id: 40, role: 'OPERATOR', permissions: ['jobcard.read'] }))}`);
    expect(res.status).toBe(403);
  });

  it('still admits a department head holding a drawing assignment', async () => {
    getDb().when('jobcard.findUnique', { ...JC, projectEngineerId: null });
    getDb().when('assignment.count', 1);
    const res = await request(app).get('/api/jobcards/5')
      .set('Authorization', `Bearer ${signInAs(makeUser({
        id: 50, role: 'Department Head', permissions: ['jobcard.read'],
        scopeToDepartment: true, hierarchyLevel: 4, departmentId: 1,
      }))}`);
    expect(res.status).toBe(200);
  });
});
