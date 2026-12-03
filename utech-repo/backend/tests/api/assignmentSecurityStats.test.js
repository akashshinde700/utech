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

function departmentHead() {
  return makeUser({
    id: 12, role: 'Department Head', hierarchyLevel: 4,
    scopeToDepartment: true, departmentId: 1,
    permissions: ['assignment.read', 'assignment.create', 'invoice.read'],
  });
}

describe('assignment creation scope and linked records', () => {
  it('locks a generic attachment while checking for duplicate hand-offs', async () => {
    const admin = makeUser({ id: 1, role: 'SUPERADMIN', hierarchyLevel: 0 });
    const operator = makeUser({ id: 22, role: 'OPERATOR', hierarchyLevel: 6, departmentId: 1 });
    token = signInAs(admin);
    getDb().when('user.findUnique', ([args]) => args.where.id === admin.id ? admin : operator);
    getDb().when('attachment.findUnique', {
      id: 5, refType: 'INVOICE', refId: 3, filename: 'invoice.pdf',
    });
    getDb().when('invoice.findUnique', { id: 3, partyId: null });
    getDb().when('assignment.findMany', []);

    const res = await auth(request(app).post('/api/assignments')).send({
      attachmentId: 5, assignedToId: operator.id, departmentId: 1,
    });

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const lockedTables = getDb().calls('$queryRaw').map(([query]) => query.join('?'));
    expect(lockedTables.some((query) => query.includes('`Attachment`'))).toBe(true);
    expect(getDb().calls('assignment.findMany')).toHaveLength(1);
  });

  it('blocks a scoped caller from assigning a non-jobcard document outside their department', async () => {
    const head = departmentHead();
    token = signInAs(head);
    getDb().when('attachment.findUnique', {
      id: 5, refType: 'INVOICE', refId: 3, filename: 'invoice.pdf',
    });
    getDb().when('invoice.findUnique', { id: 3, partyId: 9 });

    const res = await auth(request(app).post('/api/assignments')).send({
      attachmentId: 5, assignedToId: 20, departmentId: 2,
    });

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/department/i);
    expect(getDb().calls('assignment.create')).toHaveLength(0);
  });

  it('rejects a vendor-scoped assignment when the parent has no party', async () => {
    const vendor = makeUser({
      id: 33, role: 'VENDOR', hierarchyLevel: 8, partyId: 9,
      permissions: ['assignment.create', 'invoice.read'],
    });
    token = signInAs(vendor);
    getDb().when('attachment.findUnique', {
      id: 5, refType: 'INVOICE', refId: 3, filename: 'unowned-invoice.pdf',
    });
    getDb().when('invoice.findUnique', { id: 3, partyId: null });

    const res = await auth(request(app).post('/api/assignments')).send({
      attachmentId: 5, assignedToId: vendor.id,
    });

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/another vendor account/i);
    expect(getDb().calls('assignment.create')).toHaveLength(0);
  });

  it('rejects an attachment whose non-jobcard parent record does not exist', async () => {
    const admin = makeUser({ id: 1, role: 'SUPERADMIN', hierarchyLevel: 0 });
    token = signInAs(admin);
    getDb().when('attachment.findUnique', {
      id: 5, refType: 'INVOICE', refId: 300, filename: 'orphan.pdf',
    });
    getDb().when('invoice.findUnique', null);

    const res = await auth(request(app).post('/api/assignments')).send({
      attachmentId: 5, assignedToId: 20,
    });

    expect(res.status).toBe(404);
    expect(res.body.message).toMatch(/invoice not found/i);
    expect(getDb().calls('assignment.create')).toHaveLength(0);
  });

  it('restricts a Project Engineer hand-off to a Department Head on non-jobcard records too', async () => {
    const engineer = makeUser({
      id: 8, role: 'Project Engineer', hierarchyLevel: 3,
      permissions: ['assignment.create', 'invoice.read'],
    });
    const operator = makeUser({ id: 20, role: 'OPERATOR', hierarchyLevel: 6, departmentId: 1 });
    token = signInAs(engineer);
    getDb().when('user.findUnique', ([args]) => args.where.id === engineer.id ? engineer : operator);
    getDb().when('attachment.findUnique', {
      id: 5, refType: 'INVOICE', refId: 3, filename: 'invoice.pdf',
    });
    getDb().when('invoice.findUnique', { id: 3, partyId: 9 });

    const res = await auth(request(app).post('/api/assignments')).send({
      attachmentId: 5, assignedToId: operator.id, departmentId: 1,
    });

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/department head/i);
    expect(getDb().calls('assignment.create')).toHaveLength(0);
  });
});

describe('assignment statistics use the visible, aggregated row scope', () => {
  it('forces a requested assignee filter back to the caller and uses the same filters as list', async () => {
    const head = departmentHead();
    token = signInAs(head);
    getDb().when('assignment.findMany', []);
    getDb().when('assignment.count', 1);
    getDb().when('assignment.groupBy', ([args]) => (
      args.by.includes('status') ? [{ status: 'IN_PROGRESS', _count: { _all: 1 } }] : []
    ));

    const query = '?assignedToId=99&departmentId=1&status=IN_PROGRESS';
    const listRes = await auth(request(app).get(`/api/assignments${query}`));
    const statsRes = await auth(request(app).get(`/api/assignments/stats${query}`));

    expect(listRes.status).toBe(200);
    expect(statsRes.status, JSON.stringify(statsRes.body)).toBe(200);
    const listArgs = getDb().calls('assignment.findMany')[0][0];
    const statusGroupArgs = getDb().calls('assignment.groupBy')[0][0];
    expect(listArgs.where).toEqual(statusGroupArgs.where);
    expect(listArgs.where).toMatchObject({
      status: 'IN_PROGRESS', departmentId: 1, assignedToId: head.id,
    });
    expect(statsRes.body).toMatchObject({ total: 1, inProgress: 1 });
  });

  it('rejects invalid status filters instead of treating them as no filter', async () => {
    const admin = makeUser({ id: 1, role: 'SUPERADMIN', hierarchyLevel: 0 });
    token = signInAs(admin);

    const res = await auth(request(app).get('/api/assignments/stats?status=NOT_A_STATUS'));

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/invalid assignment status/i);
    expect(getDb().calls('assignment.groupBy')).toHaveLength(0);
  });

  it('uses database grouping instead of loading an unbounded assignment result set', async () => {
    const admin = makeUser({ id: 1, role: 'SUPERADMIN', hierarchyLevel: 0 });
    token = signInAs(admin);
    getDb().when('assignment.groupBy', ([args]) => {
      if (args.by.length === 1) return [{ status: 'COMPLETED', _count: { _all: 2 } }, { status: 'IN_PROGRESS', _count: { _all: 1 } }];
      return [
        { departmentId: 1, status: 'COMPLETED', _count: { _all: 2 } },
        { departmentId: 1, status: 'IN_PROGRESS', _count: { _all: 1 } },
      ];
    });
    getDb().when('department.findMany', [{ id: 1, name: 'Fabrication' }]);
    getDb().when('assignment.count', 1);

    const res = await auth(request(app).get('/api/assignments/stats?groupBy=department'));

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      total: 3,
      completed: 2,
      inProgress: 1,
      overdue: 1,
      completionPercentage: 67,
      breakdown: [{ label: 'Fabrication', total: 3, completed: 2 }],
    });
    expect(getDb().calls('assignment.findMany')).toHaveLength(0);
    expect(getDb().calls('assignment.groupBy')).toHaveLength(2);
  });
});
