'use strict';

require('dotenv').config();

const NODE_ENV = process.env.NODE_ENV || 'development';
const isProd = NODE_ENV === 'production';

// Secrets that ship in .env.example and must never survive into production.
const PLACEHOLDER_SECRETS = new Set([
  'dev-only-secret-change-me',
  'change-me-please-use-a-strong-random-string',
  'change-me',
  'secret',
]);

const fatal = [];

const required = (key) => {
  const v = process.env[key];
  if (!v) {
    if (isProd) fatal.push(`${key} is required in production but is not set.`);
    else console.warn(`[env] missing ${key} — using default in dev only`);
  }
  return v;
};

const JWT_SECRET = process.env.JWT_SECRET || 'dev-only-secret-change-me';
if (PLACEHOLDER_SECRETS.has(JWT_SECRET) || JWT_SECRET.length < 32) {
  const why = PLACEHOLDER_SECRETS.has(JWT_SECRET)
    ? 'is still the placeholder value from .env.example'
    : 'is shorter than 32 characters';
  if (isProd) {
    fatal.push(
      `JWT_SECRET ${why}. Anyone who has read the repo can forge a login token. ` +
        'Generate one with:  node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"'
    );
  } else {
    console.warn(`[env] WARNING: JWT_SECRET ${why} — fine for local dev, but this will refuse to boot in production.`);
  }
}

const DATABASE_URL = required('DATABASE_URL');

// Fail fast rather than booting a production server that is trivially
// exploitable or that will crash on its first query.
if (fatal.length) {
  console.error('\n[env] Refusing to start — invalid production configuration:');
  for (const m of fatal) console.error('  • ' + m);
  console.error('');
  process.exit(1);
}

// A single origin is fine for most deployments, but a comma-separated list lets
// the API serve, say, an internal hostname and a public domain at once.
if (isProd && !process.env.CORS_ORIGIN) {
  console.warn('[env] WARNING: CORS_ORIGIN is not set in production — defaulting to http://localhost:5173');
}
const CORS_ORIGIN = (process.env.CORS_ORIGIN || 'http://localhost:5173')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

module.exports = {
  NODE_ENV,
  PORT: parseInt(process.env.PORT || '4000', 10),
  CORS_ORIGIN: CORS_ORIGIN.length > 1 ? CORS_ORIGIN : CORS_ORIGIN[0],

  DATABASE_URL,

  JWT_SECRET,
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || '1d',
  BCRYPT_ROUNDS: parseInt(process.env.BCRYPT_ROUNDS || '10', 10),

  // OTP lifetime and how many wrong codes burn it (auth.controller enforces both)
  OTP_EXPIRY_MINUTES: parseInt(process.env.OTP_EXPIRY_MINUTES || '10', 10),
  OTP_MAX_ATTEMPTS: parseInt(process.env.OTP_MAX_ATTEMPTS || '5', 10),

  SMTP_HOST: process.env.SMTP_HOST || '',
  SMTP_PORT: parseInt(process.env.SMTP_PORT || '587', 10),
  SMTP_USER: process.env.SMTP_USER || '',
  SMTP_PASS: process.env.SMTP_PASS || '',
  MAIL_FROM: process.env.MAIL_FROM || 'UTech ERP <noreply@utech.local>',

  UPLOAD_DIR: process.env.UPLOAD_DIR || './uploads',
  MAX_UPLOAD_MB: parseInt(process.env.MAX_UPLOAD_MB || '10', 10),

  // GST return / e-invoice identity. seller details are required to build a
  // GST INV-01 payload; a missing GSTIN is reported as a clear 400, never
  // silently replaced with a placeholder that would be rejected by the portal.
  COMPANY_STATE_CODE: (process.env.COMPANY_STATE_CODE || '').trim() || null,
  COMPANY_GSTIN: (process.env.COMPANY_GSTIN || '').trim() || null,
  COMPANY_NAME: (process.env.COMPANY_NAME || '').trim() || null,
  COMPANY_ADDRESS: (process.env.COMPANY_ADDRESS || '').trim() || null,
  COMPANY_EMAIL: (process.env.COMPANY_EMAIL || '').trim() || null,
  COMPANY_PHONE: (process.env.COMPANY_PHONE || '').trim() || null,

  // Tally ledger names used when importing sales vouchers. Set these to the
  // exact ledger names in the Tally company before a first import.
  TALLY_ENDPOINT: process.env.TALLY_ENDPOINT || 'http://localhost:9000',
  TALLY_SALES_LEDGER: process.env.TALLY_SALES_LEDGER || 'Sales',
  TALLY_CGST_LEDGER: process.env.TALLY_CGST_LEDGER || 'CGST',
  TALLY_SGST_LEDGER: process.env.TALLY_SGST_LEDGER || 'SGST',
  TALLY_IGST_LEDGER: process.env.TALLY_IGST_LEDGER || 'IGST',
  TALLY_ROUNDOFF_LEDGER: process.env.TALLY_ROUNDOFF_LEDGER || 'Round Off',
};
