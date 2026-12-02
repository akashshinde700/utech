import { test, expect } from '@playwright/test';

// Documentation capture only; runs against the disposable in-memory demo.
// Seed data is created via the API before the visible demonstration begins.
test.use({ video: { mode: 'on', size: { width: 1600, height: 1000 } }, viewport: { width: 1600, height: 1000 } });
test.setTimeout(180000);

async function caption(page, text, wait = 2400) {
  await page.evaluate((message) => {
    let box = document.getElementById('walkthrough-caption');
    if (!box) {
      box = document.createElement('div');
      box.id = 'walkthrough-caption';
      Object.assign(box.style, { position: 'fixed', zIndex: '2147483647', bottom: '18px', left: '50%', transform: 'translateX(-50%)', background: 'rgba(13, 25, 44, .94)', color: '#fff', padding: '14px 24px', borderRadius: '12px', maxWidth: '88vw', textAlign: 'center', font: '600 19px Arial, sans-serif', boxShadow: '0 4px 20px #0005', pointerEvents: 'none' });
      document.body.appendChild(box);
    }
    box.textContent = message;
  }, text);
  await page.waitForTimeout(wait);
}

async function pick(page, id, text) {
  await page.locator(`#${id}`).click();
  await page.getByRole('combobox', { name: /filter/i }).last().fill(text);
  await page.getByRole('dialog').last().getByRole('option').filter({ hasText: text }).first().click();
}

async function setup(page) {
  const stamp = Date.now();
  const req = page.request;
  const login = await req.post('/api/auth/login', { data: { email: 'admin@utech.local', password: 'Admin@123' } });
  expect(login.ok()).toBeTruthy();
  const token = (await login.json()).token;
  async function api(method, path, data, access = token) {
    const res = await req.fetch(path, { method, headers: { Authorization: `Bearer ${access}` }, ...(data === undefined ? {} : { data }) });
    const body = await res.text();
    expect(res.ok(), `${method} ${path}: ${body}`).toBeTruthy();
    return body ? JSON.parse(body) : null;
  }
  const roles = await api('GET', '/api/roles?pageSize=100');
  const depts = await api('GET', '/api/departments?pageSize=100');
  const role = (roles.items || roles).find((r) => r.name === 'OPERATOR');
  const dept = (depts.items || depts).find((d) => d.name === 'Fabrication');
  const ops = [];
  for (const name of ['Demo Operator A', 'Demo Operator B']) {
    ops.push(await api('POST', '/api/users', { name: `${name} ${stamp}`, email: `walkthrough${ops.length}.${stamp}@demo.utech`, password: 'Demo@1234', roleId: role.id, departmentId: dept.id }));
  }
  const party = await api('POST', '/api/parties', { name: 'Demo Precision Customer', type: 'CUSTOMER', contactPerson: 'Demo Contact', phone: '9876543210' });
  const jobcard = await api('POST', '/api/jobcards', { date: new Date().toISOString().slice(0, 10), partyId: party.id, projectNumber: `DEMO-${stamp}`, qtyOrdered: 2, lines: [], operations: [] });
  await api('POST', '/api/invoices', { date: new Date().toISOString().slice(0, 10), partyId: party.id, lines: [{ description: 'Precision bracket', qty: 2, rate: 1500, gstRate: 18 }] });
  const processes = await api('GET', '/api/processes?pageSize=100&isActive=true');
  const process = (processes.items || processes).find((p) => p.departmentId === dept.id);

  return { req, api, ops, party, jobcard, process, dept };
}

async function uiLogin(page) {
  await page.goto('/login');
  await page.locator('#login-email').fill('admin@utech.local');
  await page.locator('#login-password').fill('Admin@123');
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/$/);
}

test('capture task creation and editing', async ({ page }) => {
  const { ops, jobcard, process, dept } = await setup(page);
  await uiLogin(page);
  await page.goto('/tasks');
  await caption(page, 'Naya Task Progress: Add Task se project aur process chunein.');
  await page.getByRole('button', { name: 'Add Task' }).first().click();
  const add = page.getByRole('dialog', { name: 'Add Task' });
  await pick(page, 'task-jobcard', jobcard.number);
  await pick(page, 'task-dept', dept.name);
  await pick(page, 'task-process', process.name);
  await add.locator('#task-title').fill('Precision bracket operation');
  await add.getByRole('button', { name: new RegExp(ops[0].name) }).click();
  await add.getByRole('button', { name: new RegExp(ops[1].name) }).click();
  await caption(page, 'Ek task par multiple operators assign ho sakte hain. Approval ka option bhi hai.');
  await add.getByRole('button', { name: 'Create Task' }).click();
  await expect(add).toBeHidden();
  await expect(page.getByText('Precision bracket operation').first()).toBeVisible();
  await caption(page, 'Task list mein assigned operators aur progress dikhte hain.');
  await page.getByRole('button', { name: 'Edit Precision bracket operation' }).click();
  const edit = page.getByRole('dialog').last();
  await edit.locator('#task-title').fill('Precision bracket operation - revised');
  await edit.locator('#task-priority').selectOption('HIGH');
  await caption(page, 'Edit se title, priority aur assignment update karein.');
  await edit.getByRole('button', { name: 'Save Changes' }).click();
  await expect(edit).toBeHidden();
  await caption(page, 'Operators alag-alag apna kaam complete karte hain; sab complete hone par task close hota hai.');
});

test('capture linked rework', async ({ page }) => {
  const { req, api, ops, jobcard, process, dept } = await setup(page);
  const task = await api('POST', '/api/tasks', { jobcardId: jobcard.id, departmentId: dept.id, processId: process.id, title: 'Precision bracket operation', assigneeIds: ops.map((op) => op.id) });
  for (const op of ops) {
    const r = await req.post('/api/auth/login', { data: { email: op.email, password: 'Demo@1234' } });
    expect(r.ok()).toBeTruthy();
    await api('PATCH', `/api/tasks/${task.id}/my-completion`, { done: true }, (await r.json()).token);
  }
  await uiLogin(page);
  await page.goto('/tasks');
  await expect(page.getByText('Precision bracket operation').first()).toBeVisible();
  await page.getByText('Precision bracket operation').first().click();
  const detail = page.getByRole('dialog');
  await expect(detail.getByText('COMPLETED').first()).toBeVisible();
  await caption(page, 'Demo setup mein completed task hai: rework se original history bani rehti hai.');
  await detail.getByRole('button', { name: 'Create Rework Task' }).click();
  await detail.locator('textarea[placeholder^="Reason"]').fill('Dimension out of tolerance - inspect and redo');
  await detail.getByRole('button', { name: new RegExp(ops[0].name) }).click();
  await detail.getByRole('button', { name: new RegExp(ops[1].name) }).click();
  await caption(page, 'Rework: reason likhein aur multiple operators chunein.');
  await detail.getByRole('button', { name: 'Create Rework Task' }).last().click();
  await page.waitForTimeout(1300);
  await page.keyboard.press('Escape');
  await expect(page.getByText(/Rework: Precision bracket operation/).first()).toBeVisible();
  await caption(page, 'Rework ek linked naya task hai; completed task ki history surakshit rehti hai.');
});

test('capture customer overview and excel', async ({ page }) => {
  const { party } = await setup(page);
  await uiLogin(page);
  await page.goto(`/parties/${party.id}/overview`);
  await expect(page.getByRole('heading', { name: 'Demo Precision Customer' })).toBeVisible();
  await caption(page, 'Customer overview: contact, bills aur accessible projects ek hi jagah.');
  await expect(page.getByRole('region', { name: 'Invoices' }).getByRole('link').first()).toBeVisible();
  await expect(page.getByRole('region', { name: 'Projects' }).getByRole('link').first()).toBeVisible();
  await caption(page, 'Invoice total, paid aur balance dekhein; invoice aur project khol sakte hain.');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Invoices (.xlsx)' }).click()]);
  expect(download.suggestedFilename()).toBe(`invoices-${party.id}.xlsx`);
  await caption(page, 'Invoices aur party ledger Excel mein download karein; bade exports par limit warning milti hai.');
  await page.goto('/parties?type=CUSTOMER');
  await page.getByRole('combobox', { name: 'Filter by status' }).selectOption('active');
  await caption(page, 'Party active/inactive filter ab poore paginated list par lagu hota hai.');
  await caption(page, 'Access controls aur operator project pagination bhi improve hue hain. Admin backup abhi available nahi hai.', 3500);
});

test('capture operator project pagination', async ({ page }) => {
  const { api, ops, party } = await setup(page);
  for (let i = 1; i <= 21; i++) {
    await api('POST', '/api/jobcards', {
      date: new Date().toISOString().slice(0, 10), partyId: party.id,
      projectNumber: `Operator demo ${i}`, qtyOrdered: 1, assignedOperatorId: ops[0].id, lines: [], operations: [],
    });
  }
  await page.goto('/login');
  await page.locator('#login-email').fill(ops[0].email);
  await page.locator('#login-password').fill('Demo@1234');
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/$/);
  await expect(page.getByRole('heading', { name: 'My Projects' })).toBeVisible();
  await caption(page, 'Operator: My Projects mein sirf accessible projects dikhte hain.');
  const next = page.getByRole('button', { name: 'Next page' });
  await next.scrollIntoViewIfNeeded();
  await expect(next).toBeEnabled();
  await caption(page, 'Zyada projects ke liye Next aur Previous se pages badlein.');
  await next.click();
  await expect(page.getByRole('navigation', { name: 'Table pagination' }).locator('[aria-current="page"]')).toHaveText('2');
  await caption(page, 'Page 2: baaki projects bhi dekh sakte hain.');
});
