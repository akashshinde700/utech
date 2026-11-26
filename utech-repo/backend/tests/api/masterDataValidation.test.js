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
  getDb().when('machine.create', (args) => ({ id: 7, ...args[0].data }));
  getDb().when('project.create', (args) => ({ id: 7, ...args[0].data }));
  getDb().when('project.update', (args) => ({ id: 1, ...args[0].data }));
  getDb().when('projectTask.create', (args) => ({ id: 9, ...args[0].data }));
});

describe('machine writes', () => {
  it('rejects a status that is not a Prisma enum value with 400', async () => {
    const res = await auth(request(app).post('/api/machines')).send({ code: 'CNC-1', name: 'CNC', status: 'BROKEN' });
    expect(res.status).toBe(400);
    expect(getDb().calls('machine.create')).toHaveLength(0);
  });

  it('requires a code and name', async () => {
    expect((await auth(request(app).post('/api/machines')).send({ name: 'CNC' })).status).toBe(400);
  });

  it('ignores a client-supplied id even when the rest of the payload is valid', async () => {
    const res = await auth(request(app).post('/api/machines')).send({ id: 99, code: 'CNC-1', name: 'CNC' });
    expect(res.status).toBe(201);
    expect(getDb().calls('machine.create')[0][0].data).not.toHaveProperty('id');
  });
});

describe('project writes', () => {
  it('accepts an empty date from a date picker as null', async () => {
    const res = await auth(request(app).post('/api/projects')).send({
      name: 'New project', startDate: '', endDate: '', budget: null,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const data = getDb().calls('project.create')[0][0].data;
    expect(data.startDate).toBe(null);
  });

  it('rejects an unknown status instead of letting Prisma throw', async () => {
    const res = await auth(request(app).put('/api/projects/1')).send({ status: 'FINISHED' });
    expect(res.status).toBe(400);
  });

  it('requires a task name', async () => {
    const res = await auth(request(app).post('/api/projects/1/tasks')).send({ status: 'TODO' });
    expect(res.status).toBe(400);
  });
});
