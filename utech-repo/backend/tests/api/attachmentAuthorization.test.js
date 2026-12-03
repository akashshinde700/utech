'use strict';

import { afterAll, beforeAll, beforeEach, describe, it, expect } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import { getDb, makeUser, signInAs, loadApp } from '../helpers/app';

let app;
let token;
let downloadPath;
let uploadDir;
const persistedUploads = new Set();

beforeAll(async () => {
  app = await loadApp();
  uploadDir = path.resolve(process.env.UPLOAD_DIR);
  downloadPath = path.join(uploadDir, `task-secondary-${process.pid}.pdf`);
  fs.writeFileSync(downloadPath, Buffer.from('secondary assignee attachment'));
});

afterAll(() => {
  for (const filePath of [downloadPath, ...persistedUploads]) {
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

beforeEach(() => getDb().reset());

const auth = (req) => req.set('Authorization', `Bearer ${token}`);

function operator(id = 20) {
  return makeUser({
    id, role: 'OPERATOR', hierarchyLevel: 6, departmentId: 1,
    permissions: ['task.read', 'task.progress'],
  });
}

function taskFor({ assignees = [{ userId: 20 }], assignedToId = 21 } = {}) {
  return { id: 44, departmentId: 1, assignedToId, assignees };
}

function programTask(task) {
  getDb().when('jobcardOperation.findUnique', task);
}

describe('task attachment authorization', () => {
  it('allows a secondary assignee to list task attachments', async () => {
    token = signInAs(operator());
    programTask(taskFor());
    getDb().when('attachment.findMany', []);

    const res = await auth(request(app).get('/api/attachments/TASK/44'));

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(getDb().calls('attachment.findMany')).toHaveLength(1);
    const [args] = getDb().calls('jobcardOperation.findUnique')[0];
    expect(args.select.assignees).toBeTruthy();
  });

  it('denies a task operator who is neither the primary nor a secondary assignee', async () => {
    token = signInAs(operator());
    programTask(taskFor({ assignees: [{ userId: 21 }], assignedToId: 21 }));

    const res = await auth(request(app).get('/api/attachments/TASK/44'));

    expect(res.status).toBe(403);
    expect(getDb().calls('attachment.findMany')).toHaveLength(0);
  });

  it('applies the secondary-assignee rule to direct file downloads', async () => {
    token = signInAs(operator());
    programTask(taskFor());
    getDb().when('attachment.findUnique', {
      id: 51, refType: 'TASK', refId: 44,
      filename: 'inspection.pdf', storedName: path.basename(downloadPath),
    });

    const res = await auth(request(app).get('/api/attachments/file/51'));

    expect(res.status).toBe(200);
    expect(res.body).toEqual(Buffer.from('secondary assignee attachment'));
  });

  it('applies the secondary-assignee rule before deleting a task attachment', async () => {
    token = signInAs(operator());
    programTask(taskFor());
    getDb().when('attachment.findUnique', {
      id: 52, refType: 'TASK', refId: 44,
      filename: 'evidence.pdf', storedName: path.basename(downloadPath),
    });
    getDb().when('assignment.findMany', []);

    const res = await auth(request(app).delete('/api/attachments/file/52'));

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(getDb().calls('attachment.delete')).toHaveLength(1);
    expect(getDb().calls('$queryRaw').some(([query]) => query.join('?').includes('`Attachment`'))).toBe(true);
  });

  it('cleans the uploaded disk file when the attachment transaction fails', async () => {
    const rootAdmin = makeUser({ id: 1, role: 'SUPERADMIN', hierarchyLevel: 0 });
    token = signInAs(rootAdmin);
    programTask(taskFor());
    getDb().failWith('attachment.create', new Error('database unavailable'));
    const before = new Set(fs.readdirSync(uploadDir));

    const res = await auth(request(app).post('/api/attachments/TASK/44'))
      .attach('files', Buffer.from('failure should not leave this file'), {
        filename: `orphan-${process.pid}.pdf`, contentType: 'application/pdf',
      });

    expect(res.status).toBe(500);
    expect(fs.readdirSync(uploadDir).filter((name) => !before.has(name))).toEqual([]);
  });
});
