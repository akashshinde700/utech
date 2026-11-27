'use strict';

const prisma = require('../config/prisma');
const HttpError = require('../utils/httpError');
const { audit } = require('../utils/audit');
const { notifyUsers } = require('../utils/notify');
const { buildScorecard } = require('../services/vendorScorecard');

// Vendor portal — the external vendor's view of the ERP, scoped entirely to
// the party their login is bound to. Feature set adopted from the reviewed
// vendor-portal repositories: summary tiles, purchase-order monitoring with
// acknowledgment, work-order visibility and an automated scorecard.
//
// Deliberately separate from /purchase-orders and /vendor-work-orders: those
// internal endpoints show every vendor to staff; here every query carries the
// vendor's own partyId, so widening a permission can never leak another
// vendor's documents.

function requireVendorParty(req) {
  const partyId = req.user && req.user.partyId;
  if (partyId == null) {
    // 400, not 403: the caller's permissions may be perfectly fine — the
    // account is simply not configured for the portal (a SUPERADMIN with no
    // party binding). Denial-by-permission stays requirePermission's job.
    throw new HttpError(400, 'This login is not bound to a vendor party. Ask the admin to link your user to a party.');
  }
  return partyId;
}

const PO_VISIBLE = ['APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED'];

async function summary(req, res) {
  const partyId = requireVendorParty(req);
  const [openPos, awaitingAck, receipts, openVwos, scorecard] = await Promise.all([
    prisma.purchaseOrder.count({ where: { partyId, status: { in: PO_VISIBLE } } }),
    prisma.purchaseOrder.count({ where: { partyId, status: 'APPROVED', acknowledgedAt: null } }),
    prisma.gRN.count({ where: { partyId, status: { in: ['ACCEPTED', 'PENDING'] } } }),
    prisma.vendorWorkOrder.count({ where: { partyId, status: { not: 'CLOSED' } } }),
    buildScorecard(prisma, partyId),
  ]);
  res.json({
    openPurchaseOrders: openPos,
    awaitingAcknowledgment: awaitingAck,
    goodsReceipts: receipts,
    openWorkOrders: openVwos,
    grade: scorecard.grade,
    riskBand: scorecard.riskBand,
  });
}

const PO_INCLUDE = {
  lines: true,
  grns: { select: { id: true, number: true, status: true, date: true } },
};

async function purchaseOrders(req, res) {
  const partyId = requireVendorParty(req);
  const rows = await prisma.purchaseOrder.findMany({
    where: { partyId, status: { in: PO_VISIBLE } },
    include: PO_INCLUDE,
    orderBy: [{ date: 'desc' }, { id: 'desc' }],
    take: 200,
  });
  res.json({ items: rows });
}

// The vendor accepts an order. One-way: acknowledging is recorded once with a
// timestamp, audited, and buyers are notified. Only live orders can be
// acknowledged — acknowledging a cancelled order would rewrite history.
async function acknowledge(req, res) {
  const partyId = requireVendorParty(req);
  const id = parseInt(req.params.id, 10);
  const po = await prisma.purchaseOrder.findUnique({
    where: { id },
    include: { party: { select: { id: true, name: true } } },
  });
  if (!po || po.partyId !== partyId) throw new HttpError(404, 'Purchase order not found for your account');
  if (!PO_VISIBLE.includes(po.status)) {
    throw new HttpError(400, `Cannot acknowledge an order in ${po.status} status`);
  }
  if (po.acknowledgedAt) throw new HttpError(400, 'This order is already acknowledged');

  const updated = await prisma.purchaseOrder.update({
    where: { id },
    data: { acknowledgedAt: new Date() },
    select: { id: true, number: true, acknowledgedAt: true },
  });
  await audit(req, 'acknowledge', 'PurchaseOrder', id, { number: po.number });
  await notifyUsers(['Admin', 'Plant Head', 'MANAGER'], {
    type: 'PO_ACKNOWLEDGED',
    title: `${po.number} acknowledged by ${po.party.name}`,
    body: 'The vendor accepted this purchase order in the vendor portal.',
    refType: 'PurchaseOrder',
    refId: id,
  });
  res.json(updated);
}

const VWO_SELECT = {
  id: true, number: true, status: true, date: true,
  sentDate: true, expectedReturnDate: true, actualReturnDate: true,
  scopeDescription: true, instructions: true,
};

async function vendorWorkOrders(req, res) {
  const partyId = requireVendorParty(req);
  const rows = await prisma.vendorWorkOrder.findMany({
    where: { partyId },
    select: VWO_SELECT,
    orderBy: [{ date: 'desc' }, { id: 'desc' }],
    take: 200,
  });
  res.json({ items: rows });
}

async function scorecard(req, res) {
  const partyId = requireVendorParty(req);
  const party = await prisma.party.findUnique({ where: { id: partyId }, select: { id: true, name: true, code: true } });
  if (!party) throw new HttpError(404, 'Party not found');
  const card = await buildScorecard(prisma, partyId);
  res.json({ party, ...card });
}

module.exports = { summary, purchaseOrders, acknowledge, vendorWorkOrders, scorecard };
