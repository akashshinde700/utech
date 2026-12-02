'use strict';
const prisma = require('../config/prisma');
const HttpError = require('../utils/httpError');
const { audit } = require('../utils/audit');
const env = require('../config/env');
const dayjs = require('dayjs');
const net = require('node:net');
const { localDayStart } = require('../utils/dates');
const {
  envelope, ledgerXml, stockItemXml, voucherXml,
} = require('../services/tallyXml');

/**
 * TALLY EXPORT - MULTI-VERSION SUPPORT
 *
 * - Tally.ERP 9 (UDF namespace)
 * - Tally Prime 2.0+ / 2.1+ (TALLY namespace)
 *
 * Files are complete Import Data envelopes (not bare export fragments), so
 * they can be dropped into Tally's Import Data screen or POSTed to its HTTP
 * server. See docs/GST_AND_TALLY.md for the ledger-name settings.
 */
const TALLY_VERSIONS = {
  erp9: {
    name: 'Tally.ERP 9',
    namespace: 'UDF',
    ledgerParent: { CUSTOMER: 'Sundry Debtors', VENDOR: 'Sundry Creditors' },
  },
  'prime2.0': {
    name: 'Tally Prime 2.0',
    namespace: 'TALLY',
    ledgerParent: { CUSTOMER: 'Sundry Debtors', VENDOR: 'Sundry Creditors' },
  },
  'prime2.1': {
    name: 'Tally Prime 2.1',
    namespace: 'TALLY',
    ledgerParent: { CUSTOMER: 'Sundry Debtors', VENDOR: 'Sundry Creditors' },
  },
};

function getTallyConfig(version = 'prime2.1') {
  return TALLY_VERSIONS[version] || TALLY_VERSIONS['prime2.1'];
}

function tallyLedgerConfig() {
  return {
    salesLedger: env.TALLY_SALES_LEDGER,
    cgstLedger: env.TALLY_CGST_LEDGER,
    sgstLedger: env.TALLY_SGST_LEDGER,
    igstLedger: env.TALLY_IGST_LEDGER,
  };
}

// syncToTally POSTs whatever it is given to an endpoint — without a guard that
// is a textbook SSRF (internal network probing / credential exfiltration).
// Only http(s) URLs on the private LAN (or the configured Tally server) pass.
function isPrivateLanHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  // Prefixes alone are not enough: "10.attacker.example" is a public DNS
  // hostname, not a private IPv4 address.
  if (net.isIP(h) !== 4) return false;
  const parts = h.split('.').map(Number);
  if (parts[0] === 127 || parts[0] === 10) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  return false;
}

function assertAllowedTallyEndpoint(endpoint) {
  let parsed;
  try {
    parsed = new URL(endpoint);
  } catch (_) {
    throw new HttpError(400, 'Invalid Tally endpoint URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new HttpError(400, 'Tally endpoint must use http or https');
  }
  // Never forward a client-supplied credential to a LAN host, and never let a
  // browser-supplied username/password smuggle a second origin into the URL.
  if (parsed.username || parsed.password) {
    throw new HttpError(400, 'Tally endpoint must not contain credentials');
  }
  const envHost = env.TALLY_ENDPOINT ? new URL(env.TALLY_ENDPOINT).hostname : null;
  if (!isPrivateLanHost(parsed.hostname) && parsed.hostname !== envHost) {
    throw new HttpError(400, 'Tally sync is restricted to the local network or the configured Tally server');
  }
  return parsed.toString();
}

// Tally XML dates are YYYYMMDD. Reject nonsense here instead of handing an
// Invalid Date to Prisma and returning a 500.
function dateFilter(from, to) {
  if (!from && !to) return undefined;
  const valid = (v) => typeof v === 'string' && !!localDayStart(v);
  if (from && !valid(from)) throw new HttpError(400, 'Invalid from date. Use YYYY-MM-DD.');
  if (to && !valid(to)) throw new HttpError(400, 'Invalid to date. Use YYYY-MM-DD.');
  return {
    ...(from && { gte: new Date(`${from}T00:00:00`) }),
    ...(to && { lt: dayjs(to).add(1, 'day').startOf('day').toDate() }),
  };
}

async function exportMasters(req, res) {
  const { type, version = 'prime2.1' } = req.query;
  const config = getTallyConfig(version);

  let data = [];
  let messages = '';

  if (type === 'parties') {
    data = await prisma.party.findMany({ where: { isActive: true } });
    messages = data.map((party) => ledgerXml(party, config.ledgerParent.CUSTOMER)).join('\n');
  } else if (type === 'items') {
    data = await prisma.item.findMany({
      where: { isActive: true },
      include: { uom: { select: { code: true } } },
    });
    messages = data.map(stockItemXml).join('\n');
  } else {
    throw new HttpError(400, 'Invalid type. Use: parties, items');
  }

  const xml = envelope(messages, { reportName: 'All Masters', namespace: config.namespace });
  await audit(req, 'tallyExport', type, null, { count: data.length, version });
  res.set('Content-Type', 'application/xml; charset=utf-8');
  res.send(xml);
}

async function exportVouchers(req, res) {
  const { type, from, to, version = 'prime2.1' } = req.query;
  const config = getTallyConfig(version);

  let data = [];
  let messages = '';

  if (type === 'invoices') {
    data = await prisma.invoice.findMany({
      where: {
        date: dateFilter(from, to),
        status: { in: ['ISSUED', 'PAID', 'PARTIALLY_PAID'] },
      },
      include: {
        party: { select: { code: true, name: true, gstin: true } },
        lines: { include: { item: { select: { code: true, name: true, hsnCode: true, gstRate: true } } } },
      },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
    });
    messages = data.map((invoice) => voucherXml(invoice, tallyLedgerConfig())).join('\n');
  } else {
    throw new HttpError(400, 'Invalid type. Use: invoices');
  }

  const xml = envelope(messages, { reportName: 'Vouchers', namespace: config.namespace });
  await audit(req, 'tallyExport', type, null, { count: data.length, from, to, version });
  res.set('Content-Type', 'application/xml; charset=utf-8');
  res.send(xml);
}

async function syncToTally(req, res) {
  const { endpoint, data, version = 'prime2.1' } = req.body;
  const axios = require('axios');
  const MAX_XML_BYTES = 5 * 1024 * 1024;

  try {
    if (typeof data !== 'string' || !data.trim()) {
      throw new HttpError(400, 'Provide the XML to push in the `data` field');
    }
    if (Buffer.byteLength(data, 'utf8') > MAX_XML_BYTES) {
      throw new HttpError(400, 'Tally XML is larger than 5 MB — split the export into smaller batches');
    }
    const config = getTallyConfig(version);
    const tallyEndpoint = assertAllowedTallyEndpoint(endpoint || env.TALLY_ENDPOINT);

    // maxRedirects: 0 is essential. The host check above is useless if axios
    // follows a 302 from a LAN host to 169.254.169.254 or a public address.
    const response = await axios.post(tallyEndpoint, data, {
      headers: { 'Content-Type': 'application/xml' },
      timeout: 30000,
      maxRedirects: 0,
      maxContentLength: MAX_XML_BYTES,
      maxBodyLength: MAX_XML_BYTES,
    });

    // Tally can return HTTP 200 even when an import failed. Do not report
    // success when its response explicitly contains errors. Unknown response
    // formats still need manual reconciliation in Tally.
    const reply = typeof response.data === 'string' ? response.data : '';
    if (/<LINEERROR(?:\s[^>]*)?>\s*[^<\s][\s\S]*?<\/LINEERROR\s*>/i.test(reply) ||
        /<ERRORS(?:\s[^>]*)?>\s*0*[1-9]\d*\s*<\/ERRORS\s*>/i.test(reply)) {
      throw new HttpError(502, 'Tally reported import errors. Review the Tally import log before retrying.');
    }

    await audit(req, 'tallySync', 'Manual', null, { endpoint: tallyEndpoint, version, success: true });
    res.json({
      success: true,
      message: 'Tally responded. Verify the import results in Tally.',
      version: config.name,
      endpoint: tallyEndpoint,
      tallyResponse: response.data,
    });
  } catch (error) {
    await audit(req, 'tallySync', 'Manual', null, { endpoint, version, success: false, error: error.message });

    if (error instanceof HttpError) {
      return res.status(error.statusCode).json({
        success: false,
        message: 'Failed to sync to Tally',
        error: error.message,
      });
    }
    res.status(500).json({
      success: false,
      message: 'Failed to sync to Tally',
      error: error.message,
      note: 'Ensure Tally is running, HTTP/ODBC is enabled on port 9000, and the ledger names match.',
    });
  }
}

async function getVersions(req, res) {
  res.json({
    supportedVersions: Object.keys(TALLY_VERSIONS).map((key) => ({
      code: key,
      name: TALLY_VERSIONS[key].name,
      namespace: TALLY_VERSIONS[key].namespace,
    })),
    default: 'prime2.1',
  });
}

module.exports = {
  exportMasters, exportVouchers, syncToTally, getVersions,
  // exported for unit tests of the SSRF / date guards
  assertAllowedTallyEndpoint, dateFilter,
};
