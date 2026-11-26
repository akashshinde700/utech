import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import PurchaseSuggestionsPage from '../../src/pages/purchase/PurchaseSuggestionsPage';
import ProductionPlanPage from '../../src/pages/production/ProductionPlanPage';
import ReceivablesAgingPage from '../../src/pages/reports/ReceivablesAgingPage';
import InventoryAbcPage from '../../src/pages/analytics/InventoryAbcPage';

beforeEach(() => {
  const api = globalThis.__apiMock;
  api.get.mockReset();
  api.post.mockReset();
  api.get.mockImplementation((url) => {
    if (url === '/purchase-orders/suggestions') return Promise.resolve({ data: {
      suggestions: [{
        itemId: 1, code: 'RB-1', name: 'Round bar', uom: 'KGS',
        currentStock: 3, minStock: 10, shortQty: 7, suggestedQty: 17,
        rate: 120, gstRate: 18, vendorId: 3, vendorName: 'Vendor A',
      }],
      totals: { lowItems: 1 },
      warnings: [],
    } });
    if (url === '/parties') return Promise.resolve({ data: { items: [{ id: 3, name: 'Vendor A' }] } });
    if (url === '/production/plan') return Promise.resolve({ data: {
      demand: [{ itemId: 10, code: 'FIN-1', name: 'Finished part', pendingQty: 6, onHandQty: 0, jobcardCount: 1, backOrderCount: 1, bomCode: 'BOM-1' }],
      materials: [{ itemId: 20, code: 'RB-1', name: 'Round bar', requiredQty: 12, onHandQty: 100, shortQty: 0, boms: ['BOM-1'] }],
      totals: { finishedItems: 1, pendingQty: 6, materialLines: 1, shortLines: 0 },
      warnings: [],
    } });
    if (url === '/dashboard/inventory-abc.json') return Promise.resolve({ data: {
      asOf: new Date().toISOString(),
      months: ['2026-11', '2026-10'],
      assumptions: { months: 12, orderingCost: 500, holdingRate: 0.2, serviceLevelZ: 1.65, leadTimeDays: 7 },
      items: [{
        itemId: 1, code: 'RB-1', name: 'Round bar', uom: 'KGS', abc: 'A', xyz: 'X',
        annualQty: 400, annualValue: 40000, valueShare: 99, monthly: [200, 200],
        avgDailyQty: 1.1, safetyStock: 3, reorderPoint: 11, eoq: 60,
        currentStock: 5, minStock: 10, cycleCount: 'weekly', variabilityNote: null,
      }],
      totals: { items: 1, annualConsumptionValue: 40000, aItems: 1, bItems: 0, cItems: 0, belowReorderPoint: 1 },
      warnings: ['EOQ assumes ₹500 per order and 20% annual holding cost; adjust these assumptions for your plant before ordering.'],
    } });
    if (String(url).startsWith('/reports/receivables-aging.json')) return Promise.resolve({ data: {
      buckets: [{ key: 'current', label: 'Not yet due' }, { key: '90+', label: 'Over 90 days' }],
      totals: { current: 100, '90+': 400, total: 500 },
      parties: [{ partyId: 1, code: 'C-1', name: 'Acme', buckets: { current: 100, '90+': 400, total: 500 }, invoices: [{ id: 1 }] }],
      openInvoices: 1, warnings: [],
    } });
    return Promise.resolve({ data: {} });
  });
  api.post.mockResolvedValue({ data: { id: 88 } });
});

async function renderPage(ui) {
  await act(async () => { render(<MemoryRouter>{ui}</MemoryRouter>); });
}

describe('ERPNext-inspired planning screens', () => {
  it('prefills the low-stock suggestion and sends one draft PO payload', async () => {
    await renderPage(<PurchaseSuggestionsPage />);
    expect(await screen.findByText('Round bar')).toBeInTheDocument();
    expect(screen.getByLabelText(/Order quantity for Round bar/)).toHaveValue(17);

    // the last GRN's supplier is preselected so one click creates the draft
    expect(screen.getByLabelText(/Vendor/)).toHaveValue('3');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Create draft PO/ }));
    });
    await waitFor(() => expect(globalThis.__apiMock.post).toHaveBeenCalledWith(
      '/purchase-orders/suggestions/purchase-order',
      expect.objectContaining({
        partyId: 3,
        items: [expect.objectContaining({ itemId: 1, qty: 17, rate: 120 })],
      }),
    ));
  });

  it('shows BOM-exploded demand without any stock movement controls', async () => {
    await renderPage(<ProductionPlanPage />);
    expect(await screen.findByText('Finished part')).toBeInTheDocument();
    expect(screen.getAllByText('BOM-1').length).toBeGreaterThan(0);
    expect(screen.getByText('Raw-material requirement')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /approve|reserve|create/i })).not.toBeInTheDocument();
  });

  it('shows ABC class and the stated EOQ assumptions without posting stock', async () => {
    await renderPage(<InventoryAbcPage />);
    expect(await screen.findByText('Round bar')).toBeInTheDocument();
    expect(screen.getByText('weekly')).toBeInTheDocument();
    expect(screen.getByText(/EOQ assumes/)).toBeInTheDocument();
    expect(globalThis.__apiMock.post).not.toHaveBeenCalled();
  });

  it('lets the user change the ageing as-of date and reloads the report', async () => {
    await renderPage(<ReceivablesAgingPage />);
    expect(await screen.findByText('Acme')).toBeInTheDocument();
    expect(screen.getAllByText('Over 90 days').length).toBeGreaterThan(0);

    await act(async () => {
      fireEvent.change(screen.getByLabelText(/As of/i), { target: { value: '2026-01-31' } });
      fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
    });
    await waitFor(() => expect(globalThis.__apiMock.get).toHaveBeenCalledWith(
      '/reports/receivables-aging.json', { params: { asOf: '2026-01-31' } },
    ));
  });
});
