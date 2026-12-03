'use strict';

import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  tallyDate, envelope, ledgerXml, stockItemXml, voucherXml,
} from '../../src/services/tallyXml';
import dns from 'node:dns';
import {
  assertAllowedTallyEndpoint, resolveAllowedTallyEndpoint, dateFilter, boundedVoucherDateFilter,
} from '../../src/controllers/tally.controller';

describe('Tally XML format', () => {
  it('uses YYYYMMDD, never the ISO date the old exporter printed', () => {
    expect(tallyDate(new Date(2026, 2, 5, 18, 30))).toBe('20260305');
  });

  it('wraps masters in a real Import Data envelope', () => {
    const xml = envelope(ledgerXml({ code: 'C-1', type: 'CUSTOMER', gstin: '27ABC' }, 'Sundry Debtors'), {
      reportName: 'All Masters', namespace: 'TALLY',
    });
    expect(xml).toContain('<TALLYREQUEST>Import Data</TALLYREQUEST>');
    expect(xml).toContain('<REPORTNAME>All Masters</REPORTNAME>');
    expect(xml).toContain('<REQUESTDATA>');
    expect(xml).toContain('<TALLYMESSAGE xmlns="TALLY">');
    expect(xml).toContain('<NAME>C-1</NAME>');
    expect(xml).toContain('<PARENT>Sundry Debtors</PARENT>');
  });

  it('puts vendors under Sundry Creditors and escapes user text', () => {
    const xml = ledgerXml({ code: 'V&1', type: 'VENDOR', addressLine1: '<script>' });
    expect(xml).toContain('<PARENT>Sundry Creditors</PARENT>');
    expect(xml).toContain('V&amp;1');
    expect(xml).toContain('&lt;script&gt;');
  });

  it('exports active stock items with UOM and HSN', () => {
    const xml = stockItemXml({ code: 'RB-1', uom: { code: 'KGS' }, hsnCode: '7304', gstRate: 18, saleRate: 100 });
    expect(xml).toContain('<BASEUNITS>KGS</BASEUNITS>');
    expect(xml).toContain('<HSNCODE>7304</HSNCODE>');
  });

  it('writes balanced sales vouchers with flat ledger/inventory lists', () => {
    const xml = voucherXml({
      number: 'INV-1',
      date: new Date(2026, 2, 5),
      notes: 'Machining & <labour>',
      subtotal: 1000,
      discount: 100,
      cgst: 81,
      sgst: 81,
      igst: 0,
      total: 1162,
      party: { code: 'C-1' },
      lines: [{ description: 'Work', rate: 1000, qty: 1, amount: 1000, item: { code: 'S-1' } }],
    }, { salesLedger: 'Sales', cgstLedger: 'CGST', sgstLedger: 'SGST' });

    expect(xml).toContain('<DATE>20260305</DATE>');
    expect(xml).toContain('<VOUCHERNUMBER>INV-1</VOUCHERNUMBER>');
    expect(xml).toContain('<NARRATION>Machining &amp; &lt;labour&gt;</NARRATION>');
    // Tally expects fields directly under *.LIST, not a nested wrapper element.
    expect(xml).not.toContain('<LEDGERENTRIES>');
    expect(xml).not.toContain('<ALLINVENTORYENTRIES>');
    expect(xml).toContain('<ALLINVENTORYENTRIES.LIST>');
    // 900 net sales + 81 CGST + 81 SGST = 1162 party debit
    expect(xml).toContain('<AMOUNT>900.00</AMOUNT>');
    expect(xml.match(/<LEDGERENTRIES.LIST>/g)).toHaveLength(4);
    expect(xml).toContain('<ISDEBIT>Yes</ISDEBIT>');
    expect(xml).toContain('<ISDEBIT>No</ISDEBIT>');
  });

  it.each([
    { roundOff: 0.7, direction: '<ISDEBIT>No</ISDEBIT>' },
    { roundOff: -0.3, direction: '<ISDEBIT>Yes</ISDEBIT>' },
  ])('balances the voucher with $roundOff round-off', ({ roundOff, direction }) => {
    const xml = voucherXml({
      number: 'INV-ROUND', date: new Date(2026, 2, 5),
      subtotal: 100.25, discount: 0, cgst: 9.02, sgst: 9.03, igst: 0,
      roundOff, total: roundOff > 0 ? 119 : 118,
      party: { code: 'C-ROUND' }, lines: [],
    }, { roundOffLedger: 'Rounding' });
    const entries = [...xml.matchAll(/<LEDGERNAME>([^<]+)<\/LEDGERNAME>[\\s\\S]*?<ISDEBIT>(Yes|No)<\/ISDEBIT>[\\s\\S]*?<AMOUNT>([0-9.]+)<\/AMOUNT>/g)];
    expect(xml).toContain('<LEDGERNAME>Rounding</LEDGERNAME>');
    expect(xml).toContain(direction);
    const debit = entries.filter(([, , side]) => side === 'Yes').reduce((sum, [, , , amount]) => sum + Number(amount), 0);
    const credit = entries.filter(([, , side]) => side === 'No').reduce((sum, [, , , amount]) => sum + Number(amount), 0);
    expect(Number((debit - credit).toFixed(2))).toBe(0);
  });
});

describe('Tally sync guards', () => {
  afterEach(() => vi.restoreAllMocks());

  it('allows only private LAN hosts on the configured Tally port', () => {
    expect(() => assertAllowedTallyEndpoint('http://localhost:9000')).not.toThrow();
    expect(() => assertAllowedTallyEndpoint('http://192.168.1.10:9000')).not.toThrow();
    expect(() => assertAllowedTallyEndpoint('http://10.0.0.5:9000')).not.toThrow();
    expect(() => assertAllowedTallyEndpoint('http://169.254.169.254/latest/meta-data')).toThrow(/local network/);
    expect(() => assertAllowedTallyEndpoint('http://192.168.1.10:22')).toThrow(/configured host and port/);
    expect(() => assertAllowedTallyEndpoint('https://example.com/import')).toThrow(/local network/);
    expect(() => assertAllowedTallyEndpoint('file:///etc/passwd')).toThrow(/http or https/);
    expect(() => assertAllowedTallyEndpoint('http://user:pass@localhost:9000')).toThrow(/credentials/);
  });

  it('rejects DNS names with any non-private answer', async () => {
    vi.spyOn(dns.promises, 'lookup').mockResolvedValue([
      { address: '192.168.1.10', family: 4 },
      { address: '203.0.113.8', family: 4 },
    ]);
    await expect(resolveAllowedTallyEndpoint('http://tally.local:9000')).rejects.toThrow(/only to private LAN/);
  });

  it('pins the socket lookup to the validated IP instead of resolving again', async () => {
    const lookup = vi.spyOn(dns.promises, 'lookup').mockResolvedValue([
      { address: '192.168.1.20', family: 4 },
    ]);
    const target = await resolveAllowedTallyEndpoint('http://tally.local:9000');
    lookup.mockResolvedValue([{ address: '203.0.113.8', family: 4 }]);
    const address = await new Promise((resolve, reject) => {
      target.httpAgent.options.lookup('tally.local', {}, (error, ip) => error ? reject(error) : resolve(ip));
    });
    target.httpAgent.destroy();
    target.httpsAgent.destroy();
    expect(address).toBe('192.168.1.20');
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('validates the date range instead of passing Invalid Date to Prisma', () => {
    expect(dateFilter('2026-03-01', '2026-03-31')).toMatchObject({ lt: new Date(2026, 3, 1) });
    expect(dateFilter('', '')).toBeUndefined();
    expect(() => dateFilter('not-a-date')).toThrow(/Invalid from date/);
    expect(() => dateFilter('2026-02-30')).toThrow(/Invalid from date/);
    expect(() => boundedVoucherDateFilter('', '')).toThrow(/require both from and to/);
    expect(() => boundedVoucherDateFilter('2026-04-01', '2026-03-31')).toThrow(/on or after/);
    expect(() => boundedVoucherDateFilter('2026-01-01', '2026-04-30')).toThrow(/limited to/);
  });
});
