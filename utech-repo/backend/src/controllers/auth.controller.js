'use strict';
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const prisma = require('../config/prisma');
const env = require('../config/env');
const HttpError = require('../utils/httpError');
const dayjs = require('dayjs');
const { audit } = require('../utils/audit');
const mailer = require('../services/mailer');

// emails are stored/compared lowercase-trimmed — 'Admin@Utech.local' must find
// the same account as 'admin@utech.local'
function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function signToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      role: user.role && user.role.name,
      ver: Number(user.tokenVersion || 0),
    },
    env.JWT_SECRET,
    { expiresIn: env.JWT_EXPIRES_IN }
  );
}

// A real bcrypt hash of a random secret, computed once at the configured cost.
// An unknown email is compared against this instead of returning early, so a
// login for an account that doesn't exist costs the same wall-clock time as
// one with a wrong password — otherwise the response time alone tells an
// attacker which emails are registered.
let decoyHashPromise = null;
function decoyHash() {
  if (!decoyHashPromise) {
    decoyHashPromise = bcrypt.hash(crypto.randomBytes(32).toString('hex'), env.BCRYPT_ROUNDS);
  }
  return decoyHashPromise;
}

// length-safe constant-time compare for short secrets (OTP codes)
function timingSafeEqual(a, b) {
  const ba = Buffer.from(String(a ?? ''), 'utf8');
  const bb = Buffer.from(String(b ?? ''), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

async function login(req, res) {
  const email = normalizeEmail(req.body.email);
  const { password } = req.body;
  const user = await prisma.user.findUnique({
    where: { email },
    include: { role: true },
  });

  // always run one bcrypt compare, present account or not (see decoyHash)
  const ok = await bcrypt.compare(password, user ? user.passwordHash : await decoyHash());
  if (!user || !user.isActive || !ok) throw new HttpError(401, 'Invalid credentials');

  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });

  const token = signToken(user);
  await audit(req, 'login', 'User', user.id, { email });
  res.json({
    token,
    user: { id: user.id, name: user.name, email: user.email, role: user.role && user.role.name },
  });
}

async function me(req, res) {
  res.json({ user: req.user });
}

async function changePassword(req, res) {
  const { currentPassword, newPassword } = req.body;
  const user = await prisma.user.findUnique({ where: { id: req.user.id } });
  if (!user) throw new HttpError(404, 'User not found');

  const ok = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!ok) throw new HttpError(400, 'Current password is incorrect');

  const passwordHash = await bcrypt.hash(newPassword, env.BCRYPT_ROUNDS);
  const updated = await prisma.$transaction(async (tx) => {
    const changed = await tx.user.update({
      where: { id: user.id },
      data: { passwordHash, tokenVersion: { increment: 1 } },
      select: { id: true, email: true, tokenVersion: true, role: { select: { name: true } } },
    });
    await audit(req, 'changePassword', 'User', user.id, null, tx, { required: true });
    return changed;
  });
  // Keep this device signed in with a fresh versioned token; every other
  // session is invalidated immediately by the tokenVersion increment.
  res.json({ ok: true, token: signToken(updated) });
}

// OTP values are HMACed at rest. The database dump therefore cannot be used
// to recover a live code without the separately managed JWT secret.
function otpDigest(email, purpose, code) {
  return crypto.createHmac('sha256', env.JWT_SECRET)
    .update(`${purpose}\0${normalizeEmail(email)}\0${code}`)
    .digest('hex');
}

function generateOtp() {
  return String(crypto.randomInt(100000, 1000000));
}

// MySQL advisory locks serialize OTP issuance and verification even when there
// is not yet an OTP row to lock. The key is bounded to MySQL's 64-byte limit
// and contains no user-controlled text.
async function withOtpLock(tx, email, purpose, callback) {
  const lockName = `otp:${crypto.createHash('sha256').update(`${purpose}:${email}`).digest('hex').slice(0, 60)}`;
  const rows = await tx.$queryRaw`SELECT GET_LOCK(${lockName}, 10) AS acquired`;
  if (!rows?.length || Number(rows[0].acquired) !== 1) {
    throw new HttpError(503, 'OTP service is busy; please retry shortly');
  }
  try {
    return await callback();
  } finally {
    // GET_LOCK is session-scoped rather than transaction-scoped; release it
    // explicitly before Prisma returns this connection to its pool.
    await tx.$queryRaw`SELECT RELEASE_LOCK(${lockName}) AS released`;
  }
}

async function requestOtp(req, res) {
  const email = normalizeEmail(req.body.email);
  const { purpose } = req.body;
  // Production recovery must not silently issue codes that are never delivered.
  // This check is independent of account existence to avoid leaking it.
  if (env.NODE_ENV === 'production' && !env.SMTP_HOST) {
    throw new HttpError(503, 'Secure email delivery is not configured');
  }

  const code = generateOtp();
  const expiresAt = dayjs().add(env.OTP_EXPIRY_MINUTES, 'minute').toDate();
  const user = await prisma.user.findUnique({ where: { email } });
  const otp = await prisma.$transaction(async (tx) => withOtpLock(tx, email, purpose, async () => {
    // Supersede all outstanding codes and create their replacement under one
    // cross-request lock, so concurrent requests cannot leave multiple valid
    // codes for the same email and purpose.
    await tx.otp.updateMany({
      where: { email, purpose, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    return tx.otp.create({
      data: {
        email, code: otpDigest(email, purpose, code), purpose, expiresAt,
        userId: user ? user.id : null,
      },
    });
  }));

  if (user?.isActive && env.SMTP_HOST) {
    const delivery = await mailer.sendEmail({
      to: user.email,
      subject: purpose === 'reset' ? 'UTech ERP password reset code' : 'UTech ERP verification code',
      text: `Your UTech ERP code is ${code}. It expires in ${env.OTP_EXPIRY_MINUTES} minutes. If you did not request this, ignore this message.`,
      sensitive: true,
    });
    if (!delivery.ok) {
      await prisma.otp.updateMany({ where: { id: otp.id, consumedAt: null }, data: { consumedAt: new Date() } });
      console.error('[auth] OTP email delivery failed; the code was invalidated');
    }
  }

  // The same response is used whether or not an account exists. Development
  // may expose a code only for an active seeded account; production never does.
  res.json({ ok: true, devCode: env.NODE_ENV !== 'production' && user?.isActive ? code : undefined });
}

async function verifyOtp(req, res) {
  const email = normalizeEmail(req.body.email);
  const { code, purpose } = req.body;
  const outcome = await prisma.$transaction(async (tx) => withOtpLock(tx, email, purpose, async () => {
    const otp = await tx.otp.findFirst({
      where: { email, purpose, consumedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { id: 'desc' },
    });
    if (!otp) return { status: 400, message: 'Invalid or expired OTP' };

    if (otp.attempts >= env.OTP_MAX_ATTEMPTS) {
      await tx.otp.updateMany({ where: { id: otp.id, consumedAt: null }, data: { consumedAt: new Date() } });
      return { status: 429, message: 'Too many incorrect attempts — request a new code' };
    }
    if (!timingSafeEqual(otp.code, otpDigest(email, purpose, code))) {
      await tx.otp.update({ where: { id: otp.id }, data: { attempts: { increment: 1 } } });
      return { status: 400, message: 'Invalid or expired OTP' };
    }

    const consumed = await tx.otp.updateMany({
      where: { id: otp.id, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    if (consumed.count !== 1) return { status: 400, message: 'Invalid or expired OTP' };

    if (purpose === 'login') {
      const user = await tx.user.findUnique({ where: { email }, include: { role: true } });
      if (!user || !user.isActive) return { status: 401, message: 'Invalid or expired OTP' };
      await audit(req, 'otp.login', 'User', user.id, { email }, tx, { required: true });
      return {
        body: {
          token: signToken(user),
          user: { id: user.id, name: user.name, email: user.email, role: user.role && user.role.name },
        },
      };
    }
    return { body: { ok: true } };
  }));
  if (outcome.status) throw new HttpError(outcome.status, outcome.message);
  res.json(outcome.body);
}

async function resetPassword(req, res) {
  const email = normalizeEmail(req.body.email);
  const { code, newPassword } = req.body;
  const passwordHash = await bcrypt.hash(newPassword, env.BCRYPT_ROUNDS);
  const outcome = await prisma.$transaction(async (tx) => withOtpLock(tx, email, 'reset', async () => {
    const otp = await tx.otp.findFirst({
      where: { email, purpose: 'reset', consumedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { id: 'desc' },
    });
    if (!otp) return { status: 400, message: 'Invalid or expired reset code' };
    if (otp.attempts >= env.OTP_MAX_ATTEMPTS) {
      await tx.otp.updateMany({ where: { id: otp.id, consumedAt: null }, data: { consumedAt: new Date() } });
      return { status: 429, message: 'Too many incorrect attempts — request a new code' };
    }
    if (!timingSafeEqual(otp.code, otpDigest(email, 'reset', code))) {
      await tx.otp.update({ where: { id: otp.id }, data: { attempts: { increment: 1 } } });
      return { status: 400, message: 'Invalid or expired reset code' };
    }

    const consumed = await tx.otp.updateMany({
      where: { id: otp.id, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    if (consumed.count !== 1) return { status: 400, message: 'Invalid or expired reset code' };

    const user = otp.userId ? await tx.user.findUnique({ where: { id: otp.userId } }) : null;
    if (!user || !user.isActive || user.email !== email) {
      return { status: 400, message: 'Invalid or expired reset code' };
    }
    await tx.user.update({
      where: { id: user.id },
      data: { passwordHash, tokenVersion: { increment: 1 } },
    });
    await audit(req, 'passwordReset', 'User', user.id, null, tx, { required: true });
    return { body: { ok: true, message: 'Password reset. Sign in with your new password.' } };
  }));
  if (outcome.status) throw new HttpError(outcome.status, outcome.message);
  res.json(outcome.body);
}

module.exports = { login, me, changePassword, requestOtp, verifyOtp, resetPassword };
