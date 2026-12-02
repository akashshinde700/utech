'use strict';

// Task Progress lifecycle contract: the UI reads its rows from these
// endpoints, so the exact writes matter as much as the status codes.
//
// These tests drive the real Express router + controller with the programmable
// Prisma stub. They do not prove MySQL constraints or concurrent behaviour.

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import { getDb, makeUser, signInAs, loadApp } from '../helpers/app';

let app;
let token;

beforeAll(async () => {
  app = await loadApp();
});

beforeEach(() => {
  getDb().reset();
  // superadmin bypasses permission checks; departmentId lets the fake
  // user.findUnique used by assertDepartmentUser resolve to a valid operator
  token = signInAs(makeUser({ id: 1, role: 'SUPERADMIN', departmentId: 1 }));
});

const auth = (r) => r.set('Authorization', `Bearer ${token}`);

const TASK = {
  id: 42,
  jobcardId: 7,
  processId: 11,
  departmentId: 1,
  title: 'OD turning',
  status: 'COMPLETED',
  priority: 'MEDIUM',
  progressPercent: 100,
  requiresApproval: false,
  assignedToId: 9,
  assignedById: 1,
  createdById: 1,
  jobcard: { id: 7, number: 'JC-26-00007', project: null, party: null },
  process: { id: 11, code: 'P-011', name: 'OD Turning', stage: 'Machining' },
  assignees: [
    { id: 100, userId: 9, status: 'COMPLETED', user: { id: 9, name: 'Operator Nine', email: 'op9@utech.local' } },
    { id: 101, userId: 10, status: 'COMPLETED', user: { id: 10, name: 'Operator Ten', email: 'op10@utech.local' } },
  ],
  reworkTasks: [],
};

function taskForCreate(data) {
  return {
    id: 55,
    title: data.title || null,
    jobcardId: data.jobcardId,
    processId: data.processId,
    departmentId: data.departmentId,
    status: data.status,
    priority: data.priority,
    dueDate: data.dueDate || null,
    assignedToId: data.assignedToId,
    assignees: [], // the nested create is asserted from the call args
    jobcard: { id: data.jobcardId, number: 'JC-26-00007' },
    process: { id: data.processId, name: 'OD Turning', stage: 'Machining' },
    parentOperation: null,
    requiresApproval: !!data.requiresApproval,
    progressPercent: 0,
    notes: data.notes || null,
  };
}

describe('POST /api/tasks/:id/rework', () => {
  beforeEach(() => {
    getDb().when('jobcardOperation.findUnique', { ...TASK });
    getDb().when('jobcardOperation.create', (args) => taskForCreate(args[0].data));
  });

  it('creates the authoritative multi-operator assignee rows for a rework', async () => {
    const res = await auth(request(app).post('/api/tasks/42/rework')).send({
      reworkReason: 'OD size is out of tolerance',
      assigneeIds: [9, 10],
      dueDate: '2026-12-10',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);

    const data = getDb().calls('jobcardOperation.create')[0][0].data;
    expect(data.assignees.create).toEqual([
      { userId: 9, assignedById: 1 },
      { userId: 10, assignedById: 1 },
    ]);
    // legacy denormalized primary stays in sync with the first operator
    expect(data.assignedToId).toBe(9);
    expect(data.parentOperationId).toBe(42);
    expect(data.status).toBe('ASSIGNED');
  });

  it('keeps the legacy assignedToId form working and creates its completion row', async () => {
    const res = await auth(request(app).post('/api/tasks/42/rework')).send({
      reworkReason: 'Surface finish rejected',
      assignedToId: 10,
    });
    expect(res.status).toBe(201);
    const data = getDb().calls('jobcardOperation.create')[0][0].data;
    expect(data.assignees.create).toEqual([{ userId: 10, assignedById: 1 }]);
    expect(data.assignedToId).toBe(10);
  });

  it('notifies every operator on the rework, not just the first', async () => {
    await auth(request(app).post('/api/tasks/42/rework')).send({
      reworkReason: 'Both operators must redo this',
      assigneeIds: [9, 10],
    });
    const notified = getDb().calls('notification.createMany')[0][0].data;
    expect(notified.map((n) => n.userId).sort((a, b) => a - b)).toEqual([9, 10]);
  });

  it('refuses rework for an operator outside the task department', async () => {
    const admin = makeUser({ id: 1, role: 'SUPERADMIN', departmentId: 1 });
    token = signInAs(admin);
    getDb().when('jobcardOperation.findUnique', { ...TASK });
    // requireAuth resolves the caller (id 1); assertDepartmentUser resolves
    // the proposed operator (id 9) and must see their real department
    getDb().when('user.findUnique', (args) => (args[0].where.id === 1
      ? admin
      : makeUser({ id: 9, departmentId: 2, role: 'OPERATOR' })));
    const res = await auth(request(app).post('/api/tasks/42/rework')).send({
      reworkReason: 'Wrong department',
      assigneeIds: [9],
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/department/);
    expect(getDb().calls('jobcardOperation.create')).toHaveLength(0);
  });

  it('does not create rework from a task that is not complete', async () => {
    getDb().when('jobcardOperation.findUnique', { ...TASK, status: 'IN_PROGRESS' });
    const res = await auth(request(app).post('/api/tasks/42/rework')).send({
      reworkReason: 'Too early',
      assigneeIds: [9],
    });
    expect(res.status).toBe(400);
    expect(getDb().calls('jobcardOperation.create')).toHaveLength(0);
  });
});

describe('task update dependency integrity', () => {
  beforeEach(() => {
    getDb().when('jobcardOperation.findUnique', { ...TASK, status: 'IN_PROGRESS' });
    getDb().when('jobcardOperation.update', (args) => ({ ...TASK, ...args[0].data }));
  });

  it('rejects a task that depends on itself', async () => {
    const res = await auth(request(app).put('/api/tasks/42')).send({ dependsOnOperationId: 42 });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/itself/);
    expect(getDb().calls('jobcardOperation.update')).toHaveLength(0);
  });

  it('rejects a dependency from another project', async () => {
    getDb().when('jobcardOperation.findUnique', { ...TASK, status: 'IN_PROGRESS' });
    getDb().when('jobcardOperation.findUnique', (args) => {
      if (args[0].where.id === 99) return { id: 99, jobcardId: 8 };
      return { ...TASK, status: 'IN_PROGRESS' };
    });
    const res = await auth(request(app).put('/api/tasks/42')).send({ dependsOnOperationId: 99 });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/same project/);
  });

  it('accepts a same-project dependency', async () => {
    getDb().when('jobcardOperation.findUnique', (args) => {
      if (args[0].where.id === 43) return { id: 43, jobcardId: 7 };
      return { ...TASK, status: 'IN_PROGRESS' };
    });
    const res = await auth(request(app).put('/api/tasks/42')).send({ dependsOnOperationId: 43 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(getDb().calls('jobcardOperation.update')[0][0].data.dependsOnOperationId).toBe(43);
  });
});
