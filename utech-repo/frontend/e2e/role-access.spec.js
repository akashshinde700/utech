import { test, expect } from '@playwright/test';

const PASSWORD = 'RoleDemo@1234';
const stamp = Date.now();
const FABRICATION_ROLE_NAV = [
  'My Projects', 'My Tasks', 'My Drawing Assignments',
  'Task Progress', 'Process Master', 'Vendor Work Orders',
];
const SUPERADMIN_NAV = [
  'Overview',
  'Customer Quotations', 'Vendor Quotations', 'Customers', 'Vendors', 'Jobcards',
  'Assignments', 'Machines', 'Metal Calculator',
  'My Tasks', 'Task Progress', 'Process Master',
  'Invoices', 'Returns', 'Dispatch',
  'Items', 'BOMs', 'Production Plan', 'Production Batches', 'Shifts',
  'Purchase Orders', 'Reorder Suggestions', 'GRN (Stock In)', 'Purchase Returns', 'Back Orders',
  'Customer Material', 'Vendor Dispatch (Jobwork)', 'Vendor Work Orders',
  'Stock Overview & Ledger',
  'Reports', 'Receivables Ageing', 'GST Filing', 'Sales Analytics', 'Production Analytics',
  'Inventory Analytics', 'Inventory ABC / EOQ',
  'Users', 'Email Outbox', 'Roles', 'Departments', 'Department Roles', 'Projects', 'Expenses',
];
const ADMIN_NAV = SUPERADMIN_NAV.filter((label) => label !== 'Roles');
const MANAGER_NAV = SUPERADMIN_NAV.filter((label) => ![
  'Assignments', 'Users', 'Email Outbox', 'Roles', 'Departments', 'Department Roles',
].includes(label));
const PLANT_HEAD_NAV = SUPERADMIN_NAV.filter((label) => !['My Tasks', 'Task Progress'].includes(label));

const PERSONAS = [
  { key: 'superadmin', role: 'SUPERADMIN', email: 'admin@utech.local', password: 'Admin@123', name: 'System Admin', links: SUPERADMIN_NAV },
  { key: 'admin', role: 'Admin', name: 'ERP Admin', links: ADMIN_NAV, forbidden: ['GET /api/roles'] },
  { key: 'manager', role: 'MANAGER', name: 'Operations Manager', links: MANAGER_NAV, forbidden: ['GET /api/users'] },
  { key: 'plant-head', role: 'Plant Head', name: 'Plant Head', links: PLANT_HEAD_NAV, readOnly: true },
  { key: 'project-engineer', role: 'Project Engineer', name: 'Project Engineer', links: [
    'My Projects', 'My Drawing Assignments', 'Vendor Work Orders', 'Purchase Orders', 'GRN (Stock In)',
  ], forbidden: ['POST /api/tasks'] },
  { key: 'department-head', role: 'Department Head', name: 'Department Head', links: [
    ...FABRICATION_ROLE_NAV, 'Purchase Orders', 'GRN (Stock In)',
  ] },
  { key: 'supervisor', role: 'Supervisor', name: 'Supervisor', links: FABRICATION_ROLE_NAV, forbidden: ['POST /api/vendor-work-orders'] },
  { key: 'team-leader', role: 'Team Leader', name: 'Team Leader', links: FABRICATION_ROLE_NAV, forbidden: ['POST /api/vendor-work-orders'] },
  { key: 'operator', role: 'OPERATOR', name: 'Fabrication Operator', links: [
    'My Projects', 'My Tasks', 'My Drawing Assignments',
  ], forbidden: ['POST /api/tasks'] },
  { key: 'vendor', role: 'VENDOR', email: 'vendor@utech.local', password: 'Vendor@123', name: 'XYZ Traders (Vendor)', links: ['Vendor Portal'], forbidden: ['GET /api/users'] },
];

async function readApi(page, token, url) {
  const response = await page.request.get(url, { headers: { Authorization: `Bearer ${token}` } });
  return { status: response.status(), body: await response.text() };
}

async function expandNavigation(page) {
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  const buttons = nav.locator('button[aria-expanded]');
  for (let i = 0; i < await buttons.count(); i += 1) {
    const button = buttons.nth(i);
    if (await button.getAttribute('aria-expanded') !== 'true') {
      await button.click();
      await expect(button).toHaveAttribute('aria-expanded', 'true');
    }
  }
  return nav;
}

async function visibleLinks(nav) {
  return (await nav.getByRole('link').allTextContents())
    .map((text) => text.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .sort();
}

async function visibleLogin(page, persona) {
  await page.goto('/login');
  await page.locator('#login-email').fill(persona.email);
  await page.locator('#login-password').fill(persona.password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(persona.key === 'vendor' ? /\/vendor-portal$/ : /\/$/);
  await expect(page.getByRole('button', { name: 'Account menu' })).toContainText(persona.name);
  const token = await page.evaluate(() => localStorage.getItem('utech.token'));
  expect(token, `visible login for ${persona.role} stores a session`).toBeTruthy();
  return token;
}

test.describe('Role-scoped login and navigation matrix', () => {
  test.setTimeout(60000);
  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    const login = await page.request.post('/api/auth/login', {
      data: { email: 'admin@utech.local', password: 'Admin@123' },
    });
    expect(login.ok()).toBeTruthy();
    const adminToken = (await login.json()).token;
    const headers = { Authorization: `Bearer ${adminToken}` };
    const [rolesResponse, departmentsResponse] = await Promise.all([
      page.request.get('/api/roles?pageSize=100', { headers }),
      page.request.get('/api/departments?pageSize=100', { headers }),
    ]);
    expect(rolesResponse.ok()).toBeTruthy();
    expect(departmentsResponse.ok()).toBeTruthy();
    const rolesBody = await rolesResponse.json();
    const departmentsBody = await departmentsResponse.json();
    const roles = rolesBody.items || rolesBody;
    const departments = departmentsBody.items || departmentsBody;
    const fabrication = departments.find((department) => department.name === 'Fabrication');
    expect(fabrication, 'seeded Fabrication department').toBeTruthy();

    for (const persona of PERSONAS.filter((entry) => !['superadmin', 'vendor'].includes(entry.key))) {
      const role = roles.find((entry) => entry.name === persona.role);
      expect(role, `seeded role ${persona.role}`).toBeTruthy();
      const created = await page.request.post('/api/users', {
        headers,
        data: {
          name: `${persona.name} ${stamp}`,
          email: `${persona.key}.${stamp}@demo.utech`,
          password: PASSWORD,
          roleId: role.id,
          ...(role.requiresDepartment ? { departmentId: fabrication.id } : {}),
        },
      });
      const body = await created.text();
      expect(created.status(), `create ${persona.role} demo user: ${body}`).toBe(201);
      const user = JSON.parse(body);
      persona.email = user.email;
      persona.name = user.name;
      persona.password = PASSWORD;
    }

    // Give the seeded vendor a real approved order to acknowledge, and create
    // a second vendor's order to prove the portal is scoped to the login's party.
    const vendorLoginResponse = await page.request.post('/api/auth/login', {
      data: { email: 'vendor@utech.local', password: 'Vendor@123' },
    });
    expect(vendorLoginResponse.ok(), 'seeded vendor login').toBeTruthy();
    const vendorToken = (await vendorLoginResponse.json()).token;
    const vendorMeResponse = await page.request.get('/api/auth/me', {
      headers: { Authorization: `Bearer ${vendorToken}` },
    });
    expect(vendorMeResponse.ok()).toBeTruthy();
    const vendorMeBody = await vendorMeResponse.json();
    const vendorPartyId = (vendorMeBody.user || vendorMeBody).partyId;
    expect(vendorPartyId, 'vendor login is bound to a party').toBeTruthy();

    const foreignPartyResponse = await page.request.post('/api/parties', {
      headers,
      data: { name: `E2E Other Vendor ${stamp}`, type: 'VENDOR' },
    });
    const foreignPartyText = await foreignPartyResponse.text();
    expect(foreignPartyResponse.status(), `create comparison vendor: ${foreignPartyText}`).toBe(201);
    const foreignVendor = JSON.parse(foreignPartyText);

    async function createApprovedOrder(partyId, description) {
      const created = await page.request.post('/api/purchase-orders', {
        headers,
        data: {
          date: new Date().toISOString().slice(0, 10),
          partyId,
          lines: [{ description, qty: 1, rate: 100, gstRate: 0 }],
        },
      });
      const body = await created.text();
      expect(created.status(), `create vendor portal PO: ${body}`).toBe(201);
      const order = JSON.parse(body);
      const approved = await page.request.post(`/api/purchase-orders/${order.id}/approve`, { headers, data: {} });
      expect(approved.ok(), `approve vendor portal PO ${order.number}`).toBeTruthy();
      return order;
    }

    const portalOrder = await createApprovedOrder(vendorPartyId, `Portal acknowledgment ${stamp}`);
    const foreignOrder = await createApprovedOrder(foreignVendor.id, `Other vendor order ${stamp}`);
    const vendorPersona = PERSONAS.find((entry) => entry.key === 'vendor');
    vendorPersona.portalOrder = { id: portalOrder.id, number: portalOrder.number };
    vendorPersona.foreignOrder = { id: foreignOrder.id, number: foreignOrder.number };
    await page.close();
  });

  for (const persona of PERSONAS) {
    test(`${persona.role} signs in visibly and sees only its permitted workspace`, async ({ page }) => {
      const token = await visibleLogin(page, persona);
      const nav = await expandNavigation(page);
      expect(await visibleLinks(nav), `${persona.role} navigation`).toEqual(persona.links.slice().sort());

      for (const denied of persona.forbidden || []) {
        const [method, url] = denied.split(' ');
        const response = await page.request.fetch(url, {
          method,
          headers: { Authorization: `Bearer ${token}` },
          ...(method === 'POST' ? { data: {} } : {}),
        });
        expect(response.status(), `${persona.role} must not use ${denied}`).toBe(403);
      }

      if (persona.readOnly) {
        const items = await readApi(page, token, '/api/items?pageSize=1');
        expect(items.status, 'Plant Head can read operational data').toBe(200);
        const createAttempt = await page.request.post('/api/items', {
          headers: { Authorization: `Bearer ${token}` },
          data: {},
        });
        expect(createAttempt.status(), 'Plant Head is an overview/read-only role').toBe(403);
      }

      if (['supervisor', 'team-leader'].includes(persona.key)) {
        const taskProbe = await page.request.post('/api/tasks', {
          headers: { Authorization: `Bearer ${token}` },
          data: {},
        });
        expect(taskProbe.status(), `${persona.role} has department-scoped task-create access; empty input is rejected by validation`).toBe(400);
      }

      if (persona.key === 'vendor') {
        await nav.getByRole('link', { name: 'Vendor Portal', exact: true }).click();
        await expect(page.getByRole('heading', { name: 'Vendor Portal' })).toBeVisible();
        await expect(page.getByTestId('vendor-scorecard')).toBeVisible({ timeout: 15000 });
        await expect(page.getByRole('alert')).toHaveCount(0);

        const summaryBefore = await readApi(page, token, '/api/vendor-portal/summary');
        expect(summaryBefore.status, 'vendor sees its own portal summary').toBe(200);
        const summaryBeforeBody = JSON.parse(summaryBefore.body);
        const ownOrdersResponse = await page.request.get('/api/vendor-portal/purchase-orders', {
          headers: { Authorization: `Bearer ${token}` },
        });
        expect(ownOrdersResponse.ok()).toBeTruthy();
        const ownOrdersBody = await ownOrdersResponse.json();
        const ownOrders = ownOrdersBody.items || ownOrdersBody;
        expect(ownOrders.some((order) => order.id === persona.portalOrder.id), 'own approved order is visible').toBe(true);
        expect(ownOrders.some((order) => order.id === persona.foreignOrder.id), 'another vendor order is not leaked').toBe(false);

        const row = page.getByRole('row').filter({ hasText: persona.portalOrder.number });
        await expect(row).toContainText('APPROVED');
        await row.getByRole('button', { name: 'Acknowledge' }).click();
        await expect(row.getByRole('button', { name: 'Acknowledge' })).toHaveCount(0);
        const ownOrdersAfterResponse = await page.request.get('/api/vendor-portal/purchase-orders', {
          headers: { Authorization: `Bearer ${token}` },
        });
        const ownOrdersAfterBody = await ownOrdersAfterResponse.json();
        const acknowledged = (ownOrdersAfterBody.items || ownOrdersAfterBody)
          .find((order) => order.id === persona.portalOrder.id);
        expect(acknowledged?.acknowledgedAt, 'vendor acknowledgment is persisted').toBeTruthy();
        const summaryAfter = await readApi(page, token, '/api/vendor-portal/summary');
        expect(JSON.parse(summaryAfter.body).awaitingAcknowledgment)
          .toBe(summaryBeforeBody.awaitingAcknowledgment - 1);

        const foreignAck = await page.request.post(
          `/api/vendor-portal/purchase-orders/${persona.foreignOrder.id}/acknowledge`,
          { headers: { Authorization: `Bearer ${token}` }, data: {} },
        );
        expect(foreignAck.status(), 'vendor cannot act on another vendor order').toBe(404);
      }
    });
  }
});
