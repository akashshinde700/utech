'use strict';

// ERPNext-style production plan: demand from open job cards and pending back
// orders, exploded through the BOM into raw-material requirements.
//
// This is a READ-ONLY planning view. It does not reserve stock, create work
// orders or post movements — the shop floor still does that through the
// existing jobcard/production endpoints. Keeping it read-only is deliberate:
// an ERP "plan" that silently books inventory would be far more dangerous than
// one that requires a human to act on it.

const LIMIT = 500; // a plan is a screen, not an unbounded export

const num = (v) => Number(v == null ? 0 : v);
const round3 = (v) => Math.round(num(v) * 1000) / 1000;
const positive = (v) => Math.max(0, round3(v));

async function buildProductionPlan(db) {
  const [jobcards, backOrders, items] = await Promise.all([
    db.jobcard.findMany({
      where: { status: { in: ['DRAFT', 'IN_PROGRESS', 'ON_HOLD', 'REVERTED'] } },
      select: { id: true, number: true, itemId: true, qtyOrdered: true, qtyProduced: true, status: true },
      orderBy: { date: 'asc' },
      take: LIMIT + 1,
    }),
    db.backOrder.findMany({
      where: { status: { in: ['PENDING', 'PARTIALLY_FULFILLED'] } },
      select: {
        id: true, number: true, partyId: true,
        lines: { select: { itemId: true, qtyOrdered: true, qtyFulfilled: true } },
      },
      orderBy: { date: 'asc' },
      take: LIMIT + 1,
    }),
    db.item.findMany({
      where: { isActive: true },
      select: { id: true, code: true, name: true, currentStock: true, minStock: true },
      take: 2000,
    }),
  ]);

  const byItem = new Map();
  const bump = (itemId, qty, source) => {
    if (!itemId || !(qty > 0)) return;
    const entry = byItem.get(itemId) || { itemId, pendingQty: 0, jobcards: [], backOrders: [] };
    entry.pendingQty = round3(entry.pendingQty + qty);
    entry[source === 'jobcard' ? 'jobcards' : 'backOrders'].push(itemId);
    byItem.set(itemId, entry);
  };

  for (const jc of jobcards) {
    bump(jc.itemId, positive(num(jc.qtyOrdered) - num(jc.qtyProduced)), 'jobcard');
  }
  for (const bo of backOrders) {
    for (const line of bo.lines || []) {
      bump(line.itemId, positive(num(line.qtyOrdered) - num(line.qtyFulfilled)), 'backOrder');
    }
  }

  const itemMap = new Map(items.map((i) => [i.id, i]));
  const bomRows = byItem.size
    ? await db.bom.findMany({
      where: { finishedItemId: { in: [...byItem.keys()] } },
      include: { items: { include: { item: { select: { id: true, code: true, name: true, currentStock: true } } } } },
      take: LIMIT + 1,
    })
    : [];
  const bomByFinished = new Map();
  for (const bom of bomRows) {
    if (!bomByFinished.has(bom.finishedItemId)) bomByFinished.set(bom.finishedItemId, bom);
  }

  const demand = [];
  const materialMap = new Map();
  const warnings = [];
  if (jobcards.length > LIMIT || backOrders.length > LIMIT) {
    warnings.push(`Only the first ${LIMIT} open documents were considered — narrow the plan before acting on it.`);
  }

  for (const entry of byItem.values()) {
    const item = itemMap.get(entry.itemId);
    const bom = bomByFinished.get(entry.itemId);
    demand.push({
      itemId: entry.itemId,
      code: item ? item.code : null,
      name: item ? item.name : `Item ${entry.itemId}`,
      pendingQty: entry.pendingQty,
      onHandQty: item ? round3(item.currentStock) : 0,
      jobcardCount: entry.jobcards.length,
      backOrderCount: entry.backOrders.length,
      bomCode: bom ? bom.code : null,
    });
    if (!bom) {
      warnings.push(`No BOM is linked to ${item ? item.code || item.name : entry.itemId} — its materials are not included in this plan.`);
      continue;
    }
    for (const line of bom.items || []) {
      if (!line.itemId) continue;
      const required = round3(entry.pendingQty * num(line.qty));
      const existing = materialMap.get(line.itemId) || {
        itemId: line.itemId,
        code: line.item && line.item.code ? line.item.code : null,
        name: line.item ? line.item.name : `Item ${line.itemId}`,
        requiredQty: 0,
        onHandQty: line.item ? round3(line.item.currentStock) : 0,
        boms: [],
      };
      existing.requiredQty = round3(existing.requiredQty + required);
      if (!existing.boms.includes(bom.code)) existing.boms.push(bom.code);
      materialMap.set(line.itemId, existing);
    }
  }

  const materials = [...materialMap.values()]
    .map((m) => ({ ...m, shortQty: positive(m.requiredQty - m.onHandQty) }))
    .sort((a, b) => b.shortQty - a.shortQty || String(a.name).localeCompare(String(b.name)));

  return {
    demand: demand.sort((a, b) => b.pendingQty - a.pendingQty),
    materials,
    totals: {
      finishedItems: demand.length,
      pendingQty: round3(demand.reduce((s, d) => s + d.pendingQty, 0)),
      materialLines: materials.length,
      shortLines: materials.filter((m) => m.shortQty > 0).length,
    },
    warnings,
  };
}

module.exports = { buildProductionPlan };
