'use strict';

// Email delivery. Two modes, chosen by configuration:
//
//  - SMTP (SMTP_HOST set): sends through nodemailer with the configured
//    transport. Used in production once real credentials exist.
//  - Outbox (no SMTP_HOST): every message is written as a JSON line to a local
//    outbox file and logged. The demo/dev environment therefore has a real,
//    inspectable record of exactly what would have been emailed — visible to
//    admins on the Email Outbox page — instead of delivery silently no-op'ing.
//
// Like audit() and notify(): sending must never break the business action
// that triggered it. No code path here throws.

const fs = require('fs');
const path = require('path');
const env = require('../config/env');

const OUTBOX_FILE = process.env.EMAIL_OUTBOX_FILE
  || path.join(process.cwd(), '.email-outbox.jsonl');

let transporter = null;
function getTransporter() {
  if (!transporter) {
    // Lazy require: tests and outbox mode never pay for loading nodemailer.
    const nodemailer = require('nodemailer');
    transporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_PORT === 465,
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
    });
  }
  return transporter;
}

function mailStatus() {
  const configured = Boolean(env.SMTP_HOST);
  return {
    mode: configured ? 'smtp' : 'outbox',
    host: env.SMTP_HOST || null,
    port: configured ? env.SMTP_PORT : null,
    from: env.MAIL_FROM,
    outboxFile: configured ? null : OUTBOX_FILE,
  };
}

function appendOutbox(record) {
  try {
    fs.appendFileSync(OUTBOX_FILE, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    fs.chmodSync(OUTBOX_FILE, 0o600);
  } catch (e) {
    console.error('[mailer] outbox write failed:', e.message);
  }
}

async function sendEmail({ to, subject, text, html, meta = {}, sensitive = false }) {
  const at = new Date().toISOString();
  const recipient = String(to || '').trim();
  if (!recipient || !recipient.includes('@')) {
    return { ok: false, skipped: 'no-recipient' };
  }
  const status = mailStatus();

  if (status.mode === 'outbox') {
    // Password-reset and login codes must never be written to a plaintext local
    // file or exposed through the Email Outbox page.
    if (sensitive) return { ok: false, mode: 'outbox', error: 'Sensitive messages require SMTP delivery' };
    const record = { at, to: recipient, subject, text, meta, mode: 'outbox' };
    appendOutbox(record);
    console.info(`[mailer:outbox] → ${recipient} :: ${subject}`);
    return { ok: true, mode: 'outbox' };
  }

  try {
    const info = await getTransporter().sendMail({
      from: env.MAIL_FROM,
      to: recipient,
      subject,
      text: text || '',
      html: html || undefined,
    });
    return { ok: true, mode: 'smtp', messageId: info && info.messageId };
  } catch (e) {
    if (sensitive) {
      // Do not persist an OTP in plaintext on an SMTP failure.
      console.error('[mailer] sensitive SMTP delivery failed');
      return { ok: false, mode: 'smtp', error: 'Sensitive email delivery failed' };
    }
    // A failed ordinary message is retained for administrators to diagnose.
    appendOutbox({ at, to: recipient, subject, text, meta, mode: 'smtp-failed', error: e.message });
    console.error(`[mailer] send failed (${recipient}): ${e.message}; recorded in outbox`);
    return { ok: false, mode: 'smtp', error: e.message };
  }
}

function readOutbox(limit = 100) {
  try {
    if (!fs.existsSync(OUTBOX_FILE)) return [];
    const lines = fs.readFileSync(OUTBOX_FILE, 'utf8').split('\n').filter(Boolean);
    return lines.slice(-limit).reverse().map((line) => {
      try { return JSON.parse(line); } catch { return { at: null, subject: 'unreadable outbox line', raw: line }; }
    });
  } catch (e) {
    console.error('[mailer] outbox read failed:', e.message);
    return [];
  }
}

module.exports = { sendEmail, mailStatus, readOutbox };
