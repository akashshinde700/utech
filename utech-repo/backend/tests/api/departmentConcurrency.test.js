'use strict';

import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { getDb, makeUser, signInAs, loadApp } from '../helpers/app';

let app;
let token;

beforeAll(async () => {
  app = await loadApp();
});

beforeEach(() => {
  getDb().reset();
  token = signInAs(makeUser({
    id: 1, role: 'SUPERADMIN', hierarchyLevel: 0,
    permissions: ['department.update', 'department.delete'],
  }));
});

const auth = (req) => req.set('Authorization', `Bearer ${token}`);

describe('department deactivation is serialized with user assignment', () => {
  it('locks and re-reads a department before updating its active state', async () => {
    getDb().when('department.findUnique', { id: 7, name: 'Machining', code: 'MACH', isActive: true });
    getDb().when('department.findFirst', null);
    getDb().when('department.update', ([args]) => ({ id: 7, ...args.data }));

    const res = await auth(request(app).put('/api/departments/7')).send({ isActive: false });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(getDb().calls('$queryRaw')).toHaveLength(1);
    expect(getDb().calls('department.update')).toHaveLength(1);
    expect(getDb().calls('auditLog.create')).toHaveLength(1);
  });

  it('checks the department and user count under the same lock before deletion', async () => {
    getDb().when('department.findUnique', { id: 7 });
    getDb().when('user.count', 2);

    const res = await auth(request(app).delete('/api/departments/7'));

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/2 user\(s\) are assigned/i);
    expect(getDb().calls('$queryRaw')).toHaveLength(1);
    expect(getDb().calls('department.update')).toHaveLength(0);
  });
});
