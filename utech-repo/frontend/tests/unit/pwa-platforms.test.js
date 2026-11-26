import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BREAKPOINTS, BREAKPOINT_LABELS, TAILWIND_SCREENS } from '../../src/lib/breakpoints.js';
import {
  getNotificationsPreference, setNotificationsPreference, notificationsSupported,
  notifyDesktop, requestNotificationsPermission,
} from '../../src/lib/desktopNotifications.js';

const FRONTEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(FRONTEND, rel), 'utf8');

describe('content-driven breakpoints', () => {
  it('covers every layout tier the UI and docs promise', () => {
    for (const key of ['xs', 'sm', 'md', 'lg', 'laptop', 'xl', 'desktop', '2xl', 'wide']) {
      expect(BREAKPOINTS[key]).toBeGreaterThan(0);
      expect(BREAKPOINT_LABELS[key]).toBeTruthy();
    }
    const widths = Object.values(BREAKPOINTS);
    expect(widths).toEqual([...widths].sort((a, b) => a - b));
  });

  it('keeps Tailwind defaults stable and exposes named tiers as CSS lengths', () => {
    expect(TAILWIND_SCREENS.sm).toBe('640px');
    expect(TAILWIND_SCREENS.md).toBe('768px');
    expect(TAILWIND_SCREENS.lg).toBe('1024px');
    expect(TAILWIND_SCREENS.xl).toBe('1280px');
    expect(TAILWIND_SCREENS['2xl']).toBe('1536px');
    expect(read('tailwind.config.js')).toContain('screens: TAILWIND_SCREENS');
  });
});

describe('desktop PWA manifest contract', () => {
  const manifest = JSON.parse(read('public/manifest.webmanifest'));

  it('declares desktop-friendly standalone display with window controls where supported', () => {
    expect(manifest.display).toBe('standalone');
    expect(manifest.display_override).toContain('window-controls-overlay');
    expect(manifest.display_override).toContain('standalone');
    expect(manifest.launch_handler.client_mode).toBe('auto');
    expect(manifest.orientation).toBe('any');
  });

  it('registers deep links for long-lived desktop shortcuts', () => {
    const urls = manifest.shortcuts.map((s) => s.url);
    expect(urls).toContain('/invoices/new');
    expect(urls).toContain('/jobcards');
    expect(urls).toContain('/stock');
    for (const shortcut of manifest.shortcuts) {
      expect(shortcut.icons.length).toBeGreaterThan(0);
    }
  });
});

describe('desktop notification opt-in', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it('remains off until the user opts in, and persists the choice', () => {
    expect(getNotificationsPreference()).toBe(false);
    setNotificationsPreference(true);
    expect(getNotificationsPreference()).toBe(true);
    setNotificationsPreference(false);
    expect(getNotificationsPreference()).toBe(false);
  });

  it('never constructs a notification without permission and opt-in', () => {
    const mock = Object.assign(vi.fn(), { requestPermission: vi.fn(), permission: 'default' });
    vi.stubGlobal('Notification', mock);
    expect(notificationsSupported()).toBe(true);
    expect(notifyDesktop('Hi', 'Body')).toBe(false);
    expect(mock).not.toHaveBeenCalled();
  });

  it('shows a notification once permission AND opt-in are present', () => {
    const mock = Object.assign(vi.fn(), { requestPermission: vi.fn(), permission: 'granted' });
    vi.stubGlobal('Notification', mock);
    setNotificationsPreference(true);
    expect(notifyDesktop('Low stock', 'Widget is below minimum', 'utech-1')).toBe(true);
    expect(mock).toHaveBeenCalledWith('Low stock', expect.objectContaining({ tag: 'utech-1' }));
  });

  it('requests permission only when explicitly called and reports unsupported browsers', async () => {
    vi.stubGlobal('Notification', undefined);
    expect(notificationsSupported()).toBe(false);
    expect(await requestNotificationsPermission()).toBe('unsupported');
  });
});
