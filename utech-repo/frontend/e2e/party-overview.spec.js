import { test, expect } from '@playwright/test';

test('customer overview opens from the list and exports customer invoices', async ({ page }) => {
  await page.goto('/login');
  await page.locator('#login-email').fill('admin@utech.local');
  await page.locator('#login-password').fill('Admin@123');
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/$/);
  const token = await page.evaluate(() => localStorage.getItem('utech.token'));
  const name = `Overview customer ${Date.now()}`;
  const created = await page.request.post('/api/parties', { headers: { Authorization: `Bearer ${token}` }, data: { name, type: 'CUSTOMER', phone: '9876543210' } });
  expect(created.status()).toBe(201);
  const party = await created.json();
  await page.goto('/parties?type=CUSTOMER');
  const search = page.getByPlaceholder('Search name, GSTIN, phone…');
  await search.fill(name);
  await search.press('Enter');
  await page.getByRole('row').filter({ hasText: name }).click();
  await expect(page).toHaveURL(new RegExp(`/parties/${party.id}/overview$`));
  await expect(page.getByRole('heading', { name })).toBeVisible();
  await expect(page.getByText('9876543210')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Invoices' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Projects' })).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Invoices (.xlsx)' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe(`invoices-${party.id}.xlsx`);
});
