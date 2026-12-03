'use strict';

// Run only against a disposable MySQL database after migrations. Unlike the
// unit/API suites, this uses the generated Prisma client and real InnoDB
// transactions to exercise concurrent conditional writes and rollback behavior.
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret-change-before-production';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const prisma = require('../../src/config/prisma');
const { start, cancel } = require('../../src/controllers/assignment.controller');
const stockService = require('../../src/services/stockService');

async function invoke(controller, user, id) {
  const req = {
    params: { id: String(id) },
    body: {},
    ip: '127.0.0.1',
    user: {
      id: user.id, name: user.name, role: user.id === user.assignedById ? 'SUPERADMIN' : 'OPERATOR',
      hierarchyLevel: user.id === user.assignedById ? 0 : 6, permissions: [],
    },
  };
  let status = 200;
  let body;
  try {
    await controller(req, {
      status(code) { status = code; return this; },
      json(value) { body = value; return value; },
    });
    return { status, body };
  } catch (error) {
    return { status: error.statusCode || 500, error };
  }
}

async function main() {
  if (!process.env.DATABASE_URL || !process.env.DATABASE_URL.startsWith('mysql://')) {
    throw new Error('Set DATABASE_URL to a disposable MySQL database before running this integration test.');
  }

  const suffix = crypto.randomBytes(6).toString('hex');
  const emails = [`it-assigner-${suffix}@example.test`, `it-operator-${suffix}@example.test`];
  const created = { userIds: [], attachmentId: null, assignmentIds: [], itemId: null };

  try {
    const [assigner, operator] = await Promise.all([
      prisma.user.create({ data: { email: emails[0], name: 'Integration Assigner', passwordHash: 'not-used' } }),
      prisma.user.create({ data: { email: emails[1], name: 'Integration Operator', passwordHash: 'not-used' } }),
    ]);
    created.userIds.push(assigner.id, operator.id);
    const attachment = await prisma.attachment.create({
      data: {
        refType: 'INTEGRATION_TEST', refId: 1, filename: `drawing-${suffix}.pdf`,
        storedName: `stored-${suffix}.pdf`, mimeType: 'application/pdf', size: 1,
        uploadedById: assigner.id,
      },
    });
    created.attachmentId = attachment.id;

    const assignment = await prisma.assignment.create({
      data: { attachmentId: attachment.id, assignedById: assigner.id, assignedToId: operator.id },
    });
    created.assignmentIds.push(assignment.id);

    // Both requests can pre-read ASSIGNED. Only one conditional UPDATE may
    // claim it; the other must observe a conflict or an invalid transition.
    const race = await Promise.all([
      invoke(start, { id: operator.id, name: operator.name }, assignment.id),
      invoke(cancel, { id: assigner.id, name: assigner.name, assignedById: assigner.id }, assignment.id),
    ]);
    assert.equal(race.filter((result) => result.status === 200).length, 1, `expected one successful status claim, got ${race.map((r) => r.status)}`);
    const afterRace = await prisma.assignment.findUnique({ where: { id: assignment.id } });
    assert.ok(['IN_PROGRESS', 'CANCELLED'].includes(afterRace.status), `unexpected final status ${afterRace.status}`);

    // Reset the row and prove two concurrent starts cannot both report success.
    await prisma.assignment.update({ where: { id: assignment.id }, data: { status: 'ASSIGNED' } });
    const starts = await Promise.all([
      invoke(start, { id: operator.id, name: operator.name }, assignment.id),
      invoke(start, { id: operator.id, name: operator.name }, assignment.id),
    ]);
    assert.equal(starts.filter((result) => result.status === 200).length, 1, `expected one successful start, got ${starts.map((r) => r.status)}`);
    assert.equal((await prisma.assignment.findUnique({ where: { id: assignment.id } })).status, 'IN_PROGRESS');

    const actor = await prisma.user.findUnique({ where: { id: assigner.id } });
    const item = await prisma.item.create({
      data: { code: `IT-CONC-${suffix}`, name: 'Integration stock', currentStock: 10 },
    });
    created.itemId = item.id;
    const movement = () => prisma.$transaction((tx) => stockService.moveCompanyStock({
      tx, itemId: item.id, refType: 'INTEGRATION_TEST', qtyOut: 7,
      req: { user: { id: actor.id }, ip: '127.0.0.1' }, skipAudit: true,
    }), { isolationLevel: 'ReadCommitted' });
    const movements = await Promise.allSettled([movement(), movement()]);
    assert.equal(movements.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(movements.filter((result) => result.status === 'rejected').length, 1);
    assert.equal(Number((await prisma.item.findUnique({ where: { id: item.id } })).currentStock), 3);
    const ledger = await prisma.stockLedger.findFirst({ where: { itemId: item.id, refType: 'INTEGRATION_TEST' } });
    assert.equal(ledger.createdById, actor.id, 'ledger must retain the acting user');
    assert.ok(await prisma.auditLog.findFirst({ where: { entity: 'StockLedger', entityId: ledger.id } }), 'movement audit must exist');

    // Inject an audit insert error after the stock and ledger writes. The
    // required audit policy must abort the surrounding business transaction.
    const beforeRollback = Number((await prisma.item.findUnique({ where: { id: item.id } })).currentStock);
    await assert.rejects(() => prisma.$transaction(async (tx) => {
      const failingTx = new Proxy(tx, {
        get(target, property) {
          if (property === 'auditLog') {
            return new Proxy(target.auditLog, {
              get(delegate, method) {
                if (method === 'create') return async () => { throw new Error('injected required audit failure'); };
                const value = Reflect.get(delegate, method);
                return typeof value === 'function' ? value.bind(delegate) : value;
              },
            });
          }
          const value = Reflect.get(target, property);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      return stockService.moveCompanyStock({
        tx: failingTx, itemId: item.id, refType: 'INJECTED_AUDIT_FAILURE', qtyIn: 1,
        req: { user: { id: actor.id }, ip: '127.0.0.1' }, skipAudit: true,
      });
    }));
    assert.equal(Number((await prisma.item.findUnique({ where: { id: item.id } })).currentStock), beforeRollback);
    assert.equal(await prisma.stockLedger.count({ where: { itemId: item.id, refType: 'INJECTED_AUDIT_FAILURE' } }), 0);

    console.log('MySQL transaction checks passed: assignment claims, stock concurrency, actor attribution and audit rollback.');
  } finally {
    if (created.itemId) {
      await prisma.stockLedger.deleteMany({ where: { itemId: created.itemId } });
      await prisma.item.deleteMany({ where: { id: created.itemId } });
    }
    if (created.assignmentIds.length) await prisma.assignment.deleteMany({ where: { id: { in: created.assignmentIds } } });
    if (created.attachmentId) await prisma.attachment.deleteMany({ where: { id: created.attachmentId } });
    if (created.userIds.length) {
      await prisma.notification.deleteMany({ where: { userId: { in: created.userIds } } });
      await prisma.auditLog.deleteMany({ where: { userId: { in: created.userIds } } });
      await prisma.user.deleteMany({ where: { id: { in: created.userIds } } });
    }
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => prisma.$disconnect());
