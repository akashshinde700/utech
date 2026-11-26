'use strict';

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// Audit writes are async. A fire-and-forget audit() call can complete after
// the HTTP response (or never, if the process exits), which means a financial
// action appears to have succeeded with no record of who did it. This contract
// scans every controller so a new handler cannot reintroduce the pattern.

const CONTROLLERS = path.resolve(__dirname, '..', '..', 'src', 'controllers');

describe('audit writes in controllers', () => {
  const files = fs.readdirSync(CONTROLLERS).filter((f) => f.endsWith('.js'));

  it('reads every controller', () => {
    expect(files.length).toBeGreaterThan(30);
  });

  it.each(files.map((f) => [f, f]))('%s awaits every audit() call', (_label, file) => {
    const src = fs.readFileSync(path.join(CONTROLLERS, file), 'utf8');
    const offenders = src.split('\n').flatMap((line, i) => {
      if (!/\baudit\s*\(/.test(line)) return [];
      // allowed: awaited, returned, or the import declaration itself
      if (/require\(.*audit/.test(line) || /\bawait\s+audit\s*\(/.test(line) || /\breturn\s+audit\s*\(/.test(line)) return [];
      return [`${i + 1}: ${line.trim()}`];
    });
    expect(offenders, `${file} has unawaited audit writes:\n${offenders.join('\n')}`).toEqual([]);
  });
});
