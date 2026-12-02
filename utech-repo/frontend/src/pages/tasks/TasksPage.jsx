import { useEffect, useMemo, useState } from 'react';
import {
  Plus, ListChecks, Clock, PauseCircle, CheckCircle2, AlertTriangle,
  Layers, Search, X, Send, Trash2, Users, Pencil, RotateCcw,
} from 'lucide-react';
import api from '../../lib/api';
import fetchAllPages from '../../lib/fetchAllPages';
import PageHeader from '../../components/ui/PageHeader';
import DataTable from '../../components/ui/DataTable';
import Pagination from '../../components/ui/Pagination';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import FormField from '../../components/ui/FormField';
import Badge from '../../components/ui/Badge';
import EmptyState from '../../components/ui/EmptyState';
import { styles } from '../../lib/formStyles';
import { date } from '../../lib/format';
import { useAuth } from '../../store/auth';
import { hasPermission } from '../../lib/permissions';
import { stageLabel, stageNumber } from '../../lib/workflowStages';
import TaskDetail from './TaskDetail';
import TaskFormModal, { PRIORITIES } from './TaskFormModal';
import toast from 'react-hot-toast';

const STATUSES = ['NOT_STARTED', 'ASSIGNED', 'ACCEPTED', 'IN_PROGRESS', 'ON_HOLD', 'SUBMITTED', 'COMPLETED', 'REJECTED', 'CANCELLED', 'REOPENED'];

const CARD_META = [
  { key: 'total', label: 'Total Tasks', icon: ListChecks, color: 'text-brand-600 bg-brand-50', apply: () => ({}) },
  { key: 'notStarted', label: 'Not Started', icon: Layers, color: 'text-slate-600 bg-slate-100', apply: () => ({ status: 'NOT_STARTED' }) },
  { key: 'inProgress', label: 'In Progress', icon: Clock, color: 'text-blue-600 bg-blue-50', apply: () => ({ status: 'ACCEPTED,IN_PROGRESS,REOPENED' }) },
  { key: 'onHold', label: 'On Hold', icon: PauseCircle, color: 'text-amber-600 bg-amber-50', apply: () => ({ status: 'ON_HOLD' }) },
  { key: 'submitted', label: 'Pending Review', icon: Send, color: 'text-purple-600 bg-purple-50', apply: () => ({ status: 'SUBMITTED' }) },
  { key: 'completed', label: 'Completed', icon: CheckCircle2, color: 'text-success-600 bg-success-50', apply: () => ({ status: 'COMPLETED' }) },
  { key: 'overdue', label: 'Overdue', icon: AlertTriangle, color: 'text-danger-600 bg-danger-50', apply: () => ({ overdue: '1' }) },
];

const EMPTY_FILTERS = {
  status: '', priority: '', stage: '', assignedToId: '', search: '', completion: '', overdue: '', unassigned: '',
};

export default function TasksPage() {
  const user = useAuth((s) => s.user);
  const canCreate = hasPermission(user, 'task.create');
  const canUpdate = hasPermission(user, 'task.update');
  const canDelete = hasPermission(user, 'task.delete');

  const [page, setPage] = useState(1);
  const [data, setData] = useState({ items: [], pagination: null });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [dashboard, setDashboard] = useState(null);
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [processes, setProcesses] = useState([]);
  const [users, setUsers] = useState([]);
  const [deleting, setDeleting] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(null);
  const [openTaskId, setOpenTaskId] = useState(null);

  const activeFilterCount = Object.values(filters).filter(Boolean).length;

  async function load() {
    setLoading(true);
    setError(null);
    try {
      // the list API's free-text filter is `q`, not `search`
      const { search, ...rest } = filters;
      const params = { page, ...rest, q: search };
      Object.keys(params).forEach((k) => { if (params[k] === '' || params[k] == null) delete params[k]; });
      const r = await api.get('/tasks', { params });
      setData(r.data);
    } catch (err) {
      console.error(err);
      setError('Failed to load tasks');
    } finally {
      setLoading(false);
    }
  }

  async function loadDashboard() {
    try {
      const r = await api.get('/tasks/dashboard');
      setDashboard(r.data);
    } catch {
      setDashboard(null);
    }
  }

  function refresh() { load(); loadDashboard(); }

  useEffect(() => { load(); }, [page, filters]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { loadDashboard(); }, []);
  useEffect(() => {
    // all option lists come from the database, not a hardcoded array
    if (hasPermission(user, 'process.read')) {
      fetchAllPages(api, '/processes', { isActive: true }).then(setProcesses).catch(() => setProcesses([]));
    }
    if (hasPermission(user, 'user.read')) {
      fetchAllPages(api, '/users', { isActive: true }).then(setUsers).catch(() => setUsers([]));
    }
  }, [user]);

  const stageOptions = useMemo(() => {
    const stages = [...new Set(processes.map((p) => p.stage).filter(Boolean))];
    return stages
      .sort((a, b) => (stageNumber(a) ?? 99) - (stageNumber(b) ?? 99) || a.localeCompare(b))
      .map((s) => ({ value: s, label: stageLabel(s) }));
  }, [processes]);

  function patchFilters(patch) {
    setPage(1);
    setFilters((f) => ({ ...f, ...patch }));
  }

  function clearFilters() {
    setPage(1);
    setFilters(EMPTY_FILTERS);
  }

  async function confirmDelete() {
    setDeleteBusy(true);
    try {
      await api.delete(`/tasks/${deleting.id}`);
      toast.success('Task deleted');
      setDeleting(null);
      refresh();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to delete task');
    } finally {
      setDeleteBusy(false);
    }
  }

  async function reopenTask(task) {
    try {
      await api.patch(`/tasks/${task.id}/status`, {
        status: 'REOPENED',
        reason: 'Reopened from Task Progress for correction',
      });
      toast.success('Task reopened');
      refresh();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to reopen task');
    }
  }

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Task Progress"
        subtitle="Live from the database — add, assign, edit, track, review and rework"
        action={canCreate && (
          <button type="button" className="btn-primary" onClick={() => setAdding(true)}>
            <Plus className="w-4 h-4" /> Add Task
          </button>
        )}
      />

      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-4 mb-6">
        {CARD_META.map((c) => {
          const active = (c.key === 'overdue' && filters.overdue === '1')
            || (c.key !== 'overdue' && c.key !== 'total' && filters.status === c.apply().status && !filters.overdue);
          return (
            <button
              key={c.key}
              type="button"
              onClick={() => (active ? clearFilters() : patchFilters({ ...EMPTY_FILTERS, ...c.apply() }))}
              className={`card p-4 flex items-center gap-3 text-left transition-colors hover:border-brand-300 ${active ? 'ring-2 ring-brand-400 border-brand-300' : ''}`}
              title={`${c.label} — click to filter`}
            >
              <span className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${c.color}`} aria-hidden="true">
                <c.icon className="w-5 h-5" />
              </span>
              <div className="min-w-0">
                <div className="text-xl font-bold text-slate-900 tabular-nums">{dashboard ? dashboard.summary[c.key] : '—'}</div>
                <div className="text-[11px] text-slate-500 font-medium uppercase tracking-wide truncate">{c.label}</div>
              </div>
            </button>
          );
        })}
      </div>

      {dashboard?.byStage?.length > 0 && (
        <div className="card-flat p-4 mb-6 overflow-x-auto scroll-x-hint">
          <div className="text-sm font-semibold text-slate-800 mb-3 flex items-center gap-2">
            <Layers className="w-4 h-4 text-brand-600" /> Workflow Stages (from Process Master)
          </div>
          <div className="flex gap-3 min-w-max">
            {dashboard.byStage
              .slice()
              .sort((a, b) => (stageNumber(a.stage) ?? 99) - (stageNumber(b.stage) ?? 99))
              .map((s) => (
                <button
                  key={s.stage}
                  type="button"
                  onClick={() => patchFilters({ ...EMPTY_FILTERS, stage: filters.stage === s.stage ? '' : s.stage })}
                  className={`text-left rounded-xl border px-3 py-2.5 min-w-[150px] transition-colors ${filters.stage === s.stage ? 'border-brand-400 bg-brand-50' : 'border-slate-200 bg-white hover:bg-slate-50'}`}
                >
                  <div className="text-xs font-semibold text-slate-700 truncate">{stageLabel(s.stage)}</div>
                  <div className="text-lg font-bold text-slate-900 tabular-nums">{s.total}</div>
                  <div className="text-[10px] text-slate-500">{s.completed} done · {s.inProgress} active{s.overdue ? ` · ${s.overdue} late` : ''}</div>
                </button>
              ))}
          </div>
        </div>
      )}

      <div className="card p-4 mb-4 flex flex-wrap items-end gap-3">
        <FormField id="f-search" label="Search" className="max-w-[220px]">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              id="f-search"
              className={`${styles.input} pl-8`}
              value={filters.search}
              onChange={(e) => patchFilters({ search: e.target.value })}
              placeholder="Title, jobcard, operator…"
            />
          </div>
        </FormField>
        <FormField id="f-status" label="Status" className="max-w-[170px]">
          <select id="f-status" className={styles.input} value={filters.status} onChange={(e) => patchFilters({ status: e.target.value, overdue: '' })}>
            <option value="">All statuses</option>
            {STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}
          </select>
        </FormField>
        <FormField id="f-priority" label="Priority" className="max-w-[140px]">
          <select id="f-priority" className={styles.input} value={filters.priority} onChange={(e) => patchFilters({ priority: e.target.value })}>
            <option value="">All</option>
            {PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </FormField>
        <FormField id="f-stage" label="Stage" className="max-w-[200px]">
          <select id="f-stage" className={styles.input} value={filters.stage} onChange={(e) => patchFilters({ stage: e.target.value })}>
            <option value="">All stages</option>
            {stageOptions.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
        </FormField>
        <FormField id="f-assignee" label="Operator" className="max-w-[190px]">
          <select id="f-assignee" className={styles.input} value={filters.assignedToId} onChange={(e) => patchFilters({ assignedToId: e.target.value })}>
            <option value="">All operators</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </FormField>
        <FormField id="f-completion" label="Completion" className="max-w-[160px]">
          <select id="f-completion" className={styles.input} value={filters.completion} onChange={(e) => patchFilters({ completion: e.target.value })}>
            <option value="">All</option>
            <option value="pending">Open / pending</option>
            <option value="done">Completed</option>
          </select>
        </FormField>
        <label className="flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-600">
          <input
            type="checkbox"
            className="h-4 w-4 accent-brand-600"
            checked={filters.unassigned === '1'}
            onChange={(e) => patchFilters({ unassigned: e.target.checked ? '1' : '' })}
          />
          Unassigned
        </label>
        {activeFilterCount > 0 && (
          <button type="button" className="btn-secondary text-xs" onClick={clearFilters}>
            <X className="w-3.5 h-3.5" /> Clear ({activeFilterCount})
          </button>
        )}
      </div>

      {!loading && !error && data.items.length === 0 ? (
        <div className="card-flat">
          <EmptyState
            icon={ListChecks}
            title={activeFilterCount ? 'No tasks match these filters' : 'No tasks yet'}
            description={activeFilterCount ? 'Clear the filters or create a new task.' : 'Add a task and assign it to get the workflow moving.'}
            action={canCreate ? { label: 'Add Task', onClick: () => setAdding(true), icon: Plus } : undefined}
          />
        </div>
      ) : (
        <DataTable
          loading={loading}
          error={error}
          onRetry={load}
          rows={data.items}
          onRowClick={(r) => setOpenTaskId(r.id)}
          columns={[
            {
              key: 'title', title: 'Task', render: (r) => (
                <div className="min-w-[170px]">
                  <div className="font-medium text-slate-800">{r.displayTitle}</div>
                  <div className="text-xs text-slate-400">
                    {r.jobcard.number}
                    {r.process?.stage ? ` · ${stageLabel(r.process.stage)}` : ''}
                    {r.parentOperation ? ' · Rework' : ''}
                  </div>
                </div>
              ),
            },
            {
              key: 'assignedTo', title: 'Assigned Operators', render: (r) => (
                (r.assignees || []).length ? (
                  <div className="flex flex-wrap items-center gap-1 min-w-[140px]">
                    {r.assignees.map((a) => (
                      <span
                        key={a.id}
                        className={`text-[11px] rounded-full border px-2 py-0.5 ${a.status === 'COMPLETED'
                          ? 'bg-success-50 border-success-100 text-success-700'
                          : 'bg-slate-50 border-slate-200 text-slate-600'}`}
                      >
                        {a.status === 'COMPLETED' ? '✓ ' : ''}{a.user.name}
                      </span>
                    ))}
                    {r.assigneeTotal > 1 && (
                      <span className="text-[11px] text-slate-400 inline-flex items-center gap-1">
                        <Users className="w-3 h-3" />{r.assigneeDoneCount}/{r.assigneeTotal}
                      </span>
                    )}
                  </div>
                ) : <span className="text-slate-400">Unassigned</span>
              ),
            },
            { key: 'priority', title: 'Priority', render: (r) => <Badge status={r.priority}>{r.priority}</Badge> },
            {
              key: 'progressPercent', title: 'Progress', width: 140, render: (r) => (
                <div className="flex items-center gap-2">
                  <div className="w-20 h-1.5 rounded-full bg-slate-100 overflow-hidden">
                    <div className="h-full bg-brand-500 rounded-full" style={{ width: `${r.progressPercent}%` }} />
                  </div>
                  <span className="text-xs tabular-nums text-slate-500">{r.progressPercent}%</span>
                </div>
              ),
            },
            {
              key: 'dueDate', title: 'Due', render: (r) => (r.dueDate
                ? <span className={r.overdue ? 'text-danger-600 font-medium' : ''}>{date(r.dueDate)}</span>
                : '—'),
            },
            {
              key: 'status', title: 'Status', render: (r) => (
                <Badge status={r.overdue ? 'OVERDUE' : r.status}>{r.overdue ? 'OVERDUE' : r.status.replace(/_/g, ' ')}</Badge>
              ),
            },
            {
              key: '__actions', title: '', width: canDelete ? 96 : 48, render: (r) => (
                <div className="flex items-center gap-1">
                  {canUpdate && !['COMPLETED', 'CANCELLED', 'REJECTED'].includes(r.status) && (
                    <button
                      type="button"
                      title="Edit task"
                      aria-label={`Edit ${r.displayTitle}`}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-brand-600 hover:bg-brand-50"
                      onClick={(e) => { e.stopPropagation(); setEditing(r); }}
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                  )}
                  {canUpdate && r.status === 'COMPLETED' && (
                    <button
                      type="button"
                      title="Reopen task"
                      aria-label={`Reopen ${r.displayTitle}`}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-amber-600 hover:bg-amber-50"
                      onClick={(e) => { e.stopPropagation(); reopenTask(r); }}
                    >
                      <RotateCcw className="w-4 h-4" />
                    </button>
                  )}
                  {canDelete && (
                    <button
                      type="button"
                      title="Delete task"
                      aria-label={`Delete ${r.displayTitle}`}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-danger-600 hover:bg-danger-50"
                      onClick={(e) => { e.stopPropagation(); setDeleting(r); }}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ),
            },
          ]}
        />
      )}
      <Pagination pagination={data.pagination} onPage={setPage} />

      <TaskFormModal
        open={adding}
        task={null}
        onClose={() => setAdding(false)}
        onSaved={refresh}
      />
      <TaskFormModal
        open={!!editing}
        task={editing}
        onClose={() => setEditing(null)}
        onSaved={refresh}
      />

      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        onConfirm={confirmDelete}
        loading={deleteBusy}
        variant="destructive"
        title="Delete this Task Progress?"
        confirmLabel="Delete task"
        message={deleting
          ? `"${deleting.displayTitle}" on ${deleting.jobcard?.number || 'this project'}${(deleting.assignees || []).length
            ? ` — assigned to ${deleting.assignees.map((a) => a.user.name).join(', ')}`
            : ''}. This cannot be undone. A task that already has completion history must be cancelled instead.`
          : ''}
      />

      {openTaskId && (
        <TaskDetail
          taskId={openTaskId}
          onClose={() => setOpenTaskId(null)}
          onChanged={refresh}
        />
      )}
    </div>
  );
}