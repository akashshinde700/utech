'use strict';

// Vendor scorecard — an automated, multi-dimensional rating computed from
// documents the ERP already holds (no manual score entry):
//
//   quality    — GRN acceptance rate (ACCEPTED vs REJECTED receipts)
//   delivery   — receipts booked by the PO's expected date
//   returns    — processed purchase returns relative to receipts
//   spend      — total value of purchase orders with this vendor
//   responsiveness — share of approved orders the vendor acknowledged
//
// Weights: quality 50%, delivery 35%, returns 15% — a receipt that never
// happened tells more than an acknowledgement. The score is expressed as a
// 0-1 composite plus a risk band (LOW / MEDIUM / HIGH) so buyers see a flag,
// not a black box. With too few receipts the grade is honestly "INSUFFICIENT
// DATA" instead of pretending.

const WEIGHTS = { quality: 0.5, delivery: 0.35, returns: 0.15 };
const MIN_RECEIPTS_FOR_GRADE = 3;

function band(score) {
  if (score == null) return 'INSUFFICIENT_DATA';
  if (score >= 0.8) return 'LOW';
  if (score >= 0.6) return 'MEDIUM';
  return 'HIGH';
}

/**
 * Build the scorecard for one vendor party.
 * @param {object} db prisma client (global or transaction)
 * @param {number} partyId
 */
async function buildScorecard(db, partyId) {
  const pid = Number(partyId);
  const [purchaseOrders, purchaseReturns] = await Promise.all([
    db.purchaseOrder.findMany({
      where: { partyId: pid, status: { in: ['APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED'] } },
      select: {
        id: true,
        number: true,
        total: true,
        expectedDate: true,
        acknowledgedAt: true,
        grns: { select: { id: true, status: true, date: true } },
      },
    }),
    db.purchaseReturn.findMany({
      where: { partyId: pid, status: 'PROCESSED' },
      select: { id: true, total: true },
    }),
  ]);

  const receipts = purchaseOrders.flatMap((po) => po.grns.map((g) => ({ ...g, po })));
  const accepted = receipts.filter((g) => g.status === 'ACCEPTED');
  const rejected = receipts.filter((g) => g.status === 'REJECTED');
  const judged = accepted.length + rejected.length;

  const acceptanceRate = judged > 0 ? accepted.length / judged : null;

  // on-time: the vendor's most recent receipt for a PO lands by the expected
  // date (a one-day grace covers same-day paperwork the portal backdates)
  let onTime = 0;
  let withExpectation = 0;
  for (const po of purchaseOrders) {
    if (!po.expectedDate || po.grns.length === 0) continue;
    withExpectation += 1;
    const lastDate = po.grns.reduce((m, g) => (g.date > m ? g.date : m), po.grns[0].date);
    if (new Date(lastDate).getTime() <= new Date(po.expectedDate).getTime() + 24 * 3600 * 1000) onTime += 1;
  }
  const onTimeRate = withExpectation > 0 ? onTime / withExpectation : null;

  const returnRate = receipts.length > 0
    ? Math.min(purchaseReturns.length / receipts.length, 1)
    : null;

  const acknowledged = purchaseOrders.filter((po) => po.acknowledgedAt).length;
  const acknowledgmentRate = purchaseOrders.length > 0 ? acknowledged / purchaseOrders.length : null;

  const spend = purchaseOrders.reduce((sum, po) => sum + Number(po.total || 0), 0);
  const returnedValue = purchaseReturns.reduce((sum, r) => sum + Number(r.total || 0), 0);

  let composite = null;
  if (judged >= MIN_RECEIPTS_FOR_GRADE) {
    composite = 0;
    // a dimension without data contributes its weight to the others' average
    let weightUsed = 0;
    if (acceptanceRate != null) { composite += WEIGHTS.quality * acceptanceRate; weightUsed += WEIGHTS.quality; }
    if (onTimeRate != null) { composite += WEIGHTS.delivery * onTimeRate; weightUsed += WEIGHTS.delivery; }
    if (returnRate != null) { composite += WEIGHTS.returns * (1 - returnRate); weightUsed += WEIGHTS.returns; }
    composite = weightUsed > 0 ? composite / weightUsed : null;
  }

  const flags = [];
  if (acceptanceRate != null && acceptanceRate < 0.8) flags.push(`Receipts often rejected — acceptance rate ${Math.round(acceptanceRate * 100)}%`);
  if (onTimeRate != null && onTimeRate < 0.7) flags.push(`Frequent late receipts — on-time rate ${Math.round(onTimeRate * 100)}%`);
  if (returnRate != null && returnRate > 0.2) flags.push(`High return rate — ${Math.round(returnRate * 100)}% of receipts came back`);
  if (acknowledgmentRate != null && acknowledgmentRate < 0.5 && purchaseOrders.length >= 3) flags.push(`Rarely acknowledges orders — ${Math.round(acknowledgmentRate * 100)}% acknowledged`);

  return {
    partyId: pid,
    grade: composite == null ? null : Math.round(composite * 100),
    riskBand: band(composite == null && judged < MIN_RECEIPTS_FOR_GRADE ? null : composite),
    metrics: {
      receipts: receipts.length,
      acceptedReceipts: accepted.length,
      rejectedReceipts: rejected.length,
      acceptanceRate,
      onTimeReceipts: onTime,
      receiptsWithDueDate: withExpectation,
      onTimeRate,
      processedReturns: purchaseReturns.length,
      returnRate,
      orders: purchaseOrders.length,
      acknowledgedOrders: acknowledged,
      acknowledgmentRate,
    },
    spend: Math.round(spend * 100) / 100,
    returnedValue: Math.round(returnedValue * 100) / 100,
    flags,
    note: composite == null
      ? `Only ${judged} judged receipt(s) — a grade needs at least ${MIN_RECEIPTS_FOR_GRADE}.`
      : 'Computed from GRN acceptance, delivery dates and processed returns. Weights: quality 50%, delivery 35%, returns 15%.',
  };
}

module.exports = { buildScorecard, band, WEIGHTS, MIN_RECEIPTS_FOR_GRADE };
