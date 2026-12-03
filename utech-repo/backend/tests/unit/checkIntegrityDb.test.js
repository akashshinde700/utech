import { describe, expect, it, vi } from 'vitest';

const { collect } = require('../../prisma/checkIntegrity');

function pagedModel(rows) {
  return {
    findMany: vi.fn(async ({ take, cursor }) => {
      const start = cursor ? rows.findIndex((row) => row.id === cursor.id) + 1 : 0;
      return rows.slice(start, start + take);
    }),
  };
}

describe('database integrity scan paging', () => {
  it('keeps related aggregate queries bounded to each keyset page', async () => {
    const items = Array.from({ length: 1001 }, (_, index) => ({
      id: index + 1, code: `I-${index + 1}`, name: `Item ${index + 1}`, currentStock: 10,
    }));
    const invoices = Array.from({ length: 1001 }, (_, index) => ({
      id: index + 1, number: `INV-${index + 1}`, total: 100, amountPaid: 10, status: 'PARTIALLY_PAID',
    }));
    const lots = [{ id: 1, inwardNumber: 'LOT-1' }];
    const itemModel = pagedModel(items);
    const invoiceModel = pagedModel(invoices);
    const lotModel = pagedModel(lots);

    const prisma = {
      item: { ...itemModel, count: vi.fn(async () => items.length) },
      invoice: { ...invoiceModel, count: vi.fn(async () => invoices.length) },
      customerMaterialLot: lotModel,
      stockLedger: {
        count: vi.fn(async () => 2000),
        groupBy: vi.fn(async ({ by, where }) => {
          if (by[0] === 'itemId') return where.itemId.in.map((itemId) => ({
            itemId,
            _sum: { qtyIn: itemId === 1001 ? 9 : 10, qtyOut: 0 },
          }));
          return where.customerMaterialLotId.in.map((lotId) => ({
            customerMaterialLotId: lotId,
            _sum: { qtyIn: 1, qtyOut: 2 },
          }));
        }),
      },
      invoicePayment: {
        groupBy: vi.fn(async ({ where }) => where.invoiceId.in.map((invoiceId) => ({
          invoiceId, _sum: { amount: invoiceId === 1001 ? 9 : 10 },
        }))),
      },
      $queryRawUnsafe: vi.fn(async (sql) => (
        sql.includes('COUNT(*) AS count') ? [{ count: 0 }] : []
      )),
    };

    const result = await collect(prisma);
    expect(result.counts).toEqual({ items: 1001, ledger: 2000, invoices: 1001 });
    expect(result.checks.find((check) => check.id === 'stock')).toMatchObject({ count: 1, findings: [{ itemId: 1001 }] });
    expect(result.checks.find((check) => check.id === 'payments')).toMatchObject({ count: 1, findings: [{ invoiceId: 1001 }] });
    expect(result.checks.find((check) => check.id === 'customer-lots')).toMatchObject({ count: 1, findings: [{ lotId: 1 }] });

    expect(itemModel.findMany).toHaveBeenCalledTimes(2);
    expect(invoiceModel.findMany).toHaveBeenCalledTimes(2);
    for (const [query] of prisma.stockLedger.groupBy.mock.calls.filter(([call]) => call.by[0] === 'itemId')) {
      expect(query.where.itemId.in.length).toBeLessThanOrEqual(1000);
    }
    for (const [query] of prisma.invoicePayment.groupBy.mock.calls) {
      expect(query.where.invoiceId.in.length).toBeLessThanOrEqual(1000);
    }
    expect(prisma.stockLedger.groupBy).toHaveBeenCalledTimes(3);
    expect(prisma.invoicePayment.groupBy).toHaveBeenCalledTimes(2);
  });
});
