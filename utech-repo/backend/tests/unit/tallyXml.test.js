'use strict';

import { describe, it, expect } from 'vitest';
import {
  tallyDate, envelope, ledgerXml, stockItemXml, voucherXml,
} from '../../src/services/tallyXml';
import { assertAllowedTallyEndpoint, dateFilter } from '../../src/controllers/tally.controller';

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
});

describe('Tally sync guards', () => {
  it('allows only private LAN hosts or the configured Tally server', () => {
    expect(() => assertAllowedTallyEndpoint('http://localhost:9000')).not.toThrow();
    expect(() => assertAllowedTallyEndpoint('http://192.168.1.10:9000')).not.toThrow();
    expect(() => assertAllowedTallyEndpoint('http://10.0.0.5:9000')).not.toThrow();
    expect(() => assertAllowedTallyEndpoint('http://169.254.169.254/latest/meta-data')).toThrow(/local network/);
    expect(() => assertAllowedTallyEndpoint('https://example.com/import')).toThrow(/local network/);
    expect(() => assertAllowedTallyEndpoint('file:///etc/passwd')).toThrow(/http or https/);
    expect(() => assertAllowedTallyEndpoint('http://user:pass@localhost:9000')).toThrow(/credentials/);
  });

  it('validates the date range instead of passing Invalid Date to Prisma', () => {
    expect(dateFilter('2026-03-01', '2026-03-31')).toMatchObject({ lt: new Date(2026, 3, 1) });
    expect(dateFilter('', '')).toBeUndefined();
    expect(() => dateFilter('not-a-date')).toThrow(/Invalid from date/);
    expect(() => dateFilter('2026-02-30')).toThrow(/Invalid from date/);
  });
});
