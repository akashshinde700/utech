'use strict';

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { getDb, makeUser, signInAs, loadApp } from '../helpers/app';

let app;
let user;

beforeAll(async () => {
  app = await loadApp();
});

beforeEach(async () => {
  getDb().reset();
  user = {
    ...makeUser({ id: 31, email: 'recovery@example.test', role: 'SUPERADMIN', tokenVersion: 0 }),
    passwordHash: await bcrypt.hash('Current123', 4),
  };
  getDb().when('user.findUnique', user);
  // Simulate MySQL GET_LOCK / RELEASE_LOCK success for OTP tests.
  getDb().when('$queryRaw', () => [{ acquired: 1 }]);
});

const auth = (token, req) => req.set('Authorization', `Bearer ${token}`);

describe('password sessions and recovery', () => {
  it('revokes old JWTs after a password change and refreshes this device', async () => {
    const oldToken = signInAs(user);
    getDb().when('user.update', ([args]) => {
      user.passwordHash = args.data.passwordHash;
      user.tokenVersion += args.data.tokenVersion.increment;
      return { id: user.id, email: user.email, tokenVersion: user.tokenVersion, role: { name: 'SUPERADMIN' } };
    });

    const changed = await auth(oldToken, request(app).post('/api/auth/change-password'))
      .send({ currentPassword: 'Current123', newPassword: 'Changed123' });
    expect(changed.status).toBe(200);
    expect(jwt.decode(changed.body.token).ver).toBe(1);

    const oldSession = await auth(oldToken, request(app).get('/api/auth/me'));
    expect(oldSession.status).toBe(401);
    const currentSession = await auth(changed.body.token, request(app).get('/api/auth/me'));
    expect(currentSession.status).toBe(200);
  });

  it('does not mutate a password when the current password is wrong', async () => {
    const token = signInAs(user);
    const response = await auth(token, request(app).post('/api/auth/change-password'))
      .send({ currentPassword: 'WrongPass1', newPassword: 'Changed123' });
    expect(response.status).toBe(400);
    expect(getDb().calls('user.update')).toHaveLength(0);
  });

  it('issues an opaque reset code, changes the password, and consumes it once', async () => {
    const otps = [];
    getDb().when('user.findUnique', ([args]) => {
      if (args.where.id === user.id || args.where.email === user.email) return user;
      return null;
    });
    getDb().when('otp.updateMany', ([args]) => {
      let count = 0;
      for (const otp of otps) {
        const where = args.where;
        const matches = (where.id === undefined || otp.id === where.id)
          && (where.email === undefined || otp.email === where.email)
          && (where.purpose === undefined || otp.purpose === where.purpose)
          && (where.consumedAt !== null || otp.consumedAt === null);
        if (matches) {
          Object.assign(otp, args.data);
          count += 1;
        }
      }
      return { count };
    });
    getDb().when('otp.create', ([args]) => {
      const otp = { id: 88, attempts: 0, consumedAt: null, ...args.data };
      otps.push(otp);
      return otp;
    });
    getDb().when('otp.findFirst', ([args]) => {
      const where = args.where;
      return otps.find((otp) => otp.email === where.email
        && otp.purpose === where.purpose
        && otp.consumedAt === null
        && otp.expiresAt > where.expiresAt.gt) || null;
    });
    getDb().when('otp.update', ([args]) => {
      const otp = otps.find((row) => row.id === args.where.id);
      if (!otp) return null;
      otp.attempts += args.data.attempts.increment;
      return otp;
    });
    getDb().when('user.update', ([args]) => {
      user.passwordHash = args.data.passwordHash;
      user.tokenVersion += args.data.tokenVersion.increment;
      return user;
    });

    const issued = await request(app).post('/api/auth/otp/request').send({
      email: user.email, purpose: 'reset',
    });
    expect(issued.status).toBe(200);
    expect(issued.body.devCode).toMatch(/^\d{6}$/);
    expect(otps[0].code).not.toBe(issued.body.devCode);

    const reset = await request(app).post('/api/auth/password/reset').send({
      email: user.email, code: issued.body.devCode, newPassword: 'ResetPass123',
    });
    expect(reset.status).toBe(200);
    expect(reset.body.ok).toBe(true);
    expect(user.tokenVersion).toBe(1);
    expect(otps[0].consumedAt).toBeInstanceOf(Date);

    const replay = await request(app).post('/api/auth/password/reset').send({
      email: user.email, code: issued.body.devCode, newPassword: 'AgainPass123',
    });
    expect(replay.status).toBe(400);
    expect(getDb().calls('user.update')).toHaveLength(1);
  });

  it('returns the same request response for unknown accounts without exposing a code', async () => {
    getDb().when('user.findUnique', null);
    const response = await request(app).post('/api/auth/otp/request').send({
      email: 'not-registered@example.test', purpose: 'reset',
    });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ ok: true });
    expect(response.body).not.toHaveProperty('devCode');
  });
});
