'use strict';

// ERPNext-style receivables ageing. Buckets are relative to the invoice due
// date (not the invoice date), because that is what a collections team works
// from. Only OPEN balances are included; an invoice's own status is not enough
// because PARTIALLY_PAID can still carry a large balance.

const LIMIT = 5000;
const ZERO = () => ({ current: 0, '1-30': 0, '31-60': 0, '61-90': 0, '90+': 0, total: 0 });
const num = (v) => Number(v == null ? 0 : v);
const round2 = (v) => Math.round(num(v) * 100) / 100;
const DAY = 24 * 60 * 60 * 1000;

function bucketFor(daysPastDue) {
  if (daysPastDue <= 0) return 'current';
  if (daysPastDue <= 30) return '1-30';
  if (daysPastDue <= 60) return '31-60';
  if (daysPastDue <= 90) return '61-90';
  return '90+';
}

async function buildReceivablesAging(db, asOf = new Date()) {
  const invoices = await db.invoice.findMany({
    where: {
      status: { in: ['ISSUED', 'PARTIALLY_PAID', 'OVERDUE'] },
      dueDate: { not: null },
    },
    select: {
      id: true, number: true, date: true, dueDate: true, total: true, amountPaid: true,
      partyId: true,
      party: { select: { id: true, code: true, name: true } },
    },
    orderBy: { dueDate: 'asc' },
    take: LIMIT + 1,
  });
  const truncated = invoices.length > LIMIT;
  const rows = truncated ? invoices.slice(0, LIMIT) : invoices;

  const byParty = new Map();
  const totals = ZERO();
  let openInvoices = 0;

  for (const inv of rows) {
    const balance = round2(num(inv.total) - num(inv.amountPaid));
    if (balance <= 0) continue;
    openInvoices += 1;
    const days = Math.floor((asOf.getTime() - new Date(inv.dueDate).getTime()) / DAY);
    const bucket = bucketFor(days);
    const partyId = inv.partyId;
    const entry = byParty.get(partyId) || {
      partyId,
      code: inv.party ? inv.party.code : '',
      name: inv.party ? inv.party.name : 'Unknown party',
      buckets: ZERO(),
      invoices: [],
    };
    entry.buckets[bucket] = round2(entry.buckets[bucket] + balance);
    entry.buckets.total = round2(entry.buckets.total + balance);
    entry.invoices.push({
      id: inv.id, number: inv.number, dueDate: inv.dueDate, balance, daysPastDue: days, bucket,
    });
    byParty.set(partyId, entry);
    totals[bucket] = round2(totals[bucket] + balance);
    totals.total = round2(totals.total + balance);
  }

  const parties = [...byParty.values()]
    .map((p) => ({ ...p, invoices: p.invoices.sort((a, b) => b.daysPastDue - a.daysPastDue) }))
    .sort((a, b) => b.buckets.total - a.buckets.total);

  return {
    asOf: asOf.toISOString(),
    buckets: [
      { key: 'current', label: 'Not yet due' },
      { key: '1-30', label: '1–30 days' },
      { key: '31-60', label: '31–60 days' },
      { key: '61-90', label: '61–90 days' },
      { key: '90+', label: 'Over 90 days' },
    ],
    parties,
    totals,
    openInvoices,
    warnings: truncated ? [`Only the first ${LIMIT} open invoices were analysed — the totals are incomplete.`] : [],
  };
}

module.exports = { buildReceivablesAging, bucketFor };
