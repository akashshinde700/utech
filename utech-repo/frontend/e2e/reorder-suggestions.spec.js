import { test, expect } from '@playwright/test';

// One critical journey from the skills research: set up the prerequisites
// through the API, then drive ONLY the reorder → draft PO decision through the
// browser. Stable role/label selectors, state-based waits, no fixed sleeps.
test.beforeAll(() => {
  if (process.env.E2E_USE_DEMO !== '1' && process.env.E2E_CONFIRM_DISPOSABLE !== '1') {
    throw new Error('Workflow tests modify data. Use npm run test:e2e or set E2E_CONFIRM_DISPOSABLE=1 for a disposable external environment.');
  }
});

test.setTimeout(90_000);

async function login(page) {
  await page.goto('/login');
  await page.locator('#login-email').fill('admin@utech.local');
  await page.locator('#login-password').fill('Admin@123');
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/$/);
  return page.evaluate(() => localStorage.getItem('utech.token'));
}

async function api(page, token, method, url, data, expected = 200) {
  const response = await page.request.fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}` },
    ...(data === undefined ? {} : { data }),
  });
  const text = await response.text();
  expect(response.status(), `${method} ${url}: ${text}`).toBe(expected);
  return text ? JSON.parse(text) : null;
}

test('store: low stock becomes one draft purchase order without touching stock', async ({ page }) => {
  const token = await login(page);
  const suffix = Date.now();
  const vendor = await api(page, token, 'POST', '/api/parties', {
    name: `Reorder Vendor ${suffix}`, type: 'VENDOR',
  }, 201);
  const item = await api(page, token, 'POST', '/api/items', {
    name: `Reorder Material ${suffix}`, type: 'RAW_MATERIAL',
    openingStock: 2, minStock: 20, purchaseRate: 75, saleRate: 100, gstRate: 18,
  }, 201);

  await page.goto('/purchase-orders/suggestions');
  await expect(page.getByText(`Reorder Material ${suffix}`)).toBeVisible();
  // Suggestion comes from the item master because there is no GRN history yet.
  await expect(page.getByLabel(`Order quantity for Reorder Material ${suffix}`)).toHaveValue('38');
  await page.locator('#suggestion-vendor').selectOption(String(vendor.id));

  const [created] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/purchase-orders/suggestions/purchase-order') && r.request().method() === 'POST'),
    page.getByRole('button', { name: /Create draft PO/ }).click(),
  ]);
  expect(created.status()).toBe(201);
  const po = await created.json();
  await expect(page).toHaveURL(/\/purchase-orders\/\d+$/);

  const saved = await api(page, token, 'GET', `/api/purchase-orders/${po.id}`);
  expect(saved.status).toBe('PENDING_APPROVAL');
  expect(saved.lines.some((line) => line.itemId === item.id)).toBe(true);
  const after = await api(page, token, 'GET', `/api/items/${item.id}`);
  expect(Number(after.currentStock)).toBe(2); // a draft PO never books stock
});
