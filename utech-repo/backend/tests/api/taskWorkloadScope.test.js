'use strict';

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import { getDb, makeUser, signInAs, loadApp } from '../helpers/app';

let app;
let token;

beforeAll(async () => {
  app = await loadApp();
});

beforeEach(() => getDb().reset());

const auth = (req) => req.set('Authorization', `Bearer ${token}`);

describe('task workload authorization and secondary assignees', () => {
  it('ignores a cross-department override for scoped callers', async () => {
    const head = makeUser({
      id: 12, role: 'Department Head', permissions: ['task.read'],
      scopeToDepartment: true, departmentId: 1, hierarchyLevel: 4,
    });
    token = signInAs(head);
    getDb().when('user.findUnique', () => head);
    getDb().when('user.findMany', () => []);

    const res = await auth(request(app).get('/api/tasks/workload?departmentId=2'));

    expect(res.status).toBe(403);
    expect(getDb().calls('user.findMany')).toHaveLength(0);
  });

  it('counts tasks for every secondary assignee and preserves legacy primary assignees', async () => {
    const head = makeUser({
      id: 12, role: 'Department Head', permissions: ['task.read'],
      scopeToDepartment: true, departmentId: 1, hierarchyLevel: 4,
    });
    const operator = makeUser({ id: 20, role: 'OPERATOR', departmentId: 1, hierarchyLevel: 6 });
    token = signInAs(head);
    getDb().when('user.findUnique', () => head);
    getDb().when('user.findMany', () => [head, operator]);
    getDb().when('jobcardOperation.findMany', () => [
      {
        assignedToId: 20,
        status: 'IN_PROGRESS',
        dueDate: new Date('2020-01-01T00:00:00Z'),
        assignees: [{ userId: 12 }, { userId: 20 }],
      },
    ]);

    const res = await auth(request(app).get('/api/tasks/workload'));

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 12, activeTasks: 1, overdueTasks: 1 }),
      expect.objectContaining({ id: 20, activeTasks: 1, overdueTasks: 1 }),
    ]));
    const [args] = getDb().calls('jobcardOperation.findMany')[0];
    expect(args.where).toMatchObject({ departmentId: 1 });
    expect(args.where.OR).toHaveLength(2);
    expect(args.select.assignees).toBeTruthy();
  });
});
