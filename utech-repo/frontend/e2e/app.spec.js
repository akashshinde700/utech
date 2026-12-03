import { test, expect } from '@playwright/test';

async function pickFirstOption(page, selector) {
  await page.locator(selector).first().click();
  await page.locator('[role="listbox"] [role="option"]').first().click();
}

test('U-Tech Smart Manufacturing ERP — Full End-to-End Verification', async ({ page }) => {
  test.setTimeout(120000);

  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror (${page.url()}): ${e.message}`));
  page.on('response', (res) => {
    if (res.status() >= 400 && res.url().includes('/api/')) {
      errors.push(`API ${res.status()} ${res.request().method()} ${res.url()}`);
    }
  });

  // 1. Login & Dashboard
  await page.goto('/login', { waitUntil: 'networkidle' });
  await page.fill('input#login-email', 'admin@utech.local');
  await page.fill('input#login-password', 'Admin@123');
  await page.click('button[type="submit"]');
  await page.waitForURL('**/');
  await expect(page.locator('main')).toContainText(/Dashboard|Overview|Revenue|Jobcard/i);

  // 2. Visit every static module and create-form route from App.jsx. Dynamic
  // detail routes are exercised by the workflow specs that create real IDs.
  const routes = [
    '/',
    '/users', '/roles', '/departments', '/department-subcategories',
    '/assignments',
    '/parties', '/parties/new?type=CUSTOMER', '/parties/new?type=VENDOR',
    '/items', '/items/new', '/metal-calculator',
    '/machines', '/machines/new',
    '/quotations', '/quotations/new?type=CUSTOMER', '/quotations/new?type=VENDOR',
    '/invoices', '/invoices/new',
    '/jobcards', '/jobcards/new',
    '/tasks', '/my-tasks', '/processes',
    '/jobwork', '/jobwork/new',
    '/dispatch', '/dispatch/new',
    '/expenses',
    '/purchase-orders', '/purchase-orders/new', '/purchase-orders/suggestions',
    '/grns', '/grns/new',
    '/quality', '/projects',
    '/sales-returns', '/sales-returns/new',
    '/purchase-returns', '/purchase-returns/new',
    '/back-orders', '/back-orders/new',
    '/production', '/production/plan', '/production/batches', '/production/batches/new', '/production/shifts', '/shifts',
    '/boms', '/boms/new',
    '/customer-material', '/customer-material/new',
    '/vendor-work-orders', '/vendor-work-orders/new',
    '/stock',
    '/reports', '/receivables-aging', '/gst-returns', '/emails',
    '/analytics/sales', '/analytics/production', '/analytics/inventory', '/analytics/inventory-abc',
  ];

  for (const r of routes) {
    await page.goto(r);
    await expect(page.locator('main')).toBeVisible();
    await expect(page.getByText('Loading page', { exact: true })).toHaveCount(0, { timeout: 20000 });
    await expect(page.getByText('Page not found', { exact: true })).toHaveCount(0);
    await expect(page.getByText('This page could not be loaded', { exact: true })).toHaveCount(0);
  }

  // 3. Empty-line validation guards on Quotation, BackOrder, and BOM forms
  await page.goto('/quotations/new');
  await pickFirstOption(page, 'form button[aria-haspopup="listbox"]');
  await page.click('button[type="submit"]');
  expect(page.url()).toContain('/quotations/new');

  await page.goto('/back-orders/new');
  await pickFirstOption(page, '#bo-party');
  await page.click('button[type="submit"]');
  expect(page.url()).toContain('/back-orders/new');

  await page.goto('/boms/new');
  await page.fill('#bom-code', 'BOM-EMPTY-TEST');
  await page.fill('#bom-name', 'Empty BOM Guard Test');
  await page.click('button[type="submit"]');
  expect(page.url()).toContain('/boms/new');

  // 4. Create Quotation, Manual Invoice, and Purchase Order
  await page.goto('/quotations/new');
  await pickFirstOption(page, 'form button[aria-haspopup="listbox"]');
  await page.click('button:has-text("Add Item")');
  await page.fill('input[placeholder="Part name"]', 'CNC Turned Shaft');
  await page.click('button[type="submit"]');
  await page.waitForURL('**/quotations**');

  await page.goto('/invoices/new');
  await pickFirstOption(page, '#invoice-party');
  const invRowInputs = page.locator('table tbody tr').first().locator('input');
  await invRowInputs.nth(0).fill('Custom Precision Machining');
  await invRowInputs.nth(2).fill('2');
  await invRowInputs.nth(3).fill('1500');
  await page.click('button[type="submit"]');
  await page.waitForURL('**/invoices**');

  await page.goto('/purchase-orders/new');
  await pickFirstOption(page, '#partyId');
  await pickFirstOption(page, '#line-0-item');
  await page.fill('#line-0-qty', '5');
  await page.click('button[type="submit"]');
  await page.waitForURL('**/purchase-orders');

  expect(errors).toEqual([]);
});
