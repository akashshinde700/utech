'use strict';

const prisma = require('../config/prisma');
const HttpError = require('../utils/httpError');
const { nextNumber } = require('../utils/numbering');
const { audit } = require('../utils/audit');
const { buildPurchaseSuggestions } = require('../services/purchaseSuggestions');
const { buildLines, calcTotals, INCLUDE } = require('./purchase.controller');

const todayLocal = () => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
};

async function list(_req, res) {
  res.json(await buildPurchaseSuggestions(prisma));
}

/**
 * Turn selected low-stock suggestions into ONE draft Purchase Order.
 * Nothing is auto-approved and no stock moves: the PO still goes through the
 * normal approval → GRN flow, so this is a shortcut, not a bypass.
 */
async function createPurchaseOrder(req, res) {
  const { partyId, items, notes } = req.body;
  const party = await prisma.party.findUnique({ where: { id: partyId } });
  if (!party || !party.isActive) throw new HttpError(400, 'Select an active vendor');
  if (party.type === 'CUSTOMER') throw new HttpError(400, 'Select a vendor, not a customer');

  const ids = [...new Set(items.map((i) => Number(i.itemId)))];
  const itemRows = await prisma.item.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, purchaseRate: true, gstRate: true },
  });
  const itemMap = new Map(itemRows.map((i) => [i.id, i]));
  const lines = items.map((line) => {
    const item = itemMap.get(Number(line.itemId));
    if (!item) throw new HttpError(400, `Item ${line.itemId} no longer exists`);
    return {
      itemId: item.id,
      description: item.name,
      qty: Number(line.qty),
      rate: Number(line.rate != null ? line.rate : item.purchaseRate || 0),
      gstRate: Number(line.gstRate != null ? line.gstRate : (item.gstRate || 0)),
    };
  });
  if (lines.some((l) => !(l.rate > 0))) {
    throw new HttpError(400, 'Enter a purchase rate for every line before creating the order');
  }

  const number = await nextNumber('purchaseOrder', 'PO');
  const totals = calcTotals(lines);
  const po = await prisma.purchaseOrder.create({
    data: {
      partyId,
      date: req.body.date || todayLocal(),
      number,
      notes: notes || null,
      ...totals,
      status: 'PENDING_APPROVAL',
      lines: { create: buildLines(lines) },
    },
    include: INCLUDE,
  });
  await audit(req, 'create', 'PurchaseOrder', po.id, { number, total: totals.total, source: 'reorder-suggestions' });
  res.status(201).json(po);
}

module.exports = { list, createPurchaseOrder };
