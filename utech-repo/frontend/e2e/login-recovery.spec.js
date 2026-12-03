import { test, expect } from '@playwright/test';

const initialPassword = 'Initial1234';
const recoveredPassword = 'Recovered5678';

async function json(response, label) {
  const body = await response.text();
  expect(response.ok(), `${label}: ${body}`).toBeTruthy();
  return body ? JSON.parse(body) : null;
}

test('self-service password recovery works in the disposable local demo', async ({ page }) => {
  const adminLogin = await json(await page.request.post('/api/auth/login', {
    data: { email: 'admin@utech.local', password: 'Admin@123' },
  }), 'admin login');
  const headers = { Authorization: `Bearer ${adminLogin.token}` };
  let createdUserId;

  try {
    const roleList = await json(await page.request.get('/api/roles?pageSize=100', { headers }), 'role list');
    const roles = roleList.items || roleList;
    const adminRole = roles.find((role) => role.name === 'SUPERADMIN');
    expect(adminRole).toBeTruthy();

    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const email = `recovery-${suffix}@demo.utech`;
    const created = await json(await page.request.post('/api/users', {
      headers,
      data: { name: 'Recovery Test User', email, password: initialPassword, roleId: adminRole.id },
    }), 'create recovery user');
    createdUserId = created.id;

    await page.goto('/login');
    await page.getByRole('button', { name: 'Forgot password?' }).click();
    await page.getByLabel('Email').fill(email);
    await page.getByRole('button', { name: 'Send reset code' }).click();
    await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
    const code = page.getByLabel('Reset code');
    await expect(code).toHaveValue(/^\d{6}$/);

    await page.getByLabel('New password', { exact: true }).fill(recoveredPassword);
    await page.getByLabel('Confirm new password').fill(recoveredPassword);
    await page.getByRole('button', { name: 'Reset password' }).click();
    await expect(page.getByRole('button', { name: 'Forgot password?' })).toBeVisible();

    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(recoveredPassword);
    await page.getByRole('button', { name: /Sign in/ }).click();
    await page.waitForURL('**/');
    await expect(page.locator('main')).toContainText(/Dashboard|Overview|Revenue|Jobcard/i);

    const rejectedOldPassword = await page.request.post('/api/auth/login', {
      data: { email, password: initialPassword },
    });
    expect(rejectedOldPassword.status()).toBe(401);
  } finally {
    if (createdUserId) {
      // First DELETE deactivates/revokes; second permanently removes this
      // isolated test account and nulls its audit/OTP references.
      await page.request.delete(`/api/users/${createdUserId}`, { headers });
      await page.request.delete(`/api/users/${createdUserId}`, { headers });
    }
  }
});
