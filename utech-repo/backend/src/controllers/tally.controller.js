'use strict';
const prisma = require('../config/prisma');
const HttpError = require('../utils/httpError');
const { audit } = require('../utils/audit');
const env = require('../config/env');
const net = require('node:net');
const dns = require('node:dns').promises;
const http = require('node:http');
const https = require('node:https');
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
    roundOffLedger: env.TALLY_ROUNDOFF_LEDGER || 'Round Off',
  };
}

const MAX_TALLY_EXPORT_ROWS = 500;
const MAX_TALLY_XML_BYTES = 5 * 1024 * 1024;
const MAX_INVOICE_LINES = 100;
const MAX_TALLY_VOUCHER_DAYS = 92;

function makeBoundedXml(rows, mapRow, envelopeOptions) {
  const messages = [];
  let bytes = 0;
  for (const row of rows) {
    const message = mapRow(row);
    bytes += Buffer.byteLength(message, 'utf8') + 1;
    if (bytes > MAX_TALLY_XML_BYTES) {
      throw new HttpError(413, 'Tally export exceeds the 5 MB XML limit; split it into smaller date ranges');
    }
    messages.push(message);
  }
  const xml = envelope(messages, envelopeOptions);
  if (Buffer.byteLength(xml, 'utf8') > MAX_TALLY_XML_BYTES) {
    throw new HttpError(413, 'Tally export exceeds the 5 MB XML limit; split it into smaller date ranges');
  }
  return xml;
}

// syncToTally is an SSRF-capable outbound POST. Allow only loopback/RFC1918
// targets (or a host explicitly configured for Tally), restrict the port to
// the configured Tally port, resolve once, reject mixed/public DNS answers,
// and pin the socket lookup to the validated address to stop rebinding.
function stripIpBrackets(hostname) {
  return String(hostname || '').replace(/^\[|\]$/g, '');
}

function isPrivateLanAddress(address) {
  const value = stripIpBrackets(address).toLowerCase();
  const family = net.isIP(value);
  if (family === 4) {
    const parts = value.split('.').map(Number);
    if (parts[0] === 127 || parts[0] === 10) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    return parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31;
  }
  if (family === 6) {
    // Tally uses loopback or private LAN addresses. Link-local is deliberately
    // excluded (it exposes cloud metadata); also block AWS's IPv6 IMDS address.
    if (value === '::1') return true;
    if (value === 'fd00:ec2::254') return false;
    return value.startsWith('fc') || value.startsWith('fd'); // RFC 4193 unique-local fc00::/7
  }
  return false;
}

function configuredTallyUrl() {
  try {
    const configured = new URL(env.TALLY_ENDPOINT);
    if (!['http:', 'https:'].includes(configured.protocol) || configured.username || configured.password) return null;
    return configured;
  } catch {
    return null;
  }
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
  if (parsed.username || parsed.password) {
    throw new HttpError(400, 'Tally endpoint must not contain credentials');
  }

  const host = stripIpBrackets(parsed.hostname).toLowerCase();
  const configured = configuredTallyUrl();
  const configuredHost = configured ? stripIpBrackets(configured.hostname).toLowerCase() : null;
  const allowedPort = configured ? (configured.port || (configured.protocol === 'https:' ? '443' : '80')) : '9000';
  const endpointPort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  const isLiteral = net.isIP(host) !== 0;
  const isLocalName = host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local');
  const isConfigured = configured && host === configuredHost && parsed.protocol === configured.protocol;

  if (isLiteral && !isPrivateLanAddress(host)) {
    throw new HttpError(400, 'Tally sync is restricted to the local network or the configured Tally server');
  }
  if (endpointPort !== allowedPort || (!isLiteral && !isLocalName && !isConfigured)) {
    throw new HttpError(400, 'Tally sync is restricted to the local network or configured host and port');
  }
  return parsed.toString();
}

async function resolveAllowedTallyEndpoint(endpoint) {
  const url = new URL(assertAllowedTallyEndpoint(endpoint));
  const hostname = stripIpBrackets(url.hostname).toLowerCase();
  let addresses;
  if (net.isIP(hostname)) {
    addresses = [{ address: hostname, family: net.isIP(hostname) }];
  } else {
    try {
      addresses = await dns.lookup(hostname, { all: true, verbatim: true });
    } catch {
      throw new HttpError(400, 'Tally hostname could not be resolved');
    }
  }
  if (!addresses.length || addresses.some(({ address }) => !isPrivateLanAddress(address))) {
    throw new HttpError(400, 'Tally hostname must resolve only to private LAN addresses');
  }

  // Pin the request to one validated address, even if DNS changes between the
  // validation lookup and the socket connection. Never delegate this second
  // lookup back to the system resolver.
  const pinned = addresses[0];
  const lookup = (requestedHost, options, callback) => {
    if (stripIpBrackets(requestedHost).toLowerCase() !== hostname) {
      callback(new Error('Unexpected hostname while connecting to Tally'));
      return;
    }
    if (options && options.all) callback(null, [{ address: pinned.address, family: pinned.family }]);
    else callback(null, pinned.address, pinned.family);
  };
  return {
    url: url.toString(),
    httpAgent: new http.Agent({ lookup, keepAlive: false }),
    httpsAgent: new https.Agent({ lookup, keepAlive: false }),
  };
}

// Tally XML dates are YYYYMMDD. Reject nonsense here instead of handing an
// Invalid Date to Prisma and returning a 500.
function dateFilter(from, to) {
  if (!from && !to) return undefined;
  const valid = (v) => typeof v === 'string' && !!localDayStart(v);
  if (from && !valid(from)) throw new HttpError(400, 'Invalid from date. Use YYYY-MM-DD.');
  if (to && !valid(to)) throw new HttpError(400, 'Invalid to date. Use YYYY-MM-DD.');
  return {
    ...(from && { gte: localDayStart(from) }),
    ...(to && { lt: localDayStart(to, 1) }),
  };
}

function boundedVoucherDateFilter(from, to) {
  if (!from || !to) {
    throw new HttpError(400, 'Voucher exports require both from and to dates (YYYY-MM-DD)');
  }
  const filter = dateFilter(from, to);
  const fromDay = localDayStart(from);
  const toDay = localDayStart(to);
  if (toDay < fromDay) throw new HttpError(400, 'The to date must be on or after the from date');
  const days = (Date.UTC(toDay.getFullYear(), toDay.getMonth(), toDay.getDate())
    - Date.UTC(fromDay.getFullYear(), fromDay.getMonth(), fromDay.getDate())) / 86400000 + 1;
  if (days > MAX_TALLY_VOUCHER_DAYS) {
    throw new HttpError(400, `Voucher exports are limited to ${MAX_TALLY_VOUCHER_DAYS} days per request`);
  }
  return filter;
}

async function exportMasters(req, res) {
  const { type, version = 'prime2.1' } = req.query;
  const config = getTallyConfig(version);

  let data = [];
  let messages = '';

  if (type === 'parties') {
    data = await prisma.party.findMany({
      where: { isActive: true }, orderBy: { id: 'asc' }, take: MAX_TALLY_EXPORT_ROWS + 1,
    });
    if (data.length > MAX_TALLY_EXPORT_ROWS) {
      throw new HttpError(413, `Tally master export is limited to ${MAX_TALLY_EXPORT_ROWS} rows`);
    }
    messages = makeBoundedXml(data, (party) => ledgerXml(party, config.ledgerParent.CUSTOMER), {
      reportName: 'All Masters', namespace: config.namespace,
    });
  } else if (type === 'items') {
    data = await prisma.item.findMany({
      where: { isActive: true }, orderBy: { id: 'asc' }, take: MAX_TALLY_EXPORT_ROWS + 1,
      include: { uom: { select: { code: true } } },
    });
    if (data.length > MAX_TALLY_EXPORT_ROWS) {
      throw new HttpError(413, `Tally master export is limited to ${MAX_TALLY_EXPORT_ROWS} rows`);
    }
    messages = makeBoundedXml(data, stockItemXml, { reportName: 'All Masters', namespace: config.namespace });
  } else {
    throw new HttpError(400, 'Invalid type. Use: parties, items');
  }

  const xml = messages;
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
    const invoiceDate = boundedVoucherDateFilter(from, to);
    data = await prisma.invoice.findMany({
      where: {
        date: invoiceDate,
        status: { in: ['ISSUED', 'PAID', 'PARTIALLY_PAID'] },
      },
      include: {
        party: { select: { code: true, name: true, gstin: true } },
        lines: {
          orderBy: { id: 'asc' }, take: MAX_INVOICE_LINES + 1,
          include: { item: { select: { code: true, name: true, hsnCode: true, gstRate: true } } },
        },
      },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
      take: MAX_TALLY_EXPORT_ROWS + 1,
    });
    if (data.length > MAX_TALLY_EXPORT_ROWS) {
      throw new HttpError(413, `Tally voucher export is limited to ${MAX_TALLY_EXPORT_ROWS} invoices per request`);
    }
    if (data.some((invoice) => invoice.lines.length > MAX_INVOICE_LINES)) {
      throw new HttpError(413, `Tally voucher export is limited to ${MAX_INVOICE_LINES} lines per invoice`);
    }
    messages = makeBoundedXml(data, (invoice) => voucherXml(invoice, tallyLedgerConfig()), {
      reportName: 'Vouchers', namespace: config.namespace,
    });
  } else {
    throw new HttpError(400, 'Invalid type. Use: invoices');
  }

  const xml = messages;
  await audit(req, 'tallyExport', type, null, { count: data.length, from, to, version });
  res.set('Content-Type', 'application/xml; charset=utf-8');
  res.send(xml);
}

async function syncToTally(req, res) {
  const { endpoint, data, version = 'prime2.1' } = req.body;
  const axios = require('axios');
  let agents = null;

  try {
    if (typeof data !== 'string' || !data.trim()) {
      throw new HttpError(400, 'Provide the XML to push in the `data` field');
    }
    if (Buffer.byteLength(data, 'utf8') > MAX_TALLY_XML_BYTES) {
      throw new HttpError(400, 'Tally XML is larger than 5 MB — split the export into smaller batches');
    }
    const config = getTallyConfig(version);
    agents = await resolveAllowedTallyEndpoint(endpoint || env.TALLY_ENDPOINT);
    const tallyEndpoint = agents.url;

    // Redirects and environment proxies are disabled. The custom agent pins
    // DNS to the private address validated above, closing DNS-rebinding SSRF.
    const response = await axios.post(tallyEndpoint, data, {
      headers: { 'Content-Type': 'application/xml' },
      timeout: 30000,
      maxRedirects: 0,
      maxContentLength: MAX_TALLY_XML_BYTES,
      maxBodyLength: MAX_TALLY_XML_BYTES,
      httpAgent: agents.httpAgent,
      httpsAgent: agents.httpsAgent,
      proxy: false,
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
      note: 'Ensure Tally is running on the configured private host and port, and the ledger names match.',
    });
  } finally {
    agents?.httpAgent.destroy();
    agents?.httpsAgent.destroy();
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
  assertAllowedTallyEndpoint, resolveAllowedTallyEndpoint, dateFilter, boundedVoucherDateFilter,
};
