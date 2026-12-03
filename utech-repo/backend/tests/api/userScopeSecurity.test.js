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

function departmentHead(id = 12) {
  return makeUser({
    id,
    role: 'Department Head',
    permissions: ['user.update', 'task.read', 'task.progress', 'assignment.create'],
    scopeToDepartment: true,
    hierarchyLevel: 4,
    departmentId: 1,
  });
}

describe('user department boundary', () => {
  it('does not let a scoped user move their own account to another department', async () => {
    const actor = departmentHead();
    token = signInAs(actor);
    getDb().when('user.findUnique', () => actor);

    const res = await auth(request(app).put(`/api/users/${actor.id}`)).send({
      departmentId: 2,
      departmentSubCategoryId: null,
    });

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/department/i);
    expect(getDb().calls('user.update')).toHaveLength(0);
  });

  it('does not let a scoped user move a teammate to another department', async () => {
    const actor = departmentHead();
    const teammate = makeUser({ id: 13, role: 'OPERATOR', departmentId: 1, hierarchyLevel: 6 });
    token = signInAs(actor);
    getDb().when('user.findUnique', ([args]) => args.where.id === actor.id ? actor : teammate);

    const res = await auth(request(app).put(`/api/users/${teammate.id}`)).send({
      departmentId: 2,
      departmentSubCategoryId: null,
    });

    expect(res.status).toBe(403);
    expect(getDb().calls('user.update')).toHaveLength(0);
  });

  it('reserves cross-department transfers for top-level administrators', async () => {
    const engineer = makeUser({
      id: 18, role: 'Project Engineer', hierarchyLevel: 3,
      permissions: ['user.update'], departmentId: null,
    });
    const teammate = makeUser({ id: 19, role: 'OPERATOR', departmentId: 1, hierarchyLevel: 6 });
    token = signInAs(engineer);
    getDb().when('user.findUnique', ([args]) => args.where.id === engineer.id ? engineer : teammate);

    const res = await auth(request(app).put(`/api/users/${teammate.id}`)).send({ departmentId: 2 });

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/top-level administrators/i);
    expect(getDb().calls('user.update')).toHaveLength(0);
  });

  it('locks and rechecks an active destination department before a privileged transfer', async () => {
    const admin = makeUser({ id: 24, role: 'SUPERADMIN', hierarchyLevel: 0, permissions: ['user.update'] });
    const teammate = makeUser({ id: 25, role: 'OPERATOR', departmentId: 1, hierarchyLevel: 6 });
    token = signInAs(admin);
    getDb().when('user.findUnique', ([args]) => args.where.id === admin.id ? admin : teammate);
    getDb().when('department.findUnique', { id: 2, isActive: true });

    const res = await auth(request(app).put(`/api/users/${teammate.id}`)).send({ departmentId: 2 });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(getDb().calls('$queryRaw')).toHaveLength(2);
    expect(getDb().calls('department.findUnique')).toHaveLength(2);
    expect(getDb().calls('user.update')[0][0].data.departmentId).toBe(2);
  });

  it('rejects a nonexistent department before changing a user', async () => {
    const admin = makeUser({ id: 21, role: 'SUPERADMIN', hierarchyLevel: 0, permissions: ['user.update'] });
    const teammate = makeUser({ id: 22, role: 'OPERATOR', departmentId: 1, hierarchyLevel: 6 });
    token = signInAs(admin);
    getDb().when('user.findUnique', ([args]) => args.where.id === admin.id ? admin : teammate);
    getDb().when('department.findUnique', null);

    const res = await auth(request(app).put(`/api/users/${teammate.id}`)).send({ departmentId: 99 });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/department not found/i);
    expect(getDb().calls('user.update')).toHaveLength(0);
  });
});

describe('permission override administration', () => {
  it('does not let an unscoped custom user.update role grant itself permissions', async () => {
    const customManager = makeUser({
      id: 23,
      role: 'Operations Manager',
      permissions: ['user.update'],
      hierarchyLevel: 3,
      departmentId: 1,
      scopeToDepartment: false,
    });
    token = signInAs(customManager);
    getDb().when('user.findUnique', () => customManager);

    const res = await auth(request(app).put(`/api/users/${customManager.id}/permissions`)).send({
      overrides: [{ key: 'user.delete', allow: true }],
    });

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/administrator/i);
    expect(getDb().calls('userPermission.deleteMany')).toHaveLength(0);
    expect(getDb().calls('userPermission.createMany')).toHaveLength(0);
  });

  it('keeps permission changes available to the top administrator tier and audits them', async () => {
    const admin = makeUser({ id: 1, role: 'Admin', hierarchyLevel: 1, permissions: ['user.update'] });
    token = signInAs(admin);
    getDb().when('user.findUnique', () => ({ id: 1, email: admin.email, departmentId: null, ...admin }));
    getDb().when('permission.findMany', () => [{ id: 41, key: 'invoice.read' }]);

    const res = await auth(request(app).put('/api/users/1/permissions')).send({
      overrides: [{ key: 'invoice.read', allow: true }],
    });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(getDb().calls('userPermission.createMany')).toHaveLength(1);
    expect(getDb().calls('auditLog.create')).toHaveLength(1);
  });
});

describe('user deletion protections', () => {
  it('does not let an administrator deactivate their own account', async () => {
    const admin = makeUser({ id: 31, role: 'Admin', hierarchyLevel: 1, permissions: ['user.delete'] });
    token = signInAs(admin);
    getDb().when('user.findUnique', () => admin);

    const res = await auth(request(app).delete(`/api/users/${admin.id}`));

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/own account/i);
    expect(getDb().calls('user.update')).toHaveLength(0);
  });

  it('does not let an Admin delete a peer or a more senior SUPERADMIN', async () => {
    const admin = makeUser({ id: 31, role: 'Admin', hierarchyLevel: 1, permissions: ['user.delete'] });
    const superadmin = makeUser({ id: 32, role: 'SUPERADMIN', hierarchyLevel: 0, permissions: ['user.delete'] });
    token = signInAs(admin);
    getDb().when('user.findUnique', ([args]) => args.where.id === admin.id ? admin : superadmin);

    const res = await auth(request(app).delete(`/api/users/${superadmin.id}`));

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/hierarchy/i);
    expect(getDb().calls('user.update')).toHaveLength(0);
  });

  it('preserves the final active SUPERADMIN account', async () => {
    const actor = makeUser({ id: 31, role: 'SUPERADMIN', hierarchyLevel: 0, permissions: ['user.delete'] });
    const target = makeUser({ id: 32, role: 'SUPERADMIN', hierarchyLevel: 0, permissions: ['user.delete'] });
    token = signInAs(actor);
    getDb().when('user.findUnique', ([args]) => args.where.id === actor.id ? actor : target);
    getDb().when('user.count', () => 0);

    const res = await auth(request(app).delete(`/api/users/${target.id}`));

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/last active SUPERADMIN/i);
    expect(getDb().calls('$queryRaw')).toHaveLength(2);
    expect(getDb().calls('user.update')).toHaveLength(0);
  });

  it('preserves task-assignee history instead of failing on the required user foreign key', async () => {
    const admin = makeUser({ id: 61, role: 'SUPERADMIN', hierarchyLevel: 0, permissions: ['user.delete'] });
    const formerOperator = makeUser({ id: 62, role: 'OPERATOR', hierarchyLevel: 6, isActive: false });
    token = signInAs(admin);
    getDb().when('user.findUnique', ([args]) => args.where.id === admin.id ? admin : formerOperator);
    getDb().when('jobcardOperationAssignee.count', 1);

    const res = await auth(request(app).delete(`/api/users/${formerOperator.id}`));

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/task assignment history/i);
    expect(getDb().calls('jobcardOperationAssignee.count')).toHaveLength(1);
    expect(getDb().calls('user.delete')).toHaveLength(0);
  });

  it('does not let the update endpoint bypass the final-SUPERADMIN guard', async () => {
    const actor = makeUser({ id: 31, role: 'SUPERADMIN', hierarchyLevel: 0, permissions: ['user.update'] });
    const target = makeUser({ id: 32, role: 'SUPERADMIN', hierarchyLevel: 0, permissions: ['user.update'] });
    token = signInAs(actor);
    getDb().when('user.findUnique', ([args]) => args.where.id === actor.id ? actor : target);
    getDb().when('user.count', () => 0);

    const res = await auth(request(app).put(`/api/users/${target.id}`)).send({ isActive: false });

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/last active SUPERADMIN/i);
    expect(getDb().calls('user.update')).toHaveLength(0);
    expect(getDb().calls('auditLog.create')).toHaveLength(0);
  });

  it('bases the final-SUPERADMIN check on the locked current row, not a stale preflight read', async () => {
    const actor = makeUser({ id: 41, role: 'SUPERADMIN', hierarchyLevel: 0, permissions: ['user.update'] });
    const ordinaryRead = makeUser({ id: 42, role: 'OPERATOR', hierarchyLevel: 6, isActive: true });
    const promotedRead = makeUser({ id: 42, role: 'SUPERADMIN', hierarchyLevel: 0, isActive: true });
    let targetReads = 0;
    token = signInAs(actor);
    getDb().when('user.findUnique', ([args]) => {
      if (args.where.id === actor.id) return actor;
      targetReads += 1;
      return targetReads === 1 ? ordinaryRead : promotedRead;
    });
    getDb().when('user.count', 0);

    const res = await auth(request(app).put(`/api/users/${promotedRead.id}`)).send({ isActive: false });

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/last active SUPERADMIN/i);
    expect(getDb().calls('$queryRaw')).toHaveLength(2);
    expect(getDb().calls('user.update')).toHaveLength(0);
  });

  it('revokes sessions when the locked state differs from the preflight state', async () => {
    const actor = makeUser({ id: 51, role: 'SUPERADMIN', hierarchyLevel: 0, permissions: ['user.update'] });
    const inactiveRead = makeUser({ id: 52, role: 'OPERATOR', hierarchyLevel: 6, isActive: false });
    const activeRead = makeUser({ id: 52, role: 'OPERATOR', hierarchyLevel: 6, isActive: true });
    let targetReads = 0;
    token = signInAs(actor);
    getDb().when('user.findUnique', ([args]) => {
      if (args.where.id === actor.id) return actor;
      targetReads += 1;
      return targetReads === 1 ? inactiveRead : activeRead;
    });

    const res = await auth(request(app).put(`/api/users/${activeRead.id}`)).send({ isActive: false });

    expect(res.status).toBe(200);
    expect(getDb().calls('user.update')[0][0].data.tokenVersion).toEqual({ increment: 1 });
  });
});
