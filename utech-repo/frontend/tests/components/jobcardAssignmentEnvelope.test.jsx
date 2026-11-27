import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
vi.mock('react-hot-toast', () => {
  const api = { success: vi.fn(), error: vi.fn(), loading: vi.fn(), dismiss: vi.fn() };
  const fn = Object.assign(vi.fn(), api);
  return { default: fn, toast: fn, Toaster: () => null };
});
import JobcardView from '../../src/pages/jobcards/JobcardView';
import { useAuth } from '../../src/store/auth';

// GET /api/assignments returns a { items, pagination } envelope, not an array.
// Everything on this page that reasons about who holds which drawing page —
// which documents a department head may even see, the per-department page
// coverage, the pages locked in the assign dialog — reads that list. Handed the
// envelope where it expected rows, it throws while rendering and the whole job
// card goes blank for exactly the people who get here through the assignment
// chain.
//
// The shared api stub in tests/setup.js answers with an object that is BOTH an
// array and an envelope, which is convenient but hides this. So this test
// answers /assignments with a strict envelope: an object, with no array
// behaviour to fall back on.

const JOBCARD = {
  id: 1, number: 'JC-26-00001', date: '2026-11-01T00:00:00.000Z', status: 'IN_PROGRESS',
  party: { id: 2, name: 'TP Vendor Co' }, qtyOrdered: 1, progressPercent: 0,
  assignedOperatorId: 99, projectEngineerId: 98, lines: [],
};
const DRAWING = {
  id: 41, filename: 'assembly-drawing.pdf', category: 'ASSEMBLY', mimeType: 'application/pdf', sizeBytes: 2048,
};
// a department head who only got here through the assignment chain
const HEAD = { id: 7, name: 'Fab Head', role: 'Department Head', hierarchyLevel: 2, permissions: ['jobcard.read'] };

const envelope = (items) => ({
  data: { items, pagination: { total: items.length, page: 1, pageSize: 100, totalPages: 1 } },
});

function mockApi({ assignments }) {
  const api = globalThis.__apiMock;
  api.get.mockReset();
  api.get.mockImplementation((url) => {
    if (url === '/jobcards/1') return Promise.resolve({ data: JOBCARD });
    if (url === '/attachments/JOBCARD/1') return Promise.resolve({ data: [DRAWING] });
    if (url === '/assignments') return Promise.resolve(envelope(assignments));
    const empty = []; empty.items = []; empty.pagination = { total: 0, page: 1, pageSize: 20, totalPages: 1 };
    return Promise.resolve({ data: empty });
  });
  return api;
}

function renderView() {
  useAuth.setState({ token: 'test-token', user: HEAD });
  return render(
    <MemoryRouter initialEntries={['/jobcards/1']}>
      <Routes><Route path="/jobcards/:id" element={<JobcardView />} /></Routes>
    </MemoryRouter>,
  );
}

describe('a job card read by someone who got here through the assignment chain', () => {
  beforeEach(() => { localStorage.clear(); });

  it('renders, and shows the drawing that is assigned to them', async () => {
    mockApi({ assignments: [{ id: 10, status: 'ASSIGNED', pageNumbers: [2, 3], assignedTo: { id: HEAD.id, name: HEAD.name }, department: { id: 3, name: 'Fabrication', code: 'FAB' } }] });
    renderView();
    expect(await screen.findAllByText('Project JC-26-00001')).not.toHaveLength(0);
    expect(await screen.findByText('assembly-drawing.pdf')).toBeInTheDocument();
    // and the assignment summary under the card is built from those rows
    expect(await screen.findByText(/Page 2, 3/)).toBeInTheDocument();
    expect(screen.getByText(/Fabrication \(Fab Head\)/)).toBeInTheDocument();
  });

  it('hides a drawing that is assigned to somebody else', async () => {
    mockApi({ assignments: [{ id: 11, status: 'ASSIGNED', pageNumbers: [1], assignedTo: { id: 55, name: 'Someone Else' }, department: { id: 4, name: 'Quality', code: 'QC' } }] });
    renderView();
    expect(await screen.findAllByText('Project JC-26-00001')).not.toHaveLength(0);
    // the page still renders — it just has no file for them
    expect(await screen.findAllByText('No files')).not.toHaveLength(0);
    expect(screen.queryByText('assembly-drawing.pdf')).not.toBeInTheDocument();
  });

  it('reads every page of the assignment list, not just the first', async () => {
    const api = mockApi({ assignments: [] });
    renderView();
    await screen.findAllByText('Project JC-26-00001');
    await vi.waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/assignments', {
        params: { attachmentId: DRAWING.id, page: 1, pageSize: 100 },
      });
    });
  });
});
