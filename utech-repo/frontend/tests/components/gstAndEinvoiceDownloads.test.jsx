import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import GstReturnsPage from '../../src/pages/gst/GstReturnsPage';
import InvoiceView from '../../src/pages/invoices/InvoiceView';

const INVOICE = {
  id: 7,
  number: 'INV-26-00007',
  date: '2026-03-05',
  status: 'ISSUED',
  amountPaid: 0,
  total: 1180,
  subtotal: 1000,
  cgst: 90,
  sgst: 90,
  igst: 0,
  discount: 0,
  party: { name: 'Acme', gstin: '27AAPFU0939F1ZV' },
  lines: [],
  payments: [],
};

beforeEach(() => {
  global.URL.createObjectURL = vi.fn(() => 'blob:test');
  global.URL.revokeObjectURL = vi.fn();
  // jsdom has no navigation; the real download anchor is irrelevant here.
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const api = globalThis.__apiMock;
  api.get.mockReset();
  api.get.mockImplementation((url) => {
    if (String(url).startsWith('/invoices/7')) return Promise.resolve({ data: INVOICE });
    return Promise.resolve({
      data: new Blob(['{}'], { type: 'application/json' }),
      headers: { 'x-gst-warnings': encodeURIComponent('1 line(s) have no HSN code — fill Item → HSN before filing.') },
    });
  });
});

async function renderPage(ui) {
  await act(async () => { render(ui); });
}

describe('GST filing page', () => {
  it('downloads a return for the selected portal period and surfaces review notes', async () => {
    await renderPage(<MemoryRouter><GstReturnsPage /></MemoryRouter>);
    const api = globalThis.__apiMock;

    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Filing month/i), { target: { value: '2026-03' } });
    });
    expect(screen.getByText('032026')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Download GSTR-1 JSON' }));
    });

    expect(api.get).toHaveBeenCalledWith('/reports/gstr-1.json?period=032026', { responseType: 'blob' });
    expect(await screen.findByText(/Review before filing/i)).toBeInTheDocument();
    expect(screen.getByText(/no HSN code/)).toBeInTheDocument();
  });
});

describe('Invoice e-invoice download', () => {
  it('exposes the GST INV-01 payload using the invoice-read permission route', async () => {
    await renderPage(
      <MemoryRouter initialEntries={['/invoices/7']}>
        <Routes><Route path="/invoices/:id" element={<InvoiceView />} /></Routes>
      </MemoryRouter>,
    );

    const button = await screen.findByRole('button', { name: /e-invoice JSON/i });
    await act(async () => { fireEvent.click(button); });
    await waitFor(() => expect(globalThis.__apiMock.get).toHaveBeenCalledWith(
      '/invoices/7/e-invoice.json', { responseType: 'blob' },
    ));
  });
});
