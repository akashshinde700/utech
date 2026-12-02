import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import PartyOverview from '../../src/pages/parties/PartyOverview';
import { useAuth } from '../../src/store/auth';

const party = { id: 7, name: 'Acme', code: 'C-007', type: 'CUSTOMER', phone: '1234567890' };
function renderOverview(permissions) {
  useAuth.setState({ token: 'x', user: { id: 1, role: 'Staff', permissions } });
  return render(<MemoryRouter initialEntries={['/parties/7/overview']}><Routes><Route path="/parties/:id/overview" element={<PartyOverview />} /></Routes></MemoryRouter>);
}
beforeEach(() => { globalThis.__apiMock.get.mockReset(); });

describe('Party overview', () => {
  it('shows customer invoices and scoped projects with links and pagination', async () => {
    const api = globalThis.__apiMock.get;
    api.mockImplementation((url, config) => {
      if (url === '/parties/7') return Promise.resolve({ data: party });
      if (url === '/invoices') return Promise.resolve({ data: { items: [{ id: config.params.page, number: `INV-${config.params.page}`, date: '2026-01-01', status: 'ISSUED', total: 100, amountPaid: 25 }], pagination: { page: config.params.page, pageSize: 10, total: 11, totalPages: 2 } } });
      if (url === '/jobcards') return Promise.resolve({ data: { items: [{ id: 4, number: 'JC-4', status: 'IN_PROGRESS' }], pagination: { page: 1, pageSize: 10, total: 1, totalPages: 1 } } });
      throw new Error(`Unexpected ${url}`);
    });
    renderOverview(['customerParty.read', 'invoice.read', 'jobcard.read']);
    expect(await screen.findByRole('heading', { name: 'Acme' })).toBeInTheDocument();
    const invoices = screen.getByRole('region', { name: 'Invoices' });
    expect(await within(invoices).findByRole('link', { name: 'INV-1' })).toHaveAttribute('href', '/invoices/1');
    expect(within(invoices).getByText(/Balance ₹ 75.00/)).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'JC-4' })).toHaveAttribute('href', '/jobcards/4');
    await userEvent.click(within(invoices).getByRole('button', { name: 'Next page' }));
    expect(await within(invoices).findByRole('link', { name: 'INV-2' })).toBeInTheDocument();
    expect(api).toHaveBeenCalledWith('/jobcards', { params: { partyId: '7', page: 1, pageSize: 10 } });
  });

  it('does not query restricted financial or project data', async () => {
    const api = globalThis.__apiMock.get;
    api.mockResolvedValue({ data: party });
    renderOverview(['customerParty.read']);
    await screen.findByRole('heading', { name: 'Acme' });
    expect(screen.getByText(/relevant permissions/)).toBeInTheDocument();
    expect(api.mock.calls.map(([url]) => url)).toEqual(['/parties/7']);
    expect(screen.queryByRole('button', { name: /Ledger/ })).not.toBeInTheDocument();
  });

  it('shows a retry instead of an empty list when loading invoices fails', async () => {
    const api = globalThis.__apiMock.get;
    api.mockImplementation((url) => url === '/parties/7' ? Promise.resolve({ data: party }) : Promise.reject(new Error('unavailable')));
    renderOverview(['customerParty.read', 'invoice.read']);
    expect(await screen.findByText(/Could not load invoices/)).toBeInTheDocument();
    expect(screen.queryByText('No invoices found.')).not.toBeInTheDocument();
  });
});
