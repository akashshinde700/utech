'use strict';

// ERPNext-inspired purchase suggestions: the low-stock list enriched with the
// last accepted purchase rate and supplier, so a store keeper can turn a
// shortage into a purchase order instead of just staring at a warning.
//
// Read-only. Creating the PO is a separate, explicit action with its own
// permission (purchase.create) and validation.

const num = (v) => Number(v == null ? 0 : v);
const round3 = (v) => Math.round(num(v) * 1000) / 1000;
const round2 = (v) => Math.round(num(v) * 100) / 100;
const LIMIT = 1000;
const USAGE_DAYS = 180;
const SERVICE_Z = 1.65;
const DEFAULT_LEAD_TIME_DAYS = 7;

function stddev(values) {
  if (values.length < 2) return 0;
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  return Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / (values.length - 1));
}

async function buildPurchaseSuggestions(db) {
  const items = await db.item.findMany({
    where: { isActive: true },
    select: {
      id: true, code: true, name: true, currentStock: true, minStock: true,
      purchaseRate: true, gstRate: true,
      uom: { select: { code: true } },
    },
    take: LIMIT,
  });

  const lowItems = items.filter((i) => num(i.minStock) > 0 && num(i.currentStock) <= num(i.minStock));
  if (!lowItems.length) return { suggestions: [], totals: { lowItems: 0 }, warnings: [] };

  const ids = lowItems.map((i) => i.id);
  // One query for the whole list, newest first; the first row per item is the
  // last accepted receipt. No per-item query storm.
  const lines = await db.grnLine.findMany({
    where: { itemId: { in: ids }, grn: { status: 'ACCEPTED' } },
    select: {
      itemId: true, rate: true, qtyAccepted: true,
      grn: { select: { date: true, partyId: true, po: { select: { date: true } }, party: { select: { id: true, name: true, type: true } } } },
    },
    orderBy: { id: 'desc' },
    take: LIMIT,
  });
  const lastByItem = new Map();
  for (const line of lines) {
    if (!lastByItem.has(line.itemId) && num(line.qtyAccepted) > 0) lastByItem.set(line.itemId, line);
  }

  // Reorder Point = average daily usage × lead time + safety stock (Inventory
  // Manager / WMS skill). Read the last six months of company stock-outs in ONE
  // query — a per-item loop here would be an N+1 on the stockiest screens.
  const since = new Date(Date.now() - USAGE_DAYS * 24 * 60 * 60 * 1000);
  const movements = await db.stockLedger.findMany({
    where: { itemId: { in: ids }, ownerType: 'COMPANY', date: { gte: since } },
    select: { itemId: true, date: true, qtyOut: true },
    orderBy: { date: 'asc' },
    take: 5000,
  });
  const usageByItem = new Map();
  for (const move of movements) {
    const out = num(move.qtyOut);
    if (!move.itemId || !(out > 0)) continue;
    const key = move.date ? `${new Date(move.date).getFullYear()}-${new Date(move.date).getMonth()}` : 'unknown';
    const entry = usageByItem.get(move.itemId) || { total: 0, months: {} };
    entry.total += out;
    entry.months[key] = (entry.months[key] || 0) + out;
    usageByItem.set(move.itemId, entry);
  }

  const suggestions = lowItems.map((item) => {
    const last = lastByItem.get(item.id);
    const short = round3(num(item.minStock) - num(item.currentStock));
    const usage = usageByItem.get(item.id);
    const avgDailyUsage = usage ? round3(usage.total / USAGE_DAYS) : 0;
    // Lead time from purchase order to accepted GRN when it was recorded;
    // otherwise a conservative one-week planning default.
    const poDate = last && last.grn && last.grn.po ? new Date(last.grn.po.date) : null;
    const grnDate = last && last.grn ? new Date(last.grn.date) : null;
    const observedLead = poDate && grnDate && !Number.isNaN(poDate.getTime()) && !Number.isNaN(grnDate.getTime())
      ? Math.max(1, Math.round((grnDate - poDate) / 86400000))
      : 0;
    const leadTimeDays = observedLead > 0 && observedLead < 365 ? observedLead : DEFAULT_LEAD_TIME_DAYS;
    const monthlyValues = usage ? Object.values(usage.months) : [];
    const dailySigma = monthlyValues.length >= 2 ? stddev(monthlyValues) / Math.sqrt(30) : 0;
    const safetyStock = round3(SERVICE_Z * dailySigma * Math.sqrt(leadTimeDays));
    const reorderPoint = round3(avgDailyUsage * leadTimeDays + safetyStock);
    const hasHistory = avgDailyUsage > 0;
    // Reorder up to the higher of twice the reorder level (current rule) and
    // the computed reorder point. With no history this is exactly the old
    // minStock × 2 suggestion, so existing users see no behaviour change.
    const targetStock = Math.max(round3(num(item.minStock) * 2), reorderPoint);
    const suggestedQty = Math.max(round3(targetStock - num(item.currentStock)), short, 0.001);
    return {
      itemId: item.id,
      code: item.code,
      name: item.name,
      uom: item.uom ? item.uom.code : null,
      currentStock: round3(item.currentStock),
      minStock: round3(item.minStock),
      shortQty: short,
      suggestedQty,
      method: hasHistory ? 'lead-time ROP' : 'reorder level',
      avgDailyUsage,
      leadTimeDays,
      safetyStock,
      reorderPoint,
      rate: round2(last && last.rate != null ? last.rate : num(item.purchaseRate)),
      rateSource: last && last.rate != null ? 'last GRN' : (item.purchaseRate ? 'item master' : 'none'),
      gstRate: num(item.gstRate),
      vendorId: last && last.grn && last.grn.party ? last.grn.party.id : null,
      vendorName: last && last.grn && last.grn.party ? last.grn.party.name : null,
      lastPurchaseDate: last && last.grn ? last.grn.date : null,
    };
  }).sort((a, b) => b.shortQty - a.shortQty || String(a.code).localeCompare(String(b.code)));

  return {
    suggestions,
    totals: {
      lowItems: suggestions.length,
      estimatedValue: round2(suggestions.reduce((s, r) => s + r.suggestedQty * r.rate, 0)),
    },
    warnings: items.length >= LIMIT ? ['Item list was capped — suggestions may be incomplete.'] : [],
  };
}

module.exports = { buildPurchaseSuggestions };
