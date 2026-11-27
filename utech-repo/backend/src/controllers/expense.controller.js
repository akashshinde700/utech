'use strict';
const prisma = require('../config/prisma');
const HttpError = require('../utils/httpError');
const { parseListQuery, paginated } = require('../utils/pagination');
const { nextNumber } = require('../utils/numbering');
const { audit } = require('../utils/audit');
const { parseDate, dateRangeFilter } = require('../utils/dates');

async function list(req, res) {
  const { skip, take, page, pageSize, sortBy, sortDir, search } = parseListQuery(req.query, [
    'date', 'createdAt', 'number', 'amount',
  ]);
  const where = {};
  if (req.query.category) where.category = req.query.category;
  if (req.query.partyId) where.partyId = parseInt(req.query.partyId, 10);
  const dateRange = dateRangeFilter(req.query.from, req.query.to);
  if (dateRange) where.date = dateRange;
  if (search) where.OR = [{ number: { contains: search } }, { description: { contains: search } }];
  const [items, total] = await Promise.all([
    prisma.expense.findMany({
      where, skip, take, orderBy: [{ [sortBy]: sortDir }, { id: sortDir }],
      include: { party: { select: { id: true, name: true } } },
    }),
    prisma.expense.count({ where }),
  ]);
  res.json(paginated(items, total, page, pageSize));
}

async function get(req, res) {
  const id = parseInt(req.params.id, 10);
  const e = await prisma.expense.findUnique({
    where: { id },
    include: { party: true },
  });
  if (!e) throw new HttpError(404, 'Expense not found');
  res.json(e);
}

// One ledger row per expense that names a party; an expense with no party is
// an internal cost and belongs in no party's statement.
async function writeLedger(tx, expense) {
  if (!expense.partyId) return;
  await tx.partyLedger.create({
    data: {
      partyId: expense.partyId,
      date: expense.date,
      refType: 'expense',
      refId: expense.id,
      debit: 0,
      credit: expense.amount,
      notes: `Expense ${expense.number}`,
    },
  });
}

async function create(req, res) {
  if (!req.body.description?.trim()) throw new HttpError(400, 'Description is required');
  if (!req.body.amount || Number(req.body.amount) <= 0) throw new HttpError(400, 'Amount must be greater than 0');
  // explicit whitelist — raw req.body could otherwise carry id/number/createdById
  const data = {};
  for (const key of ['date', 'category', 'partyId', 'description', 'amount', 'taxAmount', 'paymentMode', 'reference', 'notes']) {
    if (req.body[key] !== undefined) data[key] = req.body[key];
  }
  const number = await nextNumber('expense', 'EXP');
  const date = parseDate(data.date, 'expense date');
  if (!date) throw new HttpError(400, 'Expense date is required');
  // H6: an expense against a party is a real money movement — write it to the
  // party ledger (credit) so the party ledger report is not misleading. The
  // expense and its ledger row go in together: a ledger write that failed on
  // its own would leave the statement short by exactly this amount, which is
  // the misreading the ledger row exists to prevent.
  const e = await prisma.$transaction(async (tx) => {
    const created = await tx.expense.create({
      data: {
        ...data,
        date,
        number,
        createdById: req.user ? req.user.id : null,
      },
    });
    await writeLedger(tx, created);
    return created;
  });
  await audit(req, 'create', 'Expense', e.id, { number, amount: req.body.amount });
  res.status(201).json(e);
}

async function update(req, res) {
  const id = parseInt(req.params.id, 10);
  // explicit whitelist — a generic edit must never reach id/number/createdById
  const data = {};
  for (const key of ['date', 'category', 'partyId', 'description', 'amount', 'taxAmount', 'paymentMode', 'reference', 'notes']) {
    if (req.body[key] !== undefined) data[key] = req.body[key];
  }
  if (data.date !== undefined) data.date = parseDate(data.date, 'expense date');
  // H6: keep the party ledger row in sync when the party, amount or date
  // changes — including when the party is cleared, which must take the old
  // row with it or the former party keeps a credit for an expense that is no
  // longer theirs.
  const e = await prisma.$transaction(async (tx) => {
    const saved = await tx.expense.update({ where: { id }, data });
    await tx.partyLedger.deleteMany({ where: { refType: 'expense', refId: id } });
    await writeLedger(tx, saved);
    return saved;
  });
  await audit(req, 'update', 'Expense', id);
  res.json(e);
}

async function remove(req, res) {
  const id = parseInt(req.params.id, 10);
  // H6: removing an expense must remove its party ledger row too, else the
  // ledger report keeps a phantom credit after the expense is gone.
  await prisma.$transaction(async (tx) => {
    await tx.partyLedger.deleteMany({ where: { refType: 'expense', refId: id } });
    await tx.expense.delete({ where: { id } });
  });
  await audit(req, 'delete', 'Expense', id);
  res.json({ ok: true });
}

async function summary(req, res) {
  // group by category — same date-range semantics as the list endpoint, so the
  // chart total always equals the sum of the rows it was filtered from
  const dateRange = dateRangeFilter(req.query.from, req.query.to);
  const groups = await prisma.expense.groupBy({
    by: ['category'],
    _sum: { amount: true },
    _count: true,
    where: dateRange ? { date: dateRange } : undefined,
  });
  res.json(groups.map((g) => ({
    category: g.category,
    total: Number(g._sum.amount || 0),
    count: g._count,
  })));
}

module.exports = { list, get, create, update, remove, summary };
