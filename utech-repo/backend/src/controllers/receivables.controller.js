'use strict';
const prisma = require('../config/prisma');
const HttpError = require('../utils/httpError');
const { audit } = require('../utils/audit');
const { buildReceivablesAging } = require('../services/receivables');

async function aging(req, res) {
  const text = String(req.query.asOf || '').trim();
  let asOf = new Date();
  if (text) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new HttpError(400, 'Invalid asOf date. Use YYYY-MM-DD.');
    const [y, m, d] = text.split('-').map(Number);
    asOf = new Date(y, m - 1, d, 23, 59, 59, 999);
    if (asOf.getFullYear() !== y || asOf.getMonth() !== m - 1 || asOf.getDate() !== d) {
      throw new HttpError(400, 'Invalid asOf date. Use YYYY-MM-DD.');
    }
  }
  const payload = await buildReceivablesAging(prisma, asOf);
  await audit(req, 'export', 'ReceivablesAging', null, { asOf: asOf.toISOString().slice(0, 10), openInvoices: payload.openInvoices });
  res.json(payload);
}

module.exports = { aging };
