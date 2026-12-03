import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
vi.mock('react-hot-toast', () => {
  const api = { success: vi.fn(), error: vi.fn(), loading: vi.fn(), dismiss: vi.fn() };
  const fn = Object.assign(vi.fn(), api);
  return { default: fn, toast: fn, Toaster: () => null };
});
import AssignmentsPage from '../../src/pages/assignments/AssignmentsPage';
import { useAuth } from '../../src/store/auth';

// GET /api/assignments is paginated and the server caps pageSize at 100. A page
// that asks for 200 is not given 200 — it is given 100, with nothing to say
// the rest exist. An operator with a long history would be looking at a short
// list believing it was the whole one, which is worse than a pager.

const USER = { id: 7, name: 'Fab Head', role: 'Department Head', hierarchyLevel: 2, permissions: ['assignment.read'] };

const row = (id) => ({
  id, status: 'ASSIGNED', pageNumbers: [1], createdAt: '2026-11-20T00:00:00.000Z',
  attachment: { id: 40 + id, filename: `drawing-${id}.pdf`, refType: 'JOBCARD', refId: 1 },
  assignedTo: { id: USER.id, name: USER.name }, assignedBy: { id: 1, name: 'Owner' },
  department: { id: 3, name: 'Fabrication', code: 'FAB' },
});

function mockApi({ total = 45, pageSize = 20 } = {}) {
  const api = globalThis.__apiMock;
  api.get.mockReset();
  api.get.mockImplementation((url, cfg) => {
    if (url === '/assignments') {
      const page = cfg?.params?.page || 1;
      const items = [row((page - 1) * pageSize + 1)];
      return Promise.resolve({ data: { items, pagination: { total, page, pageSize, totalPages: Math.ceil(total / pageSize) } } });
    }
    if (url === '/assignments/stats') {
      return Promise.resolve({ data: { total, assigned: total, inProgress: 0, completed: 0, reopened: 0, overdue: 0, completionPercentage: 0 } });
    }
    const empty = []; empty.items = []; empty.pagination = { total: 0, page: 1, pageSize: 20, totalPages: 1 };
    return Promise.resolve({ data: empty });
  });
  return api;
}

function renderPage() {
  useAuth.setState({ token: 'test-token', user: USER });
  return render(<MemoryRouter><AssignmentsPage /></MemoryRouter>);
}

describe('the assignments list is paged, not truncated', () => {
  beforeEach(() => { localStorage.clear(); });

  it('never asks for a pageSize the server would silently clamp', async () => {
    const api = mockApi();
    renderPage();
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/assignments', expect.anything()));
    for (const call of api.get.mock.calls.filter((c) => c[0] === '/assignments')) {
      expect(call[1].params.pageSize).toBeLessThanOrEqual(100);
    }
  });

  it('shows how many there are and which page this is', async () => {
    mockApi({ total: 45 });
    renderPage();
    expect(await screen.findByText(/45 assignments/)).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Table pagination' })).toBeInTheDocument();
  });

  it('fetches the next page when Next is pressed', async () => {
    const api = mockApi({ total: 45 });
    const user = userEvent.setup();
    renderPage();
    await screen.findByText(/drawing-1.pdf/);
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/assignments', expect.objectContaining({
      params: expect.objectContaining({ page: 2 }),
    })));
    expect(await screen.findByText(/drawing-21.pdf/)).toBeInTheDocument();
  });

  it('sends the same visibility filters to stats and the assignment list', async () => {
    const api = mockApi({ total: 45 });
    renderPage();
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/assignments/stats', expect.anything()));

    const listCall = api.get.mock.calls.find((call) => call[0] === '/assignments');
    const statsCall = api.get.mock.calls.find((call) => call[0] === '/assignments/stats');
    expect(statsCall[1].params).toEqual({ assignedToId: 'me' });
    expect(listCall[1].params).toMatchObject(statsCall[1].params);
  });

  it('goes back to page one when the tab changes', async () => {
    const api = mockApi({ total: 45 });
    const user = userEvent.setup();
    renderPage();
    await screen.findByText(/drawing-1.pdf/);
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    await screen.findByText(/drawing-21.pdf/);
    await user.click(screen.getByRole('button', { name: 'Assigned by me' }));
    await waitFor(() => {
      const last = api.get.mock.calls.filter((c) => c[0] === '/assignments').at(-1);
      expect(last[1].params).toMatchObject({ page: 1, assignedById: 'me' });
      const lastStats = api.get.mock.calls.filter((c) => c[0] === '/assignments/stats').at(-1);
      expect(lastStats[1].params).toEqual({ assignedById: 'me' });
    });
  });
});
