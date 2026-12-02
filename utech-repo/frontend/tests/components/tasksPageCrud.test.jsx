import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
vi.mock('react-hot-toast', () => {
  const api = { success: vi.fn(), error: vi.fn(), loading: vi.fn(), dismiss: vi.fn() };
  const fn = Object.assign(vi.fn(), api);
  return { default: fn, toast: fn, Toaster: () => null };
});
import TasksPage from '../../src/pages/tasks/TasksPage';
import { useAuth } from '../../src/store/auth';

const ADMIN = {
  id: 1, name: 'Admin', role: 'SUPERADMIN', hierarchyLevel: 0,
  permissions: ['task.read', 'task.create', 'task.update', 'task.delete'],
};

const TASK = {
  id: 42,
  jobcardId: 7,
  departmentId: 1,
  processId: 11,
  title: 'OD turning',
  displayTitle: 'OD turning',
  notes: 'Turn to 24.98 mm',
  status: 'IN_PROGRESS',
  priority: 'HIGH',
  progressPercent: 50,
  plannedStartAt: '2026-12-01T00:00:00.000Z',
  dueDate: '2026-12-10T00:00:00.000Z',
  estimatedHours: 4,
  requiresApproval: false,
  dependsOnOperationId: null,
  jobcard: { id: 7, number: 'JC-26-00007', project: null, party: null },
  process: { id: 11, code: 'P-011', name: 'OD Turning', stage: 'Machining' },
  assignees: [
    { id: 100, userId: 9, status: 'COMPLETED', user: { id: 9, name: 'Operator Nine', email: 'op9@utech.local' } },
    { id: 101, userId: 10, status: 'PENDING', user: { id: 10, name: 'Operator Ten', email: 'op10@utech.local' } },
  ],
  assigneeTotal: 2,
  assigneeDoneCount: 1,
  parentOperation: null,
};

function page(items) {
  return { data: { items, pagination: { total: items.length, page: 1, pageSize: 10, totalPages: 1 } } };
}

function mockApi() {
  const api = globalThis.__apiMock;
  api.get.mockReset();
  api.post.mockReset();
  api.put.mockReset();
  api.delete.mockReset();
  api.get.mockImplementation((url) => {
    if (url === '/tasks') return Promise.resolve(page([TASK]));
    if (url === '/tasks/dashboard') {
      return Promise.resolve({ data: {
        summary: { total: 1, notStarted: 0, inProgress: 1, onHold: 0, submitted: 0, completed: 0, overdue: 0 },
        byStage: [{ stage: 'Machining', total: 1, completed: 0, inProgress: 1, overdue: 0 }],
      } });
    }
    if (url === '/tasks/42') return Promise.resolve({ data: TASK });
    if (url === '/tasks/42/notes') return Promise.resolve({ data: [] });
    if (url === '/tasks/42/activity') return Promise.resolve({ data: [] });
    if (url === '/attachments/TASK/42') return Promise.resolve({ data: [] });
    if (url === '/departments') return Promise.resolve(page([{ id: 1, name: 'Machining', code: 'MACH', isActive: true }]));
    if (url === '/processes') {
      return Promise.resolve(page([{ id: 11, name: 'OD Turning', stage: 'Machining', departmentId: 1, isActive: true, displayOrder: 1 }]));
    }
    if (url === '/jobcards') {
      return Promise.resolve(page([{ id: 7, number: 'JC-26-00007', itemDescription: 'Shaft', party: { name: 'Acme' } }]));
    }
    if (url === '/users') {
      return Promise.resolve(page([
        { id: 9, name: 'Operator Nine', email: 'op9@utech.local', isActive: true },
        { id: 10, name: 'Operator Ten', email: 'op10@utech.local', isActive: true },
      ]));
    }
    if (url === '/tasks/workload') {
      return Promise.resolve({ data: [
        { id: 9, name: 'Operator Nine', roleName: 'OPERATOR', activeTasks: 1, pendingTasks: 0, overdueTasks: 0 },
        { id: 10, name: 'Operator Ten', roleName: 'OPERATOR', activeTasks: 0, pendingTasks: 1, overdueTasks: 0 },
      ] });
    }
    return Promise.resolve(page([]));
  });
  api.post.mockResolvedValue({ data: { ...TASK, id: 55 } });
  api.put.mockResolvedValue({ data: TASK });
  api.delete.mockResolvedValue({ data: { ok: true } });
  return api;
}

function renderPage() {
  useAuth.setState({ token: 'test-token', user: ADMIN });
  return render(<MemoryRouter><TasksPage /></MemoryRouter>);
}

describe('Task Progress is database-backed CRUD', () => {
  beforeEach(() => { localStorage.clear(); });

  it('renders rows from the API and never asks for an oversized list', async () => {
    const api = mockApi();
    renderPage();
    expect(await screen.findByText('OD turning')).toBeInTheDocument();
    // the operator names appear in the row and in the filter dropdown
    expect(screen.getAllByText('Operator Nine').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Operator Ten').length).toBeGreaterThan(0);
    for (const call of api.get.mock.calls.filter(([url]) => url === '/tasks')) {
      if (call[1]?.params?.pageSize != null) expect(call[1].params.pageSize).toBeLessThanOrEqual(100);
    }
  });

  it('opens the edit form prefilled from the selected database row', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();
    await screen.findByText('OD turning');
    await user.click(screen.getByRole('button', { name: 'Edit OD turning' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Task #42' });
    expect(within(dialog).getByLabelText(/Task Title/i)).toHaveValue('OD turning');
    expect(within(dialog).getByLabelText(/Description/i)).toHaveValue('Turn to 24.98 mm');
    // both operators are loaded from the task's authoritative assignee rows
    expect(within(dialog).getByText('Operator Nine')).toBeInTheDocument();
    expect(within(dialog).getByText('Operator Ten')).toBeInTheDocument();
  });

  it('saves edits back to the API', async () => {
    const user = userEvent.setup();
    const api = mockApi();
    renderPage();
    await screen.findByText('OD turning');
    await user.click(screen.getByRole('button', { name: 'Edit OD turning' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Task #42' });
    const title = within(dialog).getByLabelText(/Task Title/i);
    await user.clear(title);
    await user.type(title, 'OD turning — final');
    await user.click(within(dialog).getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/tasks/42', expect.objectContaining({
      title: 'OD turning — final',
      departmentId: 1,
      processId: 11,
      assigneeIds: [9, 10],
    })));
    // no reassignment call when the operator set did not change
    expect(api.post).not.toHaveBeenCalledWith('/tasks/42/assign', expect.anything());
  });

  it('deletes a task from the row action', async () => {
    const user = userEvent.setup();
    const api = mockApi();
    renderPage();
    await screen.findByText('OD turning');
    await user.click(screen.getByRole('button', { name: 'Delete OD turning' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete this Task Progress?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete task' }));
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/tasks/42'));
  });
});
