import { test, expect } from '@playwright/test';

// Unified PWA regression suite: content-driven tiers (not device names),
// tablet rotation, desktop keyboard navigation, deep links and resize.
// Real install / standalone flows on Windows, macOS, Android and iOS still
// require the manual checklist in docs/MOBILE_PWA_AUDIT.md — Playwright can
// only emulate viewports here, never an OS home screen or app window.

// Widths are chosen by WHAT THE UI DOES at them; see src/lib/breakpoints.js.
const TIERS = [
  { name: 'small mobile', width: 320, height: 568, drawer: true },
  { name: 'standard mobile', width: 375, height: 812, drawer: true },
  { name: 'large mobile', width: 412, height: 915, drawer: true },
  { name: 'tablet portrait', width: 768, height: 1024, drawer: true },
  { name: 'tablet landscape', width: 1024, height: 768, drawer: false },
  { name: 'laptop', width: 1180, height: 800, drawer: false },
  { name: 'desktop', width: 1366, height: 900, drawer: false },
  { name: 'large desktop', width: 1920, height: 1080, drawer: false },
];

async function login(page) {
  await page.goto('/login');
  await page.fill('input#login-email', 'admin@utech.local');
  await page.fill('input#login-password', 'Admin@123');
  await page.click('button[type="submit"]');
  await page.waitForURL((u) => !u.pathname.includes('/login'));
}

for (const tier of TIERS) {
  test.describe(`${tier.name} (${tier.width}x${tier.height})`, () => {
    test.use({ viewport: { width: tier.width, height: tier.height }, hasTouch: tier.drawer });

    test('shell adapts and major routes never overflow horizontally', async ({ page }) => {
      await login(page);
      const menu = page.getByRole('button', { name: 'Open navigation' });
      if (tier.drawer) await expect(menu).toBeVisible();
      else await expect(menu).toHaveCount(0);

      for (const route of ['/', '/items', '/invoices', '/parties/new']) {
        await page.goto(route);
        await page.waitForLoadState('networkidle');
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `${route} overflows by ${overflow}px at ${tier.width}px`).toBeLessThanOrEqual(0);
      }
    });
  });
}

test.describe('PWA manifest and desktop behavior', () => {
  test('manifest exposes standalone install and desktop shortcuts', async ({ request }) => {
    const response = await request.get('/manifest.webmanifest');
    expect(response.ok()).toBeTruthy();
    const manifest = await response.json();
    expect(manifest.display).toBe('standalone');
    expect(manifest.display_override).toContain('window-controls-overlay');
    expect(manifest.shortcuts.map((s) => s.url)).toContain('/invoices/new');
    for (const icon of manifest.icons) {
      expect((await request.get(icon.src)).ok()).toBeTruthy();
    }
  });

  test('? opens discoverable shortcuts; Ctrl+Shift+K opens quick navigation', async ({ page }) => {
    await login(page);
    await page.locator('h1').first().click(); // move focus out of the login form
    await page.keyboard.press('Shift+Slash'); // the ? key on a US layout
    await expect(page.getByRole('dialog', { name: /keyboard shortcuts/i })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: /keyboard shortcuts/i })).toHaveCount(0);
    await page.keyboard.press('Control+Shift+K');
    await expect(page.getByRole('dialog', { name: /quick navigation/i })).toBeVisible();
  });

  test('deep link survives refresh and resizing does not break the shell', async ({ page }) => {
    await login(page);
    await page.goto('/invoices');
    await page.reload();
    await page.waitForLoadState('networkidle');
    await expect(page).toHaveURL(/\/invoices$/);
    await page.setViewportSize({ width: 768, height: 1024 }); // tablet portrait
    await expect(page.getByRole('button', { name: 'Open navigation' })).toBeVisible();
    await page.setViewportSize({ width: 1920, height: 1080 }); // large desktop
    await expect(page.getByRole('button', { name: 'Open navigation' })).toHaveCount(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
