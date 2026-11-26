'use strict';

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import { getDb, makeUser, signInAs, loadApp } from '../helpers/app';

let app;
let token;
const auth = (r) => r.set('Authorization', `Bearer ${token}`);

beforeAll(async () => { app = await loadApp(); });
beforeEach(() => {
  getDb().reset();
  token = signInAs(makeUser({ id: 1, role: 'SUPERADMIN' }));
});

describe('GSTIN lookup', () => {
  it('derives state/PAN and reports checksum health without rejecting a typo', async () => {
    const good = await auth(request(app).get('/api/parties/lookup/gstin/27AAPFU0939F1ZV'));
    expect(good.status, JSON.stringify(good.body)).toBe(200);
    expect(good.body).toMatchObject({ stateCode: '27', state: 'Maharashtra', checksumValid: true });

    const typo = await auth(request(app).get('/api/parties/lookup/gstin/27AAPFU0939F1Z5'));
    expect(typo.status).toBe(200);
    expect(typo.body.checksumValid).toBe(false);
    expect(typo.body.expectedCheckDigit).toBe('V');
  });

  it('still rejects a GSTIN with no derivable state code', async () => {
    const res = await auth(request(app).get('/api/parties/lookup/gstin/NOT-A-GSTIN'));
    expect(res.status).toBe(400);
  });
});
