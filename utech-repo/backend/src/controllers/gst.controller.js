'use strict';

// GST filing exports: GSTR-1, a GSTR-3B worksheet and GST INV-01 (e-invoice)
// JSON for one invoice. Inspired by the return-file formats of the referenced
// open-source GST billing project, adapted to the data this ERP actually holds.
// Nothing here files a return: the files are downloads for review and upload
// on the GST portal.

const prisma = require('../config/prisma');
const env = require('../config/env');
const HttpError = require('../utils/httpError');
const { audit } = require('../utils/audit');
const { parsePeriod, buildGstr1, buildGstr3b, buildEinvoice } = require('../services/gstReturns');

// A return is a financial statement: never hand over a silently truncated one.
const MAX_INVOICES = 5000;

function requireCompanyGstin() {
  if (!env.COMPANY_GSTIN) {
    throw new HttpError(400, 'COMPANY_GSTIN is not configured on the server. Set it in backend/.env before exporting GST returns.');
  }
  return env.COMPANY_GSTIN;
}

function periodOf(req) {
  const value = req.query.period || req.query.month || req.query.fp;
  if (!value) throw new HttpError(400, 'Missing period. Provide ?period=MMYYYY (e.g. 032026).');
  try {
    return parsePeriod(value);
  } catch (err) {
    throw new HttpError(err.statusCode || 400, err.message);
  }
}

async function loadPeriodData(period) {
  const where = {
    date: { gte: period.from, lt: period.to },
    status: { not: 'CANCELLED' },
  };
  const [invoices, salesReturns] = await Promise.all([
    prisma.invoice.findMany({
      where,
      include: { party: true, lines: { include: { item: { include: { uom: true } } } } },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
      take: MAX_INVOICES + 1,
    }),
    // Only processed credit notes change the tax liability; drafts do not.
    prisma.salesReturn.findMany({
      where: {
        date: { gte: period.from, lt: period.to },
        status: 'PROCESSED',
      },
      include: { party: true, invoice: true, lines: { include: { item: { include: { uom: true } } } } },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
      take: MAX_INVOICES + 1,
    }),
  ]);
  if (invoices.length > MAX_INVOICES || salesReturns.length > MAX_INVOICES) {
    throw new HttpError(400, `More than ${MAX_INVOICES} documents in that month. Export a shorter period — a partial return is worse than no return.`);
  }
  return { invoices, salesReturns };
}

function sendJson(res, filename, built) {
  const { warnings = [], ...payload } = built;
  if (warnings.length) res.set('X-GST-Warnings', encodeURIComponent(warnings.join(' | ')));
  res.set('Content-Type', 'application/json; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(JSON.stringify(payload, null, 2));
}

async function gstr1(req, res) {
  const period = periodOf(req);
  const gstin = requireCompanyGstin();
  const { invoices, salesReturns } = await loadPeriodData(period);
  const built = buildGstr1({
    companyGstin: gstin,
    companyStateCode: env.COMPANY_STATE_CODE,
    period,
    invoices,
    salesReturns,
  });
  await audit(req, 'export', 'GSTR1', null, { period: period.fp, invoices: invoices.length, returns: salesReturns.length });
  sendJson(res, `gstr1-${period.fp}.json`, built);
}

async function gstr3b(req, res) {
  const period = periodOf(req);
  const gstin = requireCompanyGstin();
  const { invoices, salesReturns } = await loadPeriodData(period);
  const built = buildGstr3b({ companyGstin: gstin, period, invoices, salesReturns });
  await audit(req, 'export', 'GSTR3B', null, { period: period.fp, invoices: invoices.length, returns: salesReturns.length });
  sendJson(res, `gstr3b-${period.fp}.json`, built);
}

async function einvoice(req, res) {
  const gstin = requireCompanyGstin();
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) throw new HttpError(400, 'Invalid invoice id');
  const invoice = await prisma.invoice.findUnique({
    where: { id },
    include: { party: true, lines: { include: { item: { include: { uom: true } } } } },
  });
  const built = buildEinvoice({
    companyGstin: gstin,
    companyStateCode: env.COMPANY_STATE_CODE,
    company: {
      name: env.COMPANY_NAME,
      address: env.COMPANY_ADDRESS,
      email: env.COMPANY_EMAIL,
      phone: env.COMPANY_PHONE,
      // kept in the same env block for deployments that already set these
      city: process.env.COMPANY_CITY,
      pincode: process.env.COMPANY_PINCODE,
    },
    invoice,
  });
  await audit(req, 'export', 'EInvoice', id, { number: invoice.number });
  sendJson(res, `e-invoice-${invoice.number.replace(/[^A-Za-z0-9-]/g, '_')}.json`, built);
}

// Input-tax-credit working for one period: the GST charged on sales (output)
// against the GST paid on approved/received purchases (input credit), and the
// cash that would actually be payable. Read-only — filing stays on the portal.
async function itcSummary(req, res) {
  const period = periodOf(req);
  const where = { date: { gte: period.from, lt: period.to }, status: { not: 'CANCELLED' } };
  const [invoices, purchaseOrders] = await Promise.all([
    prisma.invoice.findMany({
      where,
      select: { number: true, cgst: true, sgst: true, igst: true, reverseCharge: true },
    }),
    prisma.purchaseOrder.findMany({
      where: { date: { gte: period.from, lt: period.to }, status: { in: ['APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED'] } },
      select: { number: true, gstTotal: true, status: true },
    }),
  ]);
  const sumTax = (rows) => rows.reduce(
    (acc, r) => acc + Number(r.cgst ?? 0) + Number(r.sgst ?? 0) + Number(r.igst ?? 0),
    0,
  );
  const outputTax = sumTax(invoices.filter((i) => !i.reverseCharge));
  const outputTaxReverseCharge = sumTax(invoices.filter((i) => i.reverseCharge));
  const inputTaxCredit = purchaseOrders.reduce((acc, po) => acc + Number(po.gstTotal || 0), 0);
  await audit(req, 'export', 'ItcSummary', 0, { period: period.fp });
  res.json({
    period: period.fp,
    outputTax,
    outputTaxReverseCharge,
    inputTaxCredit,
    netCashPayable: Math.round((outputTax - inputTaxCredit) * 100) / 100,
    invoiceCount: invoices.length,
    purchaseOrderCount: purchaseOrders.length,
    notes: [
      'Input credit counts purchase orders that have passed approval (APPROVED or received against).',
      'Reverse-charge output tax is shown separately: the recipient pays it, so it is not part of your cash liability.',
      'An indicative working — the portal figures for GSTR-3B table 4 remain authoritative.',
    ],
  });
}

module.exports = { gstr1, gstr3b, einvoice, itcSummary };
