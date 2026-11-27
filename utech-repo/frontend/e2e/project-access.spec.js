import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';

// Regression for the full-flow walkthrough finding (PR #27):
// assertJobcardAccess compared a Project Engineer only against
// assignedOperatorId, so the engineer recorded in projectEngineerId was 403'd
// from their own project. This walks the real browser chain: the engineer must
// be able to open the project, hand a drawing to a department head through the
// viewer's assign flow, and the head must see the assignment.

const backendRequire = createRequire(new URL('../../backend/package.json', import.meta.url));

test.setTimeout(120_000);

test.beforeAll(() => {
  if (process.env.E2E_USE_DEMO !== '1' && process.env.E2E_CONFIRM_DISPOSABLE !== '1') {
    throw new Error('These write tests require a disposable environment.');
  }
});

async function login(page, email, password) {
  await page.goto('/login');
  await page.locator('#login-email').fill(email);
  await page.locator('#login-password').fill(password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/$/);
  return page.evaluate(() => localStorage.getItem('utech.token'));
}

async function api(page, token, method, url, body, expected = 200) {
  const r = await page.request.fetch(url, {
    method, headers: { Authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { data: body }),
  });
  const text = await r.text();
  expect(r.status(), `${method} ${url}: ${text}`).toBe(expected);
  return text ? JSON.parse(text) : null;
}

function tinyPdf() {
  const PDFDocument = backendRequire('pdfkit');
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4' });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.text('E2E assembly drawing placeholder — page 1', 80, 80);
    doc.addPage();
    doc.text('E2E assembly drawing placeholder — page 2', 80, 80);
    doc.end();
  });
}

test('project engineer opens their own project and assigns a drawing to the department head', async ({ page }) => {
  const admin = await login(page, 'admin@utech.local', 'Admin@123');
  const stamp = Date.now();

  // --- setup: users, party, project with the recorded engineer, drawing
  const roles = await api(page, admin, 'GET', '/api/roles?pageSize=200');
  const depts = await api(page, admin, 'GET', '/api/departments?pageSize=200');
  const roleList = roles.items || roles;
  const deptList = depts.items || depts;
  const peRole = roleList.find((r) => r.name === 'Project Engineer');
  const headRole = roleList.find((r) => r.name === 'Department Head');
  const fab = deptList.find((d) => d.name === 'Fabrication');
  expect(peRole && headRole && fab, 'seeded roles/departments exist').toBeTruthy();

  const pe = await api(page, admin, 'POST', '/api/users', {
    name: `E2E Engineer ${stamp}`, email: `e2e.pe.${stamp}@demo.utech`,
    password: 'Demo@1234', roleId: peRole.id,
  }, 201);
  const head = await api(page, admin, 'POST', '/api/users', {
    name: `E2E Head ${stamp}`, email: `e2e.head.${stamp}@demo.utech`,
    password: 'Demo@1234', roleId: headRole.id, departmentId: fab.id,
  }, 201);
  const party = await api(page, admin, 'POST', '/api/parties', {
    name: `E2E Customer ${stamp}`, type: 'CUSTOMER',
  }, 201);

  const jc = await api(page, admin, 'POST', '/api/jobcards', {
    date: new Date().toISOString().slice(0, 10),
    partyId: party.id,
    projectEngineerId: pe.id,
    projectNumber: `E2E-PE-${stamp}`,
    qtyOrdered: 1,
    lines: [],
    operations: [],
  }, 201);

  const pdf = await tinyPdf();
  const up = await page.request.post(`/api/attachments/JOBCARD/${jc.id}`, {
    headers: { Authorization: `Bearer ${admin}` },
    multipart: {
      // the category must ride along, or the drawing never reaches the
      // per-category card section the assign flow lives in
      category: 'ASSEMBLY',
      files: {
        name: 'assembly-drawing.pdf',
        mimeType: 'application/pdf',
        buffer: pdf,
      },
    },
  });
  expect(up.status(), await up.text()).toBe(201);
  const atts = await api(page, admin, 'GET', `/api/attachments/JOBCARD/${jc.id}`);
  const attachment = (atts.items || atts)[0];
  expect(attachment, 'attachment uploaded').toBeTruthy();

  // --- the fix itself: the recorded Project Engineer reads their own project
  const peProbe = await page.request.get(`/api/jobcards/${jc.id}`, {
    headers: { Authorization: `Bearer ${await login(page, pe.email, 'Demo@1234')}` },
  });
  expect(peProbe.status(), 'Project Engineer GET own jobcard').toBe(200);

  await login(page, pe.email, 'Demo@1234');
  await page.goto(`/jobcards/${jc.id}`);
  await expect(page.locator('body')).not.toContainText('not assigned to you', { timeout: 15_000 });
  const cardAssign = page.locator('button:has-text("Assign")').first();
  await cardAssign.waitFor({ state: 'visible', timeout: 25_000 });

  // --- hand the drawing over through the viewer's assign flow
  await cardAssign.click();
  const viewerAssign = page.locator('button:has-text("Assign whole document")');
  await viewerAssign.waitFor({ state: 'visible', timeout: 15_000 });
  await viewerAssign.click();
  // the Assign Work modal — scoped to the dialog so background labels never match
  const assignDialog = page.locator('[role="dialog"][aria-modal="true"]', { hasText: 'Departments' });
  await assignDialog.waitFor({ state: 'visible', timeout: 15_000 });
  await assignDialog.locator('label', { hasText: 'Fabrication' }).first().click();
  await assignDialog.locator('[role="radiogroup"][aria-label*="Fabrication"] input[type="radio"]')
    .first().check({ timeout: 10_000 });
  await assignDialog.locator('button:has-text("Assign Work")').click();
  await expect(assignDialog).toBeHidden({ timeout: 15_000 });

  // --- the assignment exists and belongs to the Fabrication head
  const list = await api(page, admin, 'GET', `/api/assignments?attachmentId=${attachment.id}`);
  const rows = list.items || list;
  expect(rows.length, 'assignment created').toBeGreaterThanOrEqual(1);
  expect(rows[0].assignedToId).toBe(head.id);
  expect(rows[0].status).toBe('ASSIGNED');

  // --- the head sees it in My Drawing Assignments
  await login(page, head.email, 'Demo@1234');
  await page.goto('/assignments');
  await expect(page.locator('body')).toContainText('assembly-drawing.pdf', { timeout: 15_000 });
});
