'use strict';

/**
 * Database-side, bounded-memory integrity scan.
 *
 *   npm run db:check-integrity
 *
 * Ledger/payment totals are aggregated by MySQL. Detail tables are read in
 * stable id-keyset pages, and orphan checks use database-side LEFT JOINs. Only the
 * first twenty examples per check are retained for display; counts are complete.
 * The scan is read-only and returns exit code 1 when any drift is found.
 */

const PAGE_SIZE = 1000;
const SAMPLE_LIMIT = 20;
const quantity = (value) => Math.round(Number(value || 0) * 1000) / 1000;
const money = (value) => Math.round(Number(value || 0) * 100) / 100;

async function forEachPage(model, select, visitPage) {
  let cursorId;
  while (true) {
    const rows = await model.findMany({
      select,
      orderBy: { id: 'asc' },
      take: PAGE_SIZE,
      ...(cursorId == null ? {} : { cursor: { id: cursorId }, skip: 1 }),
    });
    if (!rows.length) break;
    // Related aggregates are scoped to this page so application memory stays
    // bounded even when invoices and ledger rows grow for years.
    await visitPage(rows);
    cursorId = rows[rows.length - 1].id;
    if (rows.length < PAGE_SIZE) break;
  }
}

function section(id, label) {
  return {
    id, label, count: 0, findings: [],
    add(finding) {
      this.count += 1;
      if (this.findings.length < SAMPLE_LIMIT) this.findings.push(finding);
    },
  };
}

const ORPHAN_RELATIONS = [
  { label: 'BomItem.itemId -> Item', table: 'BomItem', column: 'itemId', parent: 'Item' },
  { label: 'SalesReturnLine.invoiceLineId -> InvoiceLine', table: 'SalesReturnLine', column: 'invoiceLineId', parent: 'InvoiceLine' },
  { label: 'PurchaseReturnLine.grnLineId -> GrnLine', table: 'PurchaseReturnLine', column: 'grnLineId', parent: 'GrnLine' },
  { label: 'Jobcard.itemId -> Item', table: 'Jobcard', column: 'itemId', parent: 'Item' },
  { label: 'Project.partyId -> Party', table: 'Project', column: 'partyId', parent: 'Party' },
  { label: 'DispatchChallan.invoiceId -> Invoice', table: 'DispatchChallan', column: 'invoiceId', parent: 'Invoice' },
  { label: 'User.partyId -> Party (vendor portal login)', table: 'User', column: 'partyId', parent: 'Party' },
];

function assertSafeIdentifier(name) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(name || ''))) {
    throw new Error(`Unsafe SQL identifier: ${name}`);
  }
  return name;
}

async function inspectOrphans(prisma) {
  const result = section('orphans', 'Logical foreign keys with no constraint behind them');
  for (const relation of ORPHAN_RELATIONS) {
    const table = assertSafeIdentifier(relation.table);
    const parent = assertSafeIdentifier(relation.parent);
    const column = assertSafeIdentifier(relation.column);
    const from = `\`${table}\` child LEFT JOIN \`${parent}\` parent ON child.\`${column}\` = parent.\`id\``;
    const where = `child.\`${column}\` IS NOT NULL AND parent.\`id\` IS NULL`;
    const [countRows, samples] = await Promise.all([
      prisma.$queryRawUnsafe(`SELECT COUNT(*) AS count FROM ${from} WHERE ${where}`),
      prisma.$queryRawUnsafe(`SELECT child.\`id\` AS rowId, child.\`${column}\` AS value FROM ${from} WHERE ${where} ORDER BY child.\`id\` LIMIT ${SAMPLE_LIMIT}`),
    ]);
    const count = Number(countRows[0]?.count || 0);
    if (!count) continue;
    result.count += count;
    for (const row of samples) {
      if (result.findings.length >= SAMPLE_LIMIT) break;
      result.findings.push({ reference: relation.label, rowId: row.rowId, column: relation.column, value: Number(row.value) });
    }
  }
  return result;
}

async function collect(prisma) {
  const [itemCount, ledgerCount, invoiceCount] = await Promise.all([
    prisma.item.count(),
    prisma.stockLedger.count(),
    prisma.invoice.count(),
  ]);

  const stock = section('stock', 'Item.currentStock vs company stock ledger');
  await forEachPage(prisma.item, { id: true, code: true, name: true, currentStock: true }, async (items) => {
    const sums = await prisma.stockLedger.groupBy({
      by: ['itemId'],
      where: { ownerType: 'COMPANY', itemId: { in: items.map((item) => item.id) } },
      _sum: { qtyIn: true, qtyOut: true },
    });
    const stockByItem = new Map(sums.map((row) => [
      Number(row.itemId),
      quantity(Number(row._sum.qtyIn || 0) - Number(row._sum.qtyOut || 0)),
    ]));
    for (const item of items) {
      const stored = quantity(item.currentStock);
      const derived = stockByItem.get(Number(item.id)) || 0;
      if (stored !== derived) stock.add({ itemId: item.id, code: item.code, name: item.name, stored, derived, diff: quantity(stored - derived) });
    }
  });

  const payments = section('payments', 'Invoice.amountPaid vs recorded payments');
  const invoiceStatus = section('invoice-status', 'Invoice status vs amount paid');
  await forEachPage(prisma.invoice, { id: true, number: true, total: true, amountPaid: true, status: true }, async (invoices) => {
    const paymentSums = await prisma.invoicePayment.groupBy({
      by: ['invoiceId'],
      where: { invoiceId: { in: invoices.map((invoice) => invoice.id) } },
      _sum: { amount: true },
    });
    const paidByInvoice = new Map(paymentSums.map((row) => [
      Number(row.invoiceId), money(row._sum.amount),
    ]));
    for (const invoice of invoices) {
      const stored = money(invoice.amountPaid);
      const derived = paidByInvoice.get(Number(invoice.id)) || 0;
      if (stored !== derived) payments.add({ invoiceId: invoice.id, number: invoice.number, stored, derived, diff: money(stored - derived) });

      const total = money(invoice.total);
      if (stored > total) invoiceStatus.add({ invoiceId: invoice.id, number: invoice.number, issue: 'paid more than total', total, paid: stored });
      else if (invoice.status === 'PAID' && stored < total) invoiceStatus.add({ invoiceId: invoice.id, number: invoice.number, issue: 'marked PAID but not fully paid', total, paid: stored });
      else if (invoice.status === 'PARTIALLY_PAID' && stored <= 0) invoiceStatus.add({ invoiceId: invoice.id, number: invoice.number, issue: 'marked PARTIALLY_PAID with no payment', total, paid: stored });
    }
  });

  const customerLots = section('customer-lots', 'Customer material lots vs their ledger');
  await forEachPage(prisma.customerMaterialLot, { id: true, inwardNumber: true }, async (lots) => {
    const lotSums = await prisma.stockLedger.groupBy({
      by: ['customerMaterialLotId'],
      where: { customerMaterialLotId: { in: lots.map((lot) => lot.id) } },
      _sum: { qtyIn: true, qtyOut: true },
    });
    const stockByLot = new Map(lotSums.map((row) => [
      Number(row.customerMaterialLotId),
      quantity(Number(row._sum.qtyIn || 0) - Number(row._sum.qtyOut || 0)),
    ]));
    for (const lot of lots) {
      const derived = stockByLot.get(Number(lot.id)) || 0;
      if (derived < 0) customerLots.add({ lotId: lot.id, inwardNumber: lot.inwardNumber, derived, issue: 'ledger sums below zero' });
    }
  });

  const orphans = await inspectOrphans(prisma);
  const checks = [stock, payments, invoiceStatus, customerLots, orphans].map((check) => ({
    id: check.id, label: check.label, count: check.count,
    status: check.count === 0 ? 'OK' : 'DRIFT', findings: check.findings,
  }));

  return { counts: { items: itemCount, ledger: ledgerCount, invoices: invoiceCount }, checks };
}

function report(data) {
  return { ok: data.checks.every((check) => check.status === 'OK'), checks: data.checks };
}

async function main() {
  const prisma = require('../src/config/prisma');
  const data = await collect(prisma);
  const result = report(data);
  console.log(`Integrity check — ${data.counts.items} items, ${data.counts.ledger} ledger rows, ${data.counts.invoices} invoices\n`);
  for (const check of result.checks) {
    console.log(`  [${check.status === 'OK' ? 'OK   ' : 'DRIFT'}] ${check.label}${check.count ? ` — ${check.count}` : ''}`);
    for (const finding of check.findings) console.log(`           ${JSON.stringify(finding)}`);
    if (check.count > check.findings.length) console.log(`           … and ${check.count - check.findings.length} more`);
  }

  if (result.ok) {
    console.log('\nEvery checked total matches the rows it is derived from.');
  } else {
    console.log('\nSomething does not add up. Nothing was changed — the ledger is the record of what happened,');
    console.log('so a drifting cache needs a decision (and usually an ADJUSTMENT entry), not a silent overwrite.');
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main()
    .catch((error) => { console.error(error.message); process.exitCode = 1; })
    .finally(async () => {
      try { await require('../src/config/prisma').$disconnect(); } catch { /* nothing to close */ }
    });
}

module.exports = { collect, report, forEachPage, inspectOrphans };
