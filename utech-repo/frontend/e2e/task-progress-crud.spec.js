import { test, expect } from '@playwright/test';

// Real-browser verification of the database-backed Task Progress lifecycle:
// create/edit/reassign/delete, multi-operator completion, manager approval,
// and the rework-to-completion path requested for the walkthrough.

const PASSWORD = 'Demo@1234';
const stamp = Date.now();
const uniq = (label) => `${label} ${stamp}-${Math.floor(Math.random() * 10000)}`;

async function api(page, token, method, url, body, expected = 200) {
  const r = await page.request.fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { data: body }),
  });
  const text = await r.text();
  expect(r.status(), `${method} ${url}: ${text.slice(0, 400)}`).toBe(expected);
  return text ? JSON.parse(text) : null;
}

async function login(page, email, password) {
  await page.goto('/login');
  await page.locator('#login-email').fill(email);
  await page.locator('#login-password').fill(password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/$/);
  return page.evaluate(() => localStorage.getItem('utech.token'));
}

async function pickOption(page, id, searchText, optionText = searchText) {
  await page.locator(`#${id}`).click();
  await page.getByRole('combobox', { name: /filter/i }).last().fill(searchText);
  const dialog = page.getByRole('dialog').last();
  const opt = dialog.getByRole('option').filter({ hasText: optionText }).first();
  await opt.waitFor({ state: 'visible', timeout: 10000 });
  await opt.click();
}

async function advance(page, label, scope = null) {
  const root = scope || page.getByRole('dialog').last();
  const btn = root.getByRole('button', { name: label, exact: true }).first();
  await btn.waitFor({ state: 'visible', timeout: 10000 });
  await btn.click();
  await page.waitForTimeout(900);
}

// operator: My Tasks -> Accept -> Start -> Mark my part done
async function operatorCompletes(page, email, taskTitle) {
  await login(page, email, PASSWORD);
  await page.goto('/my-tasks', { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: 'My Tasks' })).toBeVisible({ timeout: 30000 });
  // desktop table and mobile card both exist in the DOM; use the visible row
  const row = page.getByRole('row').filter({ hasText: taskTitle }).first();
  await expect(row).toBeVisible({ timeout: 15000 });
  // open the task's detail sheet, where all lifecycle actions live
  await row.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: taskTitle, exact: true })).toBeVisible({ timeout: 20000 });
  // a shared task may already be IN_PROGRESS because a colleague started it;
  // in that case this operator only has the completion action
  for (const label of ['Accept', 'Start']) {
    const btn = dialog.getByRole('button', { name: label, exact: true }).first();
    if (await btn.isVisible().catch(() => false)) {
      await btn.click();
      await expect(btn).toBeHidden({ timeout: 15000 });
    }
  }
  // label depends on whether a colleague also has this task
  const finish = dialog.getByRole('button', { name: /Mark (My Part Done|Completed?)|Submit for Review/ }).first();
  await finish.waitFor({ state: 'visible', timeout: 10000 });
  await finish.click();
  await page.waitForTimeout(1000);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
}

async function createTaskViaUi(page, { jobcardNumber, processName, title, operators, approval = false }) {
  await page.goto('/tasks');
  await page.getByRole('button', { name: 'Add Task' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add Task' });
  await expect(dialog).toBeVisible();
  await pickOption(page, 'task-jobcard', jobcardNumber, jobcardNumber);
  await pickOption(page, 'task-process', processName, processName);
  if (title) {
    const titleInput = dialog.locator('#task-title');
    await titleInput.fill(title);
  }
  for (const name of operators) {
    await dialog.getByRole('button', { name: new RegExp(name) }).click();
  }
  if (approval) await dialog.locator('input[type="checkbox"]').last().check();
  await dialog.getByRole('button', { name: 'Create Task' }).click();
  await expect(dialog).toBeHidden({ timeout: 15000 });
}

test.describe.serial('Task Progress dynamic CRUD + rework lifecycle', () => {
  let admin;
  let manager;
  let head;
  let op1;
  let op2;
  let fab;
  let process;
  let jobcard;
  let approvalJobcard;
  let deleteJobcard;
  let task;
  let rework;
  const taskTitle = `Bracket machining ${stamp}`;

  test.setTimeout(180000);
  test.use({ actionTimeout: 30000 });

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    admin = await login(page, 'admin@utech.local', 'Admin@123');
    const roles = await api(page, admin, 'GET', '/api/roles?pageSize=200');
    const depts = await api(page, admin, 'GET', '/api/departments?pageSize=200');
    const roleList = roles.items || roles;
    const deptList = depts.items || depts;
    fab = deptList.find((d) => d.name === 'Fabrication');
    const managerRole = roleList.find((r) => r.name === 'MANAGER');
    const headRole = roleList.find((r) => r.name === 'Department Head');
    const operatorRole = roleList.find((r) => r.name === 'OPERATOR');
    expect(fab && managerRole && headRole && operatorRole, 'seeded roles/departments').toBeTruthy();

    manager = await api(page, admin, 'POST', '/api/users', {
      name: uniq('Manager'), email: `manager.${stamp}@demo.utech`, password: PASSWORD,
      roleId: managerRole.id,
    }, 201);
    head = await api(page, admin, 'POST', '/api/users', {
      name: uniq('Head'), email: `head.${stamp}@demo.utech`, password: PASSWORD,
      roleId: headRole.id, departmentId: fab.id,
    }, 201);
    op1 = await api(page, admin, 'POST', '/api/users', {
      name: uniq('Operator A'), email: `opa.${stamp}@demo.utech`, password: PASSWORD,
      roleId: operatorRole.id, departmentId: fab.id,
    }, 201);
    op2 = await api(page, admin, 'POST', '/api/users', {
      name: uniq('Operator B'), email: `opb.${stamp}@demo.utech`, password: PASSWORD,
      roleId: operatorRole.id, departmentId: fab.id,
    }, 201);
    const party = await api(page, admin, 'POST', '/api/parties', {
      name: uniq('Customer'), type: 'CUSTOMER',
    }, 201);
    jobcard = await api(page, admin, 'POST', '/api/jobcards', {
      date: new Date().toISOString().slice(0, 10),
      partyId: party.id,
      projectNumber: `E2E-TP-${stamp}`,
      qtyOrdered: 2,
      lines: [],
      operations: [],
    }, 201);
    const processes = await api(page, admin, 'GET', '/api/processes?pageSize=100&isActive=true');
    const processList = processes.items || processes;
    const fabProcesses = processList.filter((p) => p.departmentId === fab.id);
    process = fabProcesses[0];
    expect(fabProcesses.length, 'Fabrication processes exist').toBeGreaterThan(1);

    // Seed a task assigned to the head so they can reach this project through
    // the same task chain a Department Head uses in production. It must use a
    // DIFFERENT process from the one the test creates, because a live task
    // process may appear on a project only once (duplicate guard).
    await api(page, admin, 'POST', '/api/tasks', {
      jobcardId: jobcard.id, departmentId: fab.id, processId: fabProcesses[1].id,
      title: `Project access task ${stamp}`, assigneeIds: [head.id], priority: 'LOW',
    }, 201);
    // Independent projects avoid the one-process-per-project duplicate guard.
    const makeProject = async (suffix) => {
      const project = await api(page, admin, 'POST', '/api/jobcards', {
        date: new Date().toISOString().slice(0, 10), partyId: party.id,
        projectNumber: `E2E-TP-${stamp}-${suffix}`, qtyOrdered: 2, lines: [], operations: [],
      }, 201);
      await api(page, admin, 'POST', '/api/tasks', {
        jobcardId: project.id, departmentId: fab.id, processId: fabProcesses[1].id,
        title: `Project access ${suffix} ${stamp}`, assigneeIds: [head.id], priority: 'LOW',
      }, 201);
      return project;
    };
    approvalJobcard = await makeProject('approval');
    deleteJobcard = await makeProject('delete');
    await page.close();
  });

  test('head creates, edits and reassigns a multi-operator task', async ({ page }) => {
    await login(page, head.email, PASSWORD);
    await createTaskViaUi(page, {
      jobcardNumber: jobcard.number,
      processName: process.name,
      title: taskTitle,
      operators: [op1.name, op2.name],
    });

    // row is rendered from the API/database
    await expect(page.getByText(taskTitle).first()).toBeVisible({ timeout: 15000 });
    const row = page.getByRole('row').filter({ hasText: taskTitle });
    await expect(row.getByText(op1.name)).toBeVisible();
    await expect(row.getByText(op2.name)).toBeVisible();

    // fetch the actual row so the rest of the lifecycle uses its real id
    const list = await api(page, admin, 'GET', `/api/tasks?pageSize=100&jobcardId=${jobcard.id}&q=${encodeURIComponent(taskTitle)}`);
    task = (list.items || []).find((t) => t.title === taskTitle);
    expect(task, 'created task exists in the API').toBeTruthy();
    expect(task.assignees.map((a) => a.userId).sort()).toEqual([op1.id, op2.id].sort());
    expect(task.status).toBe('ASSIGNED');

    // edit title/priority and reduce to one operator
    await page.getByRole('button', { name: `Edit ${taskTitle}` }).click();
    let dialog = page.getByRole('dialog', { name: `Edit Task #${task.id}` });
    await expect(dialog).toBeVisible();
    await dialog.locator('#task-title').fill(`${taskTitle} — edited`);
    await dialog.locator('#task-priority').selectOption('URGENT');
    await dialog.getByRole('button', { name: new RegExp(op2.name) }).click(); // remove op2
    await dialog.getByRole('button', { name: 'Save Changes' }).click();
    await expect(dialog).toBeHidden({ timeout: 15000 });

    let after = await api(page, admin, 'GET', `/api/tasks/${task.id}`);
    expect(after.title).toBe(`${taskTitle} — edited`);
    expect(after.priority).toBe('URGENT');
    expect(after.assignees.map((a) => a.userId)).toEqual([op1.id]);

    // add the second operator back — the reassignment endpoint must preserve
    // the existing operator's assignment row
    await page.getByRole('button', { name: `Edit ${taskTitle} — edited` }).click();
    dialog = page.getByRole('dialog', { name: `Edit Task #${task.id}` });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: new RegExp(op2.name) }).click(); // add op2 back
    await dialog.getByRole('button', { name: 'Save Changes' }).click();
    await expect(dialog).toBeHidden({ timeout: 15000 });

    after = await api(page, admin, 'GET', `/api/tasks/${task.id}`);
    expect(after.assignees.map((a) => a.userId).sort()).toEqual([op1.id, op2.id].sort());
    expect(after.status).toBe('ASSIGNED');
  });

  test('operator A completes only their own part', async ({ page }) => {
    await operatorCompletes(page, op1.email, `${taskTitle} — edited`);
    const after = await api(page, admin, 'GET', `/api/tasks/${task.id}`);
    expect(after.status).not.toBe('COMPLETED');
    expect(after.assigneeDoneCount).toBe(1);
    expect(after.assignees.find((a) => a.userId === op1.id).status).toBe('COMPLETED');
    expect(after.assignees.find((a) => a.userId === op2.id).status).toBe('PENDING');
  });

  test('operator B closes the shared task', async ({ page }) => {
    await operatorCompletes(page, op2.email, `${taskTitle} — edited`);
    const after = await api(page, admin, 'GET', `/api/tasks/${task.id}`);
    expect(after.status).toBe('COMPLETED');
    expect(after.assigneeDoneCount).toBe(2);
    expect(after.progressPercent).toBe(100);
  });

  test('delete is available for a fresh task and refused once history exists', async ({ page }) => {
    const disposableTitle = `Disposable ${stamp}`;
    await login(page, head.email, PASSWORD);
    await createTaskViaUi(page, {
      jobcardNumber: deleteJobcard.number,
      processName: process.name,
      title: disposableTitle,
      operators: [],
    });
    const list = await api(page, admin, 'GET', `/api/tasks?pageSize=100&jobcardId=${deleteJobcard.id}&q=${encodeURIComponent(disposableTitle)}`);
    const disposable = (list.items || []).find((t) => t.title === disposableTitle);
    expect(disposable, 'disposable task exists').toBeTruthy();

    await page.goto('/tasks');
    await page.getByRole('button', { name: `Delete ${disposableTitle}` }).click();
    const confirm = page.getByRole('dialog', { name: 'Delete this Task Progress?' });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Delete task' }).click();
    await expect(confirm).toBeHidden({ timeout: 10000 });
    await api(page, admin, 'GET', `/api/tasks/${disposable.id}`, undefined, 404);

    // completed task: UI delete must surface the server refusal
    const errors = [];
    page.on('response', (res) => {
      if (res.url().includes(`/api/tasks/${task.id}`) && res.request().method() === 'DELETE' && res.status() >= 400) {
        errors.push(res.status());
      }
    });
    await page.goto('/tasks');
    await page.getByRole('button', { name: `Delete ${taskTitle} — edited` }).click();
    const confirm2 = page.getByRole('dialog', { name: 'Delete this Task Progress?' });
    await confirm2.getByRole('button', { name: 'Delete task' }).click();
    await page.waitForTimeout(1200);
    expect(errors.length).toBeGreaterThan(0);
    const still = await api(page, admin, 'GET', `/api/tasks/${task.id}`);
    expect(still.status).toBe('COMPLETED');
  });
  test('review gate: operators submit, manager approves', async ({ page }) => {
    const approvalTitle = `Approval gate ${stamp}`;
    await login(page, head.email, PASSWORD);
    await createTaskViaUi(page, {
      jobcardNumber: approvalJobcard.number,
      processName: process.name,
      title: approvalTitle,
      operators: [op1.name, op2.name],
      approval: true,
    });
    const list = await api(page, admin, 'GET', `/api/tasks?pageSize=100&jobcardId=${approvalJobcard.id}&q=${encodeURIComponent(approvalTitle)}`);
    const approvalTask = (list.items || []).find((t) => t.title === approvalTitle);
    expect(approvalTask?.requiresApproval).toBe(true);
    expect(approvalTask?.assignees.map((a) => a.userId).sort()).toEqual([op1.id, op2.id].sort());

    await operatorCompletes(page, op1.email, approvalTitle);
    await operatorCompletes(page, op2.email, approvalTitle);
    const submitted = await api(page, admin, 'GET', `/api/tasks/${approvalTask.id}`);
    expect(submitted.status).toBe('SUBMITTED');

    await login(page, manager.email, PASSWORD);
    await page.goto('/tasks');
    await page.getByText(approvalTitle).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await advance(page, 'Approve');
    await page.waitForTimeout(700);
    const approved = await api(page, admin, 'GET', `/api/tasks/${approvalTask.id}`);
    expect(approved.status).toBe('COMPLETED');
    expect(approved.approvedAt).toBeTruthy();
  });

  test('head creates rework with two operators and both complete it', async ({ page }) => {
    await login(page, head.email, PASSWORD);
    await page.goto('/tasks');
    await page.getByText(`${taskTitle} — edited`).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('COMPLETED').first()).toBeVisible();

    await dialog.getByRole('button', { name: 'Create Rework Task' }).click();
    await dialog.locator('textarea[placeholder^="Reason"]').fill('OD size out of tolerance — redo both operations');
    await dialog.getByRole('button', { name: new RegExp(op1.name) }).click();
    await dialog.getByRole('button', { name: new RegExp(op2.name) }).click();
    await dialog.getByLabel('Rework due date').fill('2026-12-20');
    await dialog.getByRole('button', { name: 'Create Rework Task' }).last().click();
    await page.waitForTimeout(1500);
    await page.keyboard.press('Escape');

    const list = await api(page, admin, 'GET', `/api/tasks?pageSize=100&jobcardId=${jobcard.id}`);
    rework = (list.items || []).find((t) => t.parentOperationId === task.id);
    expect(rework, 'rework row linked to the completed task').toBeTruthy();
    expect(rework.reworkReason).toMatch(/out of tolerance/);
    expect(rework.assignees.map((a) => a.userId).sort()).toEqual([op1.id, op2.id].sort());
    expect(rework.status).toBe('ASSIGNED');
    expect(rework.assigneeTotal).toBe(2);

    // original completed task is untouched
    const original = await api(page, admin, 'GET', `/api/tasks/${task.id}`);
    expect(original.status).toBe('COMPLETED');

    await operatorCompletes(page, op1.email, rework.displayTitle);
    let after = await api(page, admin, 'GET', `/api/tasks/${rework.id}`);
    expect(after.status).toBe('IN_PROGRESS');
    expect(after.assigneeDoneCount).toBe(1);

    await operatorCompletes(page, op2.email, rework.displayTitle);
    after = await api(page, admin, 'GET', `/api/tasks/${rework.id}`);
    expect(after.status).toBe('COMPLETED');
    expect(after.assigneeDoneCount).toBe(2);
  });

});
