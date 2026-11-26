'use strict';

// ABC-XYZ / EOQ inventory analysis, adapted from the FerroxLabs Inventory
// Manager and hamzabellouch WMS skills and cross-checked against the public
// ABC-XYZ-EOQ project on GitHub.
//
// Everything is computed from the EXISTING immutable StockLedger — no new
// stock pool, no ledger writes, no warehouse/bin schema change. The screen is
// decision support: it tells a store keeper what to count and how much to
// order, but never posts a movement.

const MAX_ITEMS = 1000;
const MAX_MOVEMENTS = 30000;
const MONTHS = 12;
const ORDERING_COST = 500; // ₹ per purchase order — a planning assumption, shown in the response
const HOLDING_RATE = 0.20; // 20% of item value per year
const SERVICE_Z = 1.65; // ~95% cycle service level
const DEFAULT_LEAD_TIME_DAYS = 7;

const num = (v) => Number(v == null ? 0 : v);
const round = (v, places = 2) => {
  const f = 10 ** places;
  return Math.round(num(v) * f) / f;
};

function monthKey(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function monthsBack(count, asOf) {
  const keys = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(asOf.getFullYear(), asOf.getMonth() - i, 1);
    keys.push(monthKey(d));
  }
  return keys;
}

function stddev(values) {
  if (values.length < 2) return 0;
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function xyzOf(monthly) {
  const active = monthly.filter((v) => v > 0);
  if (active.length < 2) return { cls: null, cv: null, note: 'not enough monthly history' };
  const mean = active.reduce((s, v) => s + v, 0) / active.length;
  const cv = mean > 0 ? stddev(active) / mean : 0;
  return { cls: cv <= 0.5 ? 'X' : cv <= 1 ? 'Y' : 'Z', cv: round(cv, 3), note: null };
}

async function buildInventoryAbc(db, asOf = new Date()) {
  const keys = monthsBack(MONTHS, asOf);
  const from = new Date(asOf.getFullYear(), asOf.getMonth() - (MONTHS - 1), 1);

  const [items, movements] = await Promise.all([
    db.item.findMany({
      where: { isActive: true },
      select: {
        id: true, code: true, name: true, type: true,
        currentStock: true, minStock: true, purchaseRate: true,
        uom: { select: { code: true } },
      },
      orderBy: { code: 'asc' },
      take: MAX_ITEMS,
    }),
    db.stockLedger.findMany({
      where: { ownerType: 'COMPANY', date: { gte: from } },
      select: { itemId: true, date: true, qtyOut: true },
      orderBy: { date: 'asc' },
      take: MAX_MOVEMENTS + 1,
    }),
  ]);

  const truncated = movements.length > MAX_MOVEMENTS;
  const rows = truncated ? movements.slice(0, MAX_MOVEMENTS) : movements;
  const byItem = new Map();
  for (const move of rows) {
    const out = num(move.qtyOut);
    if (!move.itemId || !(out > 0)) continue;
    const key = monthKey(move.date);
    if (!key) continue;
    const entry = byItem.get(move.itemId) || { monthly: Object.fromEntries(keys.map((k) => [k, 0])) };
    if (entry.monthly[key] == null) entry.monthly[key] = 0;
    entry.monthly[key] = round(entry.monthly[key] + out, 3);
    byItem.set(move.itemId, entry);
  }

  const totalQtyByItem = new Map();
  for (const [itemId, entry] of byItem) {
    totalQtyByItem.set(itemId, Object.values(entry.monthly).reduce((s, v) => s + num(v), 0));
  }
  const annualValueByItem = new Map();
  for (const item of items) {
    annualValueByItem.set(item.id, round((totalQtyByItem.get(item.id) || 0) * num(item.purchaseRate), 2));
  }
  const ranked = [...items].sort((a, b) => annualValueByItem.get(b.id) - annualValueByItem.get(a.id));
  const grandTotal = ranked.reduce((s, i) => s + annualValueByItem.get(i.id), 0);

  // Use the cumulative share BEFORE the current item: the highest-value item
  // must not become "C" just because it alone accounts for >70% of consumption.
  let cumulativeBefore = 0;
  const classByItem = new Map();
  for (const item of ranked) {
    const shareBefore = grandTotal > 0 ? cumulativeBefore / grandTotal : 0;
    classByItem.set(item.id, shareBefore < 0.70 ? 'A' : shareBefore < 0.90 ? 'B' : 'C');
    cumulativeBefore += annualValueByItem.get(item.id);
  }

  const results = ranked.map((item) => {
    const entry = byItem.get(item.id) || { monthly: Object.fromEntries(keys.map((k) => [k, 0])) };
    const monthly = keys.map((key) => round(entry.monthly[key] || 0, 3));
    const annualQty = round(monthly.reduce((s, v) => s + v, 0), 3);
    const unitCost = num(item.purchaseRate);
    const annualValue = annualValueByItem.get(item.id);
    const avgDaily = round(annualQty / 365, 3);
    const xyz = xyzOf(monthly);
    const monthlySigma = stddev(monthly.filter((v) => v > 0));
    const dailySigma = round(monthlySigma / Math.sqrt(30), 3);
    const safetyStock = round(SERVICE_Z * dailySigma * Math.sqrt(DEFAULT_LEAD_TIME_DAYS), 3);
    const reorderPoint = round(avgDaily * DEFAULT_LEAD_TIME_DAYS + safetyStock, 3);
    const eoq = unitCost > 0 && annualQty > 0
      ? round(Math.sqrt((2 * annualQty * ORDERING_COST) / (HOLDING_RATE * unitCost)), 3)
      : 0;
    const abc = classByItem.get(item.id);
    return {
      itemId: item.id,
      code: item.code,
      name: item.name,
      type: item.type,
      uom: item.uom ? item.uom.code : null,
      abc,
      xyz: xyz.cls,
      variabilityNote: xyz.note,
      annualQty,
      annualValue,
      valueShare: grandTotal > 0 ? round((annualValue / grandTotal) * 100, 2) : 0,
      monthly,
      avgDailyQty: avgDaily,
      safetyStock,
      reorderPoint,
      eoq,
      currentStock: round(item.currentStock, 3),
      minStock: round(item.minStock, 3),
      // ABC cycle-count cadence from the Inventory Manager skill
      cycleCount: abc === 'A' ? 'weekly' : abc === 'B' ? 'monthly' : 'quarterly',
    };
  });

  const totals = {
    items: results.length,
    annualConsumptionValue: round(grandTotal, 2),
    aItems: results.filter((r) => r.abc === 'A').length,
    bItems: results.filter((r) => r.abc === 'B').length,
    cItems: results.filter((r) => r.abc === 'C').length,
    belowReorderPoint: results.filter((r) => r.reorderPoint > 0 && r.currentStock <= r.reorderPoint).length,
  };
  const warnings = [];
  if (truncated) warnings.push(`Only the first ${MAX_MOVEMENTS} stock movements were analysed — the classification may be incomplete.`);
  if (!results.some((r) => r.annualQty > 0)) {
    warnings.push('No company stock-out movements were found in the last 12 months. Record dispatches/production before trusting this plan.');
  }
  if (results.some((r) => r.variabilityNote)) {
    warnings.push('Items with fewer than two active months have no XYZ class — their safety stock uses zero variability.');
  }
  warnings.push(`EOQ assumes ₹${ORDERING_COST} per order and ${HOLDING_RATE * 100}% annual holding cost; adjust these assumptions for your plant before ordering.`);

  return {
    asOf: asOf.toISOString(),
    months: keys,
    assumptions: {
      months: MONTHS, orderingCost: ORDERING_COST, holdingRate: HOLDING_RATE,
      serviceLevelZ: SERVICE_Z, leadTimeDays: DEFAULT_LEAD_TIME_DAYS,
    },
    items: results,
    totals,
    warnings,
  };
}

module.exports = { buildInventoryAbc };
