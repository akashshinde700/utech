// Full ERP walkthrough recorder — 13 chapters, one continuous run.
// Records the UI at 1600x1000 (webm per attempt in full-video/), keeps a chapter
// timeline in full-timeline.json and every created id in full-setup.json.
//
// Chapters:
//   00 setup                — API-only seeding (users, items)
//   01 foundation           — sign-in, masters tour
//   02 quotation            — NEW: quote -> sent -> accepted -> convert to invoice
//   03 project-form         — jobcard + 3 drawing PDFs + engineer
//   04 assignment           — PE hands the drawing to the Fabrication head
//   05 task-progress        — head -> task -> operator completes -> assignment closes
//   06 production-stock     — batch consumes raw stock, books 50 finished pcs
//   07 defect-flow          — FAIL inspection reopens, rework clears with PASS
//   08 jobwork              — NEW: customer material inward -> challan -> receive back
//   09 vendor-flow          — VWO -> PO -> approve -> GRN -> purchase return
//   10 dispatch-invoice     — invoice -> challan -> e-way bill JSON
//   11 sales-return-expense — NEW: 5 pcs back from customer + expense booked
//   12 vendor-portal        — vendor login, scorecard, PO acknowledgement
//   13 complete-reports     — project completes, GST ITC + email outbox + dashboard
import { chromium as _chromium } from 'playwright';
import chromiumPkg from '@sparticuz/chromium';
import fs from 'fs';
import path from 'path';
import os from 'os';

const API = 'http://127.0.0.1:4109';
const UI = 'http://127.0.0.1:5190';
const ROOT = path.dirname(new URL(import.meta.url).pathname);
const PDFS = path.join(ROOT, 'sample-pdfs');
const VIDEO_DIR = path.join(ROOT, 'full-video');
fs.mkdirSync(VIDEO_DIR, { recursive: true });

const AUTH = {
  admin: { email: 'admin@utech.local', password: 'Admin@123' },
  vendor: { email: 'vendor@utech.local', password: 'Vendor@123' },
};

const started = Date.now();
const timeline = { chapters: [], setup: {} };
function stamp(id) {
  timeline.chapters.push({ id, startMs: Date.now() - started });
  console.log(`CHAPTER ${id} start ${((Date.now() - started) / 1000).toFixed(1)}s`);
}
function endOf(id) {
  const ch = timeline.chapters.find((c) => c.id === id);
  if (ch) ch.endMs = Date.now() - started;
  console.log(`CHAPTER ${id} end ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

async function loginToken(email, password) {
  const r = await fetch(`${API}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!r.ok) throw new Error(`login ${email}: ${r.status} ${await r.text()}`);
  return (await r.json()).token;
}

async function api(token, method, url, body) {
  const r = await fetch(`${API}${url}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`API ${method} ${url} -> ${r.status}: ${text.slice(0, 220)}`);
  return text ? JSON.parse(text) : null;
}

const DEMO = { admin: { token: null, user: null } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let page, ctx, browser;

async function go(pathname) {
  await page.goto(`${UI}${pathname}`, { waitUntil: 'domcontentloaded' });
  await sleep(900);
}

// programmatic user switch through the app's real auth keys (src/store/auth.js)
async function switchUser(token, user) {
  await page.evaluate(([t, u]) => {
    localStorage.clear();
    localStorage.setItem('utech.token', t);
    localStorage.setItem('utech.user', JSON.stringify(u));
  }, [token, user]);
  await page.goto('about:blank');
  await sleep(250);
}

async function uiLogin(email, password) {
  await page.goto(`${UI}/login`, { waitUntil: 'domcontentloaded' });
  await page.locator('#login-email').fill(email);
  await page.locator('#login-password').fill(password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(new RegExp(`${UI.replace(/[:/]/g, '\\$&')}/?$`), { timeout: 30000 });
  await sleep(1000);
}

// SearchableSelect: click the trigger, filter, pick the first matching option
async function pickOption(id, searchText, optionText) {
  const trigger = page.locator(`#${id}`).locator('..').locator('button[aria-haspopup="listbox"], [role="combobox"]').first();
  await trigger.click({ timeout: 10000 });
  await sleep(400);
  await page.getByRole('combobox', { name: /filter/i }).last().fill(searchText);
  await sleep(1200);
  const opt = page.getByRole('option').filter({ hasText: optionText || searchText }).first();
  await opt.click({ timeout: 8000 });
  await sleep(600);
}

async function jsClick(text, { exact = false } = {}) {
  // prefer the actual button — text= can match a non-interactive ancestor
  const btn = page.locator(exact ? `button:text-is("${text}")` : `button:has-text("${text}")`).first();
  if (await btn.count()) {
    await btn.click({ force: true, timeout: 15000 });
    await sleep(700);
    return;
  }
  const loc = page.locator(exact ? `text="${text}"` : `text=${text}`).first();
  await loc.click({ force: true, timeout: 15000 });
  await sleep(700);
}

async function main() {
  const executablePath = await chromiumPkg.executablePath();
  browser = await _chromium.launch({
    executablePath: /\/tmp\//.test(executablePath) ? executablePath : '/tmp/al2023/lib/chromium',
    args: chromiumPkg.args.filter((a) => !['--single-process', '--no-zygote', '--in-process-gpu'].includes(a)),
    chromiumSandbox: false,
  });
  ctx = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    recordVideo: { dir: VIDEO_DIR, size: { width: 1600, height: 1000 } },
  });
  page = await ctx.newPage();
  page.setDefaultTimeout(30000);
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) console.log('NAV →', f.url()); });

  // ================= CH 00 — setup =================
  stamp('00-setup');
  let partyId, vendorPartyId, customerPartyId;
  {
    const adminT = await loginToken(AUTH.admin.email, AUTH.admin.password);
    DEMO.admin = { token: adminT, user: await api(adminT, 'GET', '/api/auth/me') };

    const roles = await api(adminT, 'GET', '/api/roles?pageSize=200');
    const roleList = roles.items || roles;
    const depts = await api(adminT, 'GET', '/api/departments?pageSize=200');
    const deptList = depts.items || depts;
    const fab = deptList.find((d) => d.name === 'Fabrication');
    const peRole = roleList.find((r) => r.name === 'Project Engineer');
    const headRole = roleList.find((r) => r.name === 'Department Head');
    const stamp_ = Date.now();
    const pe = await api(adminT, 'POST', '/api/users', {
      name: `Chain Engineer ${stamp_}`, email: `chain.pe.${stamp_}@demo.utech`,
      password: 'Demo@1234', roleId: peRole.id,
    });
    const head = await api(adminT, 'POST', '/api/users', {
      name: `Chain Head ${stamp_}`, email: `chain.head.${stamp_}@demo.utech`,
      password: 'Demo@1234', roleId: headRole.id, departmentId: fab.id,
    });
    const operator = await api(adminT, 'POST', '/api/users', {
      name: `Chain Operator ${stamp_}`, email: `chain.op.${stamp_}@demo.utech`,
      password: 'Demo@1234', departmentId: fab.id,
    });
    const rawItem = await api(adminT, 'POST', '/api/items', {
      name: `Bracket Casting Raw ${stamp_}`, code: `RAW-${stamp_}`, type: 'RAW_MATERIAL',
      uomCode: 'PCS', salePrice: 220, costPrice: 180,
    });
    // opening stock for the raw casting (batch completion consumes it)
    await api(adminT, 'POST', '/api/stock/adjust', {
      itemId: rawItem.id, qty: 500, notes: 'Opening stock — castings received from foundry',
    });
    const vendorItem = await api(adminT, 'POST', '/api/items', {
      name: `Bracket Machining Service ${stamp_}`, code: `SVC-${stamp_}`, type: 'SERVICE',
      uomCode: 'PCS', salePrice: 150, costPrice: 100,
    });
    const finishedItem = await api(adminT, 'POST', '/api/items', {
      name: `Machined Bracket Assembly ${stamp_}`, code: `FIN-${stamp_}`, type: 'FINISHED',
      uomCode: 'PCS', salePrice: 950, costPrice: 500, currentStock: 0,
    });
    const parties = await api(adminT, 'GET', '/api/parties?pageSize=100');
    const partyList = parties.items || parties;
    const customer = partyList.find((p) => /Sample Customer/.test(p.name));
    const vendorP = partyList.find((p) => /XYZ Traders/.test(p.name));
    customerPartyId = customer.id;
    vendorPartyId = vendorP.id;
    partyId = customerPartyId;

    const peT = await loginToken(pe.email, 'Demo@1234');
    const headT = await loginToken(head.email, 'Demo@1234');
    const opT = await loginToken(operator.email, 'Demo@1234');
    const vendorToken = await loginToken(AUTH.vendor.email, AUTH.vendor.password);
    DEMO.pe = { token: peT, user: await api(peT, 'GET', '/api/auth/me') };
    DEMO.head = { token: headT, user: await api(headT, 'GET', '/api/auth/me') };
    DEMO.op = { token: opT, user: await api(opT, 'GET', '/api/auth/me') };
    DEMO.vendorToken = vendorToken;

    Object.assign(timeline.setup, {
      peId: pe.id, headId: head.id, operatorId: operator.id,
      rawItemId: rawItem.id, vendorItemId: vendorItem.id, finishedItemId: finishedItem.id,
      customerPartyId, vendorPartyId, stamp_,
    });
    console.log('SETUP', JSON.stringify(timeline.setup));
  }
  endOf('00-setup');

  // ================= CH 01 — foundation =================
  stamp('01-foundation');
  {
    await uiLogin(AUTH.admin.email, AUTH.admin.password);
    await go('/parties');
    await sleep(1400);
    await go('/items');
    await sleep(1400);
  }
  endOf('01-foundation');

  // ================= CH 02 — quotation (NEW) =================
  stamp('02-quotation');
  let quotation = null; let quoteInvoice = null;
  {
    await go('/quotations/new');
    await pickOption('quotation-party', 'Sample Customer', 'Sample Customer').catch(() => {});
    // the form starts with zero lines — click Add Item, then fill the row
    await jsClick('Add Item').catch(() => {});
    await sleep(400);
    await page.locator('input[placeholder="Part name"]').first().fill('Emergency spare bracket set').catch(() => {});
    await page.locator('input[placeholder="Qty"]').first().fill('2').catch(() => {});
    await page.locator('input[placeholder="Rate"]').first().fill('1500').catch(() => {});
    await sleep(400);
    await page.locator('button[type="submit"]').first().click();
    await sleep(2600);
    // land on the quotation view
    await page.waitForURL(/\/quotations\/\d+/, { timeout: 15000 }).catch(() => {});
    const qs = await api(DEMO.admin.token, 'GET', '/api/quotations?pageSize=10');
    quotation = (qs.items || qs)[0] || null;
    if (!quotation) throw new Error('quotation not created');
    timeline.setup.quotationId = quotation.id;
    // DRAFT -> SENT -> APPROVED
    await go(`/quotations/${quotation.id}`);
    await jsClick('Mark as Sent').catch(() => {});
    try { await api(DEMO.admin.token, 'PUT', `/api/quotations/${quotation.id}`, { status: 'SENT' }); } catch {}
    await sleep(1000);
    await go(`/quotations/${quotation.id}`);
    await jsClick('Accept').catch(() => {});
    try { await api(DEMO.admin.token, 'PUT', `/api/quotations/${quotation.id}`, { status: 'APPROVED' }); } catch {}
    await sleep(1200);
    // APPROVED -> convert to invoice (navigates to the new invoice)
    await go(`/quotations/${quotation.id}`);
    await jsClick('Convert to Invoice').catch(async () => {
      const inv = await api(DEMO.admin.token, 'POST', `/api/quotations/${quotation.id}/convert`);
      quoteInvoice = inv;
    });
    await sleep(2200);
    const m = page.url().match(/\/invoices\/(\d+)/);
    if (m) quoteInvoice = { id: Number(m[1]) };
    if (!quoteInvoice) {
      const invs = await api(DEMO.admin.token, 'GET', '/api/invoices?pageSize=20');
      quoteInvoice = (invs.items || invs).find((i) => i.quotationId === quotation.id)
        || (invs.items || invs).find((i) => i.partyId === customerPartyId) || null;
    }
    if (!quoteInvoice) throw new Error('quotation not converted to invoice');
    timeline.setup.quoteInvoiceId = quoteInvoice.id;
    console.log('QUOTATION', quotation.id, 'INVOICE', quoteInvoice.id);
    await go(`/invoices/${quoteInvoice.id}`);
    await sleep(1400);
  }
  endOf('02-quotation');

  // ================= CH 03 — project form =================
  stamp('03-project-form');
  let jobcard = null;
  {
    await go('/jobcards/new');
    await pickOption('jc-party', 'Sample Customer', 'Sample Customer').catch(() => {});
    await pickOption('jc-engineer', 'Chain Engineer', 'Chain Engineer').catch(() => {});
    const qty = page.locator('#jc-qtyOrdered');
    if (await qty.count()) { await qty.fill('50'); }
    const hasRow = await page.locator('tbody tr button[aria-haspopup="listbox"]').first().isVisible().catch(() => false);
    if (!hasRow) await jsClick('Add material');
    const trigger = page.locator('tbody tr').first().locator('button[aria-haspopup="listbox"]').first();
    await trigger.click({ timeout: 15000 });
    await sleep(500);
    await page.getByRole('combobox', { name: /filter/i }).last().fill('Bracket Casting Raw');
    await sleep(1200);
    await page.getByRole('option').filter({ hasText: 'Bracket Casting Raw' }).first().click();
    await sleep(500);
    await page.getByLabel('Line 1 quantity').fill('120');
    // upload three drawings into the Drawing Documents category cards (the LAST
    // three file inputs; earlier ones belong to material lines)
    const fileInputs = page.locator('input[type="file"]');
    const count = await fileInputs.count();
    if (count < 3) throw new Error('expected category file inputs on jobcard form');
    await fileInputs.nth(count - 3).setInputFiles(path.join(PDFS, 'assembly-drawing.pdf'));
    await sleep(500);
    await fileInputs.nth(count - 2).setInputFiles(path.join(PDFS, 'subpart-drawing.pdf'));
    await sleep(500);
    await fileInputs.nth(count - 1).setInputFiles(path.join(PDFS, 'bracket-drawing.pdf'));
    await sleep(1500);
    await page.locator('button[type="submit"]').first().click();
    await sleep(2600);
    const jcs = await api(DEMO.admin.token, 'GET', '/api/jobcards?pageSize=5');
    jobcard = (jcs.items || [])[0] || null;
    if (!jobcard) throw new Error('jobcard not created');
    // status + engineer binding (fallback for the select above)
    try {
      await api(DEMO.admin.token, 'PUT', `/api/jobcards/${jobcard.id}`, {
        status: 'IN_PROGRESS', projectEngineerId: timeline.setup.peId,
      });
    } catch {}
    timeline.setup.jobcardId = jobcard.id;
    console.log('JOBARD', jobcard.id, jobcard.number);
    await go(`/jobcards/${jobcard.id}`);
    await sleep(1500);
  }
  endOf('03-project-form');

  // ================= CH 04 — assignment =================
  stamp('04-assignment');
  let assignment = null;
  {
    await switchUser(DEMO.pe.token, DEMO.pe.user);
    await go(`/jobcards/${jobcard.id}`);
    const cardAssign = page.locator('button:has-text("Assign")').first();
    await cardAssign.waitFor({ state: 'visible', timeout: 25000 }).catch(async (e) => {
      console.log('DBG url:', page.url());
      throw e;
    });
    await sleep(800);
    await cardAssign.click();
    const viewerAssign = page.locator('button:has-text("Assign whole document")');
    await viewerAssign.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
    await viewerAssign.or(page.locator('button:has-text("Assign all")')).last().click({ timeout: 8000 }).catch(() => {});
    await sleep(1600);
    const assignDialog = page.locator('[role="dialog"][aria-modal="true"]', { hasText: 'Departments' });
    await assignDialog.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
    await assignDialog.locator('label', { hasText: 'Fabrication' }).first().click().catch(() => {});
    await sleep(1200);
    await assignDialog.locator('[role="radiogroup"][aria-label*="Fabrication"] input[type="radio"]').first().check().catch(() => {});
    await sleep(500);
    await assignDialog.locator('button:has-text("Assign Work")').click();
    await expect2Hidden(assignDialog);
    await sleep(800);
    // deterministic verify + API fallback
    const lists = await api(DEMO.admin.token, 'GET', '/api/assignments?pageSize=10');
    const rows = lists.items || lists;
    assignment = rows.find((a) => a.status === 'ASSIGNED') || null;
    if (!assignment) {
      const atts = await api(DEMO.pe.token, 'GET', `/api/attachments/JOBCARD/${jobcard.id}`);
      const att = (Array.isArray(atts) ? atts : atts.items || [])[0];
      assignment = await api(DEMO.pe.token, 'POST', '/api/assignments', {
        attachmentId: att.id, assignedToId: Number(timeline.setup.headId),
        pageNumbers: [1], priority: 'HIGH', dueDate: '2026-12-15',
        instructions: 'Cut and machine per DWG-919 sheet 1; inspect before release.',
      });
    }
    timeline.setup.assignmentId = assignment.id;
    console.log('ASSIGNMENT', assignment.id);
    // the head immediately sees the project through the chain
    await switchUser(DEMO.head.token, DEMO.head.user);
    await go('/assignments');
    await sleep(1600);
    await go(`/jobcards/${jobcard.id}`);
    await sleep(1200);
  }
  endOf('04-assignment');

  // ================= CH 05 — task progress =================
  stamp('05-task-progress');
  let task = null;
  {
    await switchUser(DEMO.head.token, DEMO.head.user);
    await go('/tasks');
    await jsClick('Add Task');
    await sleep(1200);
    await page.fill('#f-search', jobcard.number).catch(() => {});
    await page.locator('button:has-text("Create"), button:has-text("Save"), button:has-text("Add")').last().click();
    await sleep(2000);
    const tl = await api(DEMO.head.token, 'GET', `/api/tasks?pageSize=5&jobcardId=${jobcard.id}`);
    task = (tl.items || [])[0] || null;
    if (!task) {
      const processes = await api(DEMO.head.token, 'GET', '/api/processes?pageSize=50');
      const proc = (processes.items || processes)[0];
      const depts = await api(DEMO.head.token, 'GET', '/api/departments?pageSize=100');
      const fabDept = (depts.items || depts).find((d) => d.name === 'Fabrication');
      task = await api(DEMO.head.token, 'POST', '/api/tasks', {
        jobcardId: jobcard.id, departmentId: fabDept.id, processId: proc?.id,
        priority: 'HIGH', assigneeIds: [timeline.setup.operatorId], dueDate: '2026-12-10',
      });
    }
    timeline.setup.taskId = task.id;
    console.log('TASK', task.id);
    // operator runs it to completion
    await switchUser(DEMO.op.token, DEMO.op.user);
    await go('/my-tasks');
    await sleep(1400);
    const st = page.locator('select').first();
    await st.selectOption('IN_PROGRESS').catch(() => {});
    await sleep(1200);
    await st.selectOption('COMPLETED').catch(() => {});
    await sleep(1400);
    const stNow = await api(DEMO.op.token, 'GET', `/api/tasks/${task.id}`).catch(() => null);
    if (!stNow || stNow.status !== 'COMPLETED') {
      await api(DEMO.op.token, 'PATCH', `/api/tasks/${task.id}/status`, { status: 'IN_PROGRESS' }).catch(() => {});
      await api(DEMO.op.token, 'PATCH', `/api/tasks/${task.id}/my-completion`, { done: true, remarks: 'Machined 50 pcs, first-pass OK.' }).catch(() => {});
      await api(DEMO.op.token, 'PATCH', `/api/tasks/${task.id}/status`, { status: 'COMPLETED' }).catch(() => {});
    }
    // close the drawing assignment (head owns it) + sweep every attachment
    try { await api(DEMO.head.token, 'POST', `/api/assignments/${assignment.id}/start`, {}); } catch {}
    try { await api(DEMO.head.token, 'POST', `/api/assignments/${assignment.id}/complete`, { completionRemarks: 'Machining done, inspected OK.' }); } catch {}
    try {
      const attsAll = await api(DEMO.admin.token, 'GET', `/api/attachments/JOBCARD/${jobcard.id}`);
      for (const a of (attsAll.items || attsAll)) {
        const list = await api(DEMO.head.token, 'GET', `/api/assignments?attachmentId=${a.id}`);
        for (const asg of (list.items || list)) {
          if (['COMPLETED', 'CANCELLED'].includes(asg.status)) continue;
          try { await api(DEMO.head.token, 'POST', `/api/assignments/${asg.id}/start`, {}); } catch {}
          try { await api(DEMO.head.token, 'POST', `/api/assignments/${asg.id}/complete`, { completionRemarks: 'Sheet completed and checked.' }); } catch {}
        }
      }
      console.log('ASSIGNMENTS_CLOSED');
    } catch (e) { console.log('ASSIGN_CLOSE_SKIP', e.message); }
    await go('/assignments');
    await sleep(900);
  }
  endOf('05-task-progress');

  // ================= CH 06 — production + stock =================
  stamp('06-production-stock');
  let batch = null;
  {
    await switchUser(DEMO.admin.token, DEMO.admin.user);
    await go('/production/batches/new');
    await page.selectOption('#batch-shift', { index: 1 }).catch(() => {});
    await pickOption('batch-jobcard', jobcard.number, jobcard.number).catch(() => {});
    await pickOption('batch-item', 'Machined Bracket Assembly', 'Machined Bracket Assembly').catch(() => {});
    await page.fill('#batch-qtyPlanned, [data-field="qtyPlanned"] input, input[name="qtyPlanned"]', '50').catch(() => {});
    await sleep(400);
    await page.locator('button[type="submit"], button:has-text("Save")').first().click();
    await sleep(2400);
    const bl = await api(DEMO.admin.token, 'GET', `/api/production/batches?pageSize=5`);
    batch = (bl.items || [])[0] || null;
    if (!batch) {
      const shifts = await api(DEMO.admin.token, 'GET', '/api/production/shifts?pageSize=10');
      const shift = (shifts.items || shifts)[0];
      batch = await api(DEMO.admin.token, 'POST', '/api/production/batches', {
        date: new Date().toISOString().slice(0, 10), shiftId: shift?.id,
        itemId: timeline.setup.finishedItemId, jobcardId: jobcard.id, qtyPlanned: 50,
        materialConsumptions: [{ itemId: timeline.setup.rawItemId, qtyPlanned: 120, qtyConsumed: 120 }],
      });
    }
    timeline.setup.batchId = batch.id;
    console.log('BATCH', batch.id);
    try { await api(DEMO.admin.token, 'POST', `/api/production/batches/${batch.id}/start`, {}); } catch {}
    try {
      await api(DEMO.admin.token, 'POST', `/api/production/batches/${batch.id}/complete`, { qtyProduced: 50, qtyRejected: 0 });
    } catch (e) {
      console.log('BATCH_COMPLETE_FALLBACK', e.message);
    }
    // the produced qty must land on THIS project (MFG-04 completion gate)
    try {
      const jcNow = await api(DEMO.admin.token, 'GET', `/api/jobcards/${jobcard.id}`);
      if (!(Number(jcNow.qtyProduced || 0) > 0)) {
        const b2 = await api(DEMO.admin.token, 'POST', '/api/production/batches', {
          date: new Date().toISOString().slice(0, 10), shiftId: batch.shiftId,
          itemId: timeline.setup.finishedItemId, jobcardId: jobcard.id, qtyPlanned: 50,
          materialConsumptions: [{ itemId: timeline.setup.rawItemId, qtyPlanned: 120, qtyConsumed: 120 }],
        });
        await api(DEMO.admin.token, 'POST', `/api/production/batches/${b2.id}/start`, {});
        await api(DEMO.admin.token, 'POST', `/api/production/batches/${b2.id}/complete`, { qtyProduced: 50, qtyRejected: 0 });
        timeline.setup.batchId = b2.id;
        console.log('BATCH_LINKED', b2.id);
      }
    } catch (e) { console.log('BATCH_LINK_FALLBACK', e.message); }
    await go('/production');
    await sleep(1200);
    await go('/stock');
    await sleep(1200);
  }
  endOf('06-production-stock');

  // ================= CH 07 — defect flow =================
  stamp('07-defect-flow');
  {
    await go('/quality');
    await sleep(1200);
    await page.locator('button:has-text("New inspection")').first().click();
    await sleep(1200);
    await page.selectOption('#qc-refType', 'JOBCARD');
    await pickOption('qc-refId', jobcard.number, jobcard.number).catch(() => {});
    await sleep(400);
    await page.selectOption('#qc-result', 'FAIL');
    await page.fill('#qc-inspector', 'QC Cell — Ravi');
    await page.fill('#qc-remarks', 'Hole position out of tolerance on 4 pieces — rework required.');
    await page.locator('button[type="submit"], button:has-text("Save")').last().click();
    await sleep(2200);
    const qcs = await api(DEMO.admin.token, 'GET', `/api/quality?pageSize=10`);
    const fail = (qcs.items || []).find((q) => q.refType === 'JOBCARD' && q.result === 'FAIL');
    if (!fail) throw new Error('FAIL inspection not saved');
    timeline.setup.failQcId = fail.id;
    try { await api(DEMO.admin.token, 'POST', `/api/jobcards/${jobcard.id}/reopen`, { reason: 'Quality FAIL — rework' }); } catch {}
    await sleep(800);
    await go(`/jobcards/${jobcard.id}`);
    await sleep(1200);
    // re-inspection closes the FAIL record (completion needs all checks PASS)
    await go('/quality');
    await page.locator('button:has-text("New inspection")').first().click();
    await sleep(1000);
    await page.selectOption('#qc-refType', 'JOBCARD');
    await pickOption('qc-refId', jobcard.number, jobcard.number).catch(() => {});
    await page.selectOption('#qc-result', 'PASS');
    await page.fill('#qc-inspector', 'QC Cell — Ravi');
    await page.fill('#qc-remarks', 'Rework verified — all dimensions within tolerance.');
    await page.locator('button[type="submit"], button:has-text("Save")').last().click();
    await sleep(2200);
    try {
      await api(DEMO.admin.token, 'PUT', `/api/quality/${fail.id}`, {
        result: 'PASS',
        remarks: 'Rework done — hole position corrected and re-measured (was: out of tolerance on 4 pieces).',
        inspectorName: 'QC Cell — Ravi',
      });
    } catch (e) { console.log('QC_CLOSE_SKIP', e.message); }
    const qcs2 = await api(DEMO.admin.token, 'GET', '/api/quality?pageSize=20');
    const pass = (qcs2.items || []).find((q) => q.refType === 'JOBCARD' && q.result === 'PASS');
    timeline.setup.passQcId = (pass || fail).id;
    console.log('QUALITY', fail.id, (pass || fail).id);
  }
  endOf('07-defect-flow');

  // ================= CH 08 — jobwork / customer material (NEW) =================
  stamp('08-jobwork');
  {
    // customer brings their own material — inward entry
    await go('/customer-material');
    await sleep(1200);
    await page.locator('button:has-text("New"), button:has-text("Record"), button:has-text("Add")').first().click();
    await sleep(1200);
    await pickOption('cm-customer', 'Sample Customer', 'Sample Customer').catch(() => {});
    await page.fill('#cm-desc', 'Customer-supplied MS rounds — heat H-4421').catch(() => {});
    await page.locator('#cm-qty, input[id*="qty" i]').first().fill('120').catch(() => {});
    await page.locator('#cm-uom, input[id*="uom" i]').first().fill('PCS').catch(() => {});
    await page.locator('#cm-weight, input[id*="weight" i]').first().fill('340').catch(() => {});
    await page.locator('button[type="submit"], button:has-text("Save")').first().click();
    await sleep(2400);
    const lots = await api(DEMO.admin.token, 'GET', '/api/customer-material?pageSize=5');
    const lot = (lots.items || [])[0] || null;
    if (!lot) throw new Error('customer material lot not created');
    timeline.setup.customerLotId = lot.id;
    console.log('LOT', lot.id);
    // jobwork challan to the jobwork vendor with the customer-owned material
    // (owner type is a pill toggle, not a select)
    await go('/jobwork/new');
    await pickOption('jw-partyId', 'XYZ Traders', 'XYZ Traders').catch((e) => console.log('JW_PARTY_SKIP', e.message.split('\n')[0]));
    await jsClick('Customer Material').catch((e) => console.log('JW_TOGGLE_SKIP', e.message.split('\n')[0]));
    await sleep(900);
    await pickOption('jw-customerMaterialLotId', 'MS rounds', 'MS rounds').catch((e) => console.log('JW_LOT_SKIP', e.message.split('\n')[0]));
    // the toggle re-renders the grid — the form starts with one line already
    await sleep(500);
    const jwDesc = page.locator('[aria-label="Line 1 description"]');
    await jwDesc.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    await jwDesc.fill('Turn and deburr customer rounds');
    await page.locator('[aria-label="Line 1 quantity"]').fill('120').catch(() => {});
    await page.locator('button[type="submit"]').first().click();
    await sleep(2600);
    const jws = await api(DEMO.admin.token, 'GET', '/api/jobwork?pageSize=5');
    const jw = (jws.items || [])[0] || null;
    if (!jw) throw new Error('jobwork challan not created');
    timeline.setup.jobworkId = jw.id;
    console.log('JOBWORK', jw.id);
    // receive everything back
    await go('/jobwork');
    await sleep(1300);
    const rowBtn = page.locator('button:has-text("Receive")').first();
    await rowBtn.click({ timeout: 15000 }).catch(() => { console.log('JW_RECEIVE_UI_SKIP'); });
    await sleep(1400);
    const dlg = page.locator('[role="dialog"][aria-modal="true"]');
    if (await dlg.count()) {
      await dlg.locator('[aria-label="Line 1 — quantity received now"]').fill('120').catch(() => {});
      await dlg.locator('button:has-text("Receive")').last().click();
      await sleep(2000);
    }
    const jwNow = await api(DEMO.admin.token, 'GET', `/api/jobwork/${jw.id}`);
    if (jwNow.status !== 'RECEIVED') {
      const lines = (jwNow.lines || []).map((l) => ({
        id: l.id, qtyReceived: Number(l.qtySent), qtyRejected: 0,
        weightReceived: l.weightSent || undefined,
      }));
      await api(DEMO.admin.token, 'POST', `/api/jobwork/${jw.id}/receive`, { lines });
    }
    console.log('JOBWORK_RECEIVED', jw.id);
    await go('/customer-material');
    await sleep(1400);
  }
  endOf('08-jobwork');

  // ================= CH 09 — vendor chain =================
  stamp('09-vendor-flow');
  let vwo = null; let po = null; let grn = null;
  {
    await switchUser(DEMO.pe.token, DEMO.pe.user);
    await go('/vendor-work-orders/new');
    await pickOption('partyId', 'XYZ Traders', 'XYZ Traders').catch(() => {});
    await page.fill('#expectedReturnDate', '2026-12-12').catch(() => {});
    await page.fill('#scopeDescription', 'Machine 50 bracket castings per DWG-919; deburr and pack.').catch(() => {});
    await page.locator('[aria-label="Line 1 description"]').first().fill('Bracket casting machining').catch(() => {});
    await page.locator('[aria-label="Line 1 quantity"]').fill('50').catch(() => {});
    await page.locator('[aria-label="Line 1 rate"]').fill('150').catch(() => {});
    await page.locator('button[type="submit"]').first().click();
    await sleep(2600);
    const vwos = await api(DEMO.pe.token, 'GET', '/api/vendor-work-orders?pageSize=5');
    vwo = (vwos.items || [])[0] || null;
    if (!vwo) throw new Error('VWO not created');
    timeline.setup.vwoId = vwo.id;
    try { await api(DEMO.pe.token, 'POST', `/api/vendor-work-orders/${vwo.id}/send`, {}); } catch {}
    await go(`/vendor-work-orders/${vwo.id}`);
    await sleep(1300);
    await jsClick('Send to Vendor').catch(() => {});
    await sleep(1200);
    // PO from the priced VWO, approved by admin (maker-checker)
    await jsClick('Raise Purchase Order').catch(async () => {
      await api(DEMO.pe.token, 'POST', '/api/purchase-orders', {
        date: new Date().toISOString().slice(0, 10), partyId: vwo.partyId,
        lines: [{ itemId: timeline.setup.vendorItemId, description: 'Bracket machining service', qty: 50, rate: 150, gstRate: 18 }],
      });
    });
    await sleep(2200);
    const pos = await api(DEMO.admin.token, 'GET', '/api/purchase-orders?pageSize=5');
    po = (pos.items || []).find((p) => p.status === 'PENDING_APPROVAL') || (pos.items || [])[0] || null;
    if (!po) throw new Error('PO not created');
    timeline.setup.poId = po.id;
    console.log('VWO', vwo.id, 'PO', po.id);
    await switchUser(DEMO.admin.token, DEMO.admin.user);
    await go(`/purchase-orders/${po.id}`);
    await sleep(1300);
    await jsClick('Approve').catch(() => {});
    try { await api(DEMO.admin.token, 'POST', `/api/purchase-orders/${po.id}/approve`, {}); } catch {}
    await sleep(1400);
    // GRN books the receipt (posts stock, syncs the VWO)
    await switchUser(DEMO.pe.token, DEMO.pe.user);
    await go('/grns/new');
    await pickOption('poId', po.number, po.number).catch(() => {});
    await sleep(1500);
    await page.fill('#vehicleNo', 'MH12FL4401').catch(() => {});
    await page.locator('button[type="submit"], button:has-text("Save")').first().click();
    await sleep(2400);
    const grns = await api(DEMO.pe.token, 'GET', '/api/grns?pageSize=5');
    grn = (grns.items || [])[0] || null;
    if (!grn) {
      grn = await api(DEMO.pe.token, 'POST', '/api/grns', {
        date: new Date().toISOString().slice(0, 10), poId: po.id, partyId: vwo.partyId,
        vehicleNo: 'MH12FL4401',
        lines: [{ itemId: timeline.setup.vendorItemId, description: 'Bracket machining service', qty: 50, qtyAccepted: 50, qtyRejected: 0 }],
      });
    }
    timeline.setup.grnId = grn.id;
    console.log('GRN', grn.id);
    await go(`/grns/${grn.id}`);
    await sleep(1300);
    // purchase return: 5 pieces came back damaged
    let pr = null;
    try {
      const grnFull = await api(DEMO.admin.token, 'GET', `/api/grns/${grn.id}`);
      const gl = (grnFull.lines || [])[0] || {};
      pr = await api(DEMO.admin.token, 'POST', '/api/purchase-returns', {
        date: new Date().toISOString().slice(0, 10), grnId: grn.id, poId: po.id, partyId: vwo.partyId,
        reason: '5 pieces damaged in transit — returned to vendor',
        lines: [{ grnLineId: gl.id, ...(gl.itemId ? { itemId: gl.itemId } : {}), description: gl.description || 'Bracket machining service', qty: 5, rate: 150, gstRate: 18 }],
      });
    } catch (e) { console.log('PR_FALLBACK', e.message); }
    if (pr) {
      timeline.setup.purchaseReturnId = pr.id;
      try { await api(DEMO.admin.token, 'POST', `/api/purchase-returns/${pr.id}/process`, {}); } catch {}
    }
    await go('/purchase-returns');
    await sleep(1300);
    console.log('VWO', vwo.id, 'PO', po.id, 'GRN', grn.id, 'PR', pr?.id || '-');
    // a second approved order stays open so the vendor can acknowledge it
    try {
      const po2 = await api(DEMO.pe.token, 'POST', '/api/purchase-orders', {
        date: new Date().toISOString().slice(0, 10), partyId: vwo.partyId,
        lines: [{ itemId: timeline.setup.vendorItemId, description: 'Deburring consumables', qty: 20, rate: 40, gstRate: 18 }],
      });
      await api(DEMO.admin.token, 'POST', `/api/purchase-orders/${po2.id}/approve`, {});
      timeline.setup.openPoId = po2.id;
      console.log('PO2', po2.id);
    } catch (e) { console.log('PO2_SKIP', e.message); }
  }
  endOf('09-vendor-flow');

  // ================= CH 10 — dispatch + invoice + EWB =================
  stamp('10-dispatch-invoice');
  let invoice = null; let dispatch = null;
  {
    await switchUser(DEMO.admin.token, DEMO.admin.user);
    await go('/invoices/new');
    await pickOption('invoice-party', 'Sample Customer Pvt Ltd', 'Sample Customer Pvt Ltd').catch(() => {});
    const invHasRow = await page.locator('tbody tr button[aria-haspopup="listbox"]').first().isVisible().catch(() => false);
    if (!invHasRow) await jsClick('Add line');
    const invTrigger = page.locator('tbody tr').first().locator('button[aria-haspopup="listbox"]').first();
    await invTrigger.click({ timeout: 15000 });
    await sleep(500);
    await page.getByRole('combobox', { name: /filter/i }).last().fill('Machined Bracket Assembly');
    await sleep(1200);
    await page.getByRole('option').filter({ hasText: 'Machined Bracket Assembly' }).first().click();
    await sleep(500);
    await page.getByLabel('Line 1 quantity').fill('50');
    await page.getByLabel('Line 1 rate').last().fill('950');
    await page.locator('button[type="submit"], button:has-text("Save")').first().click();
    await sleep(2600);
    const invs = await api(DEMO.admin.token, 'GET', '/api/invoices?pageSize=50');
    invoice = (invs.items || []).find((i) => i.partyId === customerPartyId && !i.quotationId && i.id !== quoteInvoice?.id)
      || (invs.items || [])[0] || null;
    if (!invoice) throw new Error('invoice not created');
    timeline.setup.invoiceId = invoice.id;
    timeline.setup.invoicePartyId = invoice.partyId;
    console.log('INVOICE', invoice.id, invoice.number, 'party', invoice.partyId);
    // dispatch against it
    await go('/dispatch/new');
    await pickOption('partyId', 'Sample Customer', 'Sample Customer').catch(() => {});
    await pickOption('invoiceId', invoice.number, invoice.number).catch(() => {});
    await page.fill('#vehicleNo', 'MH14CG2205').catch(() => {});
    await page.fill('#driverName', 'Salim Shaikh').catch(() => {});
    await page.fill('#driverPhone', '9822011223').catch(() => {});
    const qtyInput = page.locator('input[aria-label*="quantity" i], input[name*="qty" i]').last();
    await qtyInput.fill('50').catch(() => {});
    await page.locator('button[type="submit"], button:has-text("Save")').first().click();
    await sleep(2600);
    const ds = await api(DEMO.admin.token, 'GET', '/api/dispatch?pageSize=5');
    dispatch = (ds.items || [])[0] || null;
    if (!dispatch) {
      dispatch = await api(DEMO.admin.token, 'POST', '/api/dispatch', {
        date: new Date().toISOString().slice(0, 10), partyId: invoice.partyId, invoiceId: invoice.id,
        vehicleNo: 'MH14CG2205', driverName: 'Salim Shaikh', driverPhone: '9822011223',
        lines: [{ itemId: timeline.setup.finishedItemId, qty: 50 }],
      });
    }
    timeline.setup.dispatchId = dispatch.id;
    timeline.setup.dispatchNumber = dispatch.number;
    try { await api(DEMO.admin.token, 'POST', `/api/dispatch/${dispatch.id}/status/DISPATCHED`, {}); } catch {}
    console.log('DISPATCH', dispatch.number, 'INVOICE', invoice.number);
    // e-way bill derivation + JSON download
    await go('/dispatch');
    await sleep(1000);
    await page.locator('button:has-text("EWB")').first().click().catch(() => {});
    await sleep(1800);
    await page.keyboard.press('Escape');
    await sleep(600);
  }
  endOf('10-dispatch-invoice');

  // ================= CH 11 — sales return + expense (NEW) =================
  stamp('11-sales-return-expense');
  {
    // 5 pieces come back damaged from the customer
    await go('/sales-returns/new');
    await pickOption('return-invoice', invoice.number, invoice.number).catch(() => {});
    await sleep(1200);
    await page.fill('#return-reason', '5 pieces damaged in transit — customer returned lot').catch(() => {});
    await page.fill('#return-challan-no', 'SRC-1001').catch(() => {});
    const srQty = page.locator('input[placeholder="Qty"], input[type="number"][min]:below(input[placeholder="Rate"])').first();
    await srQty.fill('5').catch(() => {});
    await page.locator('button[type="submit"], button:has-text("Save")').first().click();
    await sleep(2600);
    let sr = null;
    try {
      const invFull = await api(DEMO.admin.token, 'GET', `/api/invoices/${invoice.id}`);
      const invLine = (invFull.lines || [])[0] || {};
      const srs = await api(DEMO.admin.token, 'GET', '/api/sales-returns?pageSize=5');
      sr = (srs.items || [])[0] || null;
      if (!sr) {
        sr = await api(DEMO.admin.token, 'POST', '/api/sales-returns', {
          invoiceId: invoice.id,
          date: new Date().toISOString().slice(0, 10),
          reason: '5 pieces damaged in transit — customer returned lot',
          lines: [{
            invoiceLineId: invLine.id, itemId: invLine.itemId ?? timeline.setup.finishedItemId,
            description: invLine.description || 'Machined Bracket Assembly',
            qty: 5, rate: Number(invLine.rate || 950), gstRate: Number(invLine.gstRate ?? 18),
          }],
        }, 201);
      }
    } catch (e) { console.log('SR_FALLBACK', e.message); }
    if (!sr) throw new Error('sales return not created');
    timeline.setup.salesReturnId = sr.id;
    try { await api(DEMO.admin.token, 'POST', `/api/sales-returns/${sr.id}/approve`, {}); } catch {}
    try { await api(DEMO.admin.token, 'POST', `/api/sales-returns/${sr.id}/process`, {}); } catch {}
    console.log('SALES_RETURN', sr.id);
    await go('/sales-returns');
    await sleep(1400);
    // the shop books a recurring expense
    await go('/expenses');
    await sleep(1200);
    await page.locator('button:has-text("New"), button:has-text("Add")').first().click();
    await sleep(1200);
    await page.selectOption('#category', 'Utility').catch(() => {});
    await page.fill('#description', 'CNC hall power bill — November').catch(() => {});
    await page.fill('#amount', '18500').catch(() => {});
    await page.locator('button[type="submit"], button:has-text("Save")').first().click();
    await sleep(2200);
    const exs = await api(DEMO.admin.token, 'GET', '/api/expenses?pageSize=5');
    const ex = (exs.items || [])[0] || null;
    timeline.setup.expenseId = ex?.id || null;
    console.log('EXPENSE', ex?.id || '-');
  }
  endOf('11-sales-return-expense');

  // ================= CH 12 — vendor portal =================
  stamp('12-vendor-portal');
  {
    await page.evaluate(() => { localStorage.clear(); });
    await uiLogin(AUTH.vendor.email, AUTH.vendor.password);
    await go('/vendor-portal');
    await sleep(2000);
    await page.waitForSelector('[data-testid="vendor-scorecard"]', { timeout: 15000 }).catch(() => {});
    const ack = page.locator('button:has-text("Acknowledge")').first();
    await ack.click({ timeout: 15000 }).catch(() => { console.log('ACK_SKIP'); });
    try {
      const vpos = await api(DEMO.vendorToken, 'GET', '/api/vendor-portal/purchase-orders');
      const open = (vpos.items || vpos).find((x) => x.status === 'APPROVED' && !x.acknowledgedAt);
      if (open) await api(DEMO.vendorToken, 'POST', `/api/vendor-portal/purchase-orders/${open.id}/acknowledge`, { note: 'Received — scheduling machining slot.' });
      console.log('ACK', open ? open.id : 'none-open');
    } catch (e) { console.log('ACK_API_SKIP', e.message); }
    await sleep(2000);
    const sum = await api(DEMO.vendorToken, 'GET', '/api/vendor-portal/summary');
    console.log('VENDOR_SUMMARY', JSON.stringify(sum));
    timeline.setup.vendorSummary = sum;
  }
  endOf('12-vendor-portal');

  // ================= CH 13 — complete + reports =================
  stamp('13-complete-reports');
  {
    await switchUser(DEMO.admin.token, DEMO.admin.user);
    await go(`/jobcards/${jobcard.id}`);
    await sleep(1400);
    await jsClick('Complete').catch(() => {});
    await sleep(900);
    await page.locator('button:has-text("Confirm"), button:has-text("Complete")').last().click().catch(() => {});
    await sleep(2200);
    try {
      const jcNow = await api(DEMO.admin.token, 'GET', `/api/jobcards/${jobcard.id}`);
      if (jcNow.status !== 'COMPLETED') await api(DEMO.admin.token, 'POST', `/api/jobcards/${jobcard.id}/complete`, {});
    } catch (e) { console.log('JC_COMPLETE_SKIP', e.message); }
    const jc = await api(DEMO.admin.token, 'GET', `/api/jobcards/${jobcard.id}`);
    console.log('FINAL_JOBARD_STATUS', jc.status);
    timeline.setup.finalStatus = jc.status;
    await go('/gst-returns');
    await sleep(2000);
    await go('/emails');
    await sleep(2000);
    await go('/dashboard');
    await sleep(1600);
    await go('/');
    await sleep(1600);
    await go(`/jobcards/${jobcard.id}`);
    await sleep(1600);
  }
  endOf('13-complete-reports');

  await ctx.close();
  await browser.close();

  const files = fs.readdirSync(VIDEO_DIR).filter((f) => f.endsWith('.webm'))
    .map((f) => ({ f, t: fs.statSync(path.join(VIDEO_DIR, f)).mtimeMs }))
    .sort((a, b) => a.t - b.t);
  const latest = files[files.length - 1];
  timeline.baseVideo = latest ? path.join(VIDEO_DIR, latest.f) : null;
  timeline.totalMs = Date.now() - started;
  fs.writeFileSync(path.join(ROOT, 'full-timeline.json'), JSON.stringify(timeline, null, 2));
  fs.writeFileSync(path.join(ROOT, 'full-setup.json'), JSON.stringify(timeline.setup, null, 2));
  console.log('VIDEO_PATH', timeline.baseVideo);
  console.log('TOTAL_MS', timeline.totalMs);
}

// expect(modal).toBeHidden, for the recorder context (no @playwright/test here)
async function expect2Hidden(locator) {
  for (let i = 0; i < 30; i++) {
    if (!(await locator.isVisible().catch(() => false))) return;
    await sleep(300);
  }
  console.log('WARN: modal still visible after wait');
}

main().catch((e) => {
  console.error('FATAL', e);
  try {
    fs.writeFileSync(path.join(ROOT, 'full-timeline.json'), JSON.stringify(timeline, null, 2));
    fs.writeFileSync(path.join(ROOT, 'full-setup.json'), JSON.stringify(timeline.setup, null, 2));
  } catch {}
  process.exit(1);
});
