import { useEffect, useMemo, useState } from 'react';
import { CheckSquare, Loader2, Square } from 'lucide-react';
import api from '../../lib/api';
import fetchAllPages from '../../lib/fetchAllPages';
import Modal from '../../components/ui/Modal';
import FormField from '../../components/ui/FormField';
import SearchableSelect from '../../components/ui/SearchableSelect';
import { styles } from '../../lib/formStyles';
import { required, validateAll } from '../../lib/validation';
import { useAuth } from '../../store/auth';
import { WORKFLOW_STAGES, stageLabel, stageNumber } from '../../lib/workflowStages';
import toast from 'react-hot-toast';

const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'];

const emptyForm = {
  jobcardId: '', departmentId: '', processId: '', title: '', notes: '',
  assigneeIds: [], priority: 'MEDIUM', plannedStartAt: '', dueDate: '',
  estimatedHours: '', requiresApproval: false, dependsOnOperationId: '',
};

function toInputDate(value) {
  return value ? String(value).slice(0, 10) : '';
}

/**
 * Create or edit a JobcardOperation (Task Progress row).
 *
 * Everything selectable comes from the database: jobcards, departments,
 * processes/stages, employees and existing tasks for dependency selection.
 * Assignment is a real multi-operator list; the server keeps the legacy
 * primary assignee in sync for older queries.
 */
export default function TaskFormModal({ open, task, onClose, onSaved }) {
  const user = useAuth((s) => s.user);
  const scopedDeptId = user?.scopeToDepartment ? user.departmentId : null;
  const editing = !!task;
  const terminal = task && ['COMPLETED', 'CANCELLED', 'REJECTED'].includes(task.status);

  const [form, setForm] = useState(emptyForm);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [departments, setDepartments] = useState([]);
  const [processes, setProcesses] = useState([]);
  const [jobcards, setJobcards] = useState([]);
  const [people, setPeople] = useState([]);
  const [projectTasks, setProjectTasks] = useState([]);
  const [loadingOptions, setLoadingOptions] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setForm(task ? {
      jobcardId: task.jobcardId || task.jobcard?.id || '',
      departmentId: task.departmentId || task.department?.id || scopedDeptId || '',
      processId: task.processId || task.process?.id || '',
      title: task.title || '',
      notes: task.notes || '',
      assigneeIds: (task.assignees || []).map((a) => a.userId),
      priority: task.priority || 'MEDIUM',
      plannedStartAt: toInputDate(task.plannedStartAt),
      dueDate: toInputDate(task.dueDate),
      estimatedHours: task.estimatedHours == null ? '' : String(Number(task.estimatedHours)),
      requiresApproval: !!task.requiresApproval,
      dependsOnOperationId: task.dependsOnOperationId || '',
    } : {
      ...emptyForm,
      departmentId: scopedDeptId || '',
    });
  }, [open, task, scopedDeptId]);

  // master data
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingOptions(true);
    Promise.all([
      fetchAllPages(api, '/departments', { isActive: 'true' }),
      fetchAllPages(api, '/processes', { isActive: true }),
      fetchAllPages(api, '/jobcards', { sortBy: 'createdAt', sortDir: 'desc' }),
    ])
      .then(([deps, procs, cards]) => {
        if (cancelled) return;
        setDepartments(deps || []);
        setProcesses(procs || []);
        setJobcards(cards || []);
      })
      .catch(() => {
        if (!cancelled) toast.error('Could not load task form options');
      })
      .finally(() => { if (!cancelled) setLoadingOptions(false); });
    return () => { cancelled = true; };
  }, [open]);

  // employees + their workload for the chosen department
  useEffect(() => {
    if (!open || !form.departmentId) { setPeople([]); return; }
    let cancelled = false;
    api.get('/tasks/workload', { params: { departmentId: form.departmentId } })
      .then((r) => { if (!cancelled) setPeople(r.data || []); })
      .catch(() => { if (!cancelled) setPeople([]); });
    return () => { cancelled = true; };
  }, [open, form.departmentId]);

  // existing tasks on the same project, for dependency selection
  useEffect(() => {
    if (!open || !form.jobcardId) { setProjectTasks([]); return; }
    let cancelled = false;
    fetchAllPages(api, '/tasks', { jobcardId: form.jobcardId, sortBy: 'createdAt', sortDir: 'asc' })
      .then((rows) => { if (!cancelled) setProjectTasks(rows || []); })
      .catch(() => { if (!cancelled) setProjectTasks([]); });
    return () => { cancelled = true; };
  }, [open, form.jobcardId]);

  const jobcardOptions = useMemo(() => jobcards.map((j) => ({
    value: j.id,
    label: `${j.number}${j.itemDescription ? ` — ${j.itemDescription}` : ''}`,
    subtitle: j.party?.name,
  })), [jobcards]);

  const departmentOptions = useMemo(() => departments.map((d) => ({
    value: d.id, label: d.name, subtitle: d.code,
  })), [departments]);

  // a department-scoped user only sees their department's processes + globals;
  // managers see globals + the selected department's processes
  const processOptions = useMemo(() => {
    const deptId = Number(form.departmentId) || null;
    return (processes || [])
      .filter((p) => (scopedDeptId
        // the API only lets a scoped user file their OWN department's items;
        // global processes are manager-only (task.controller.resolveProcess)
        ? p.departmentId === scopedDeptId
        : (!p.departmentId || !deptId || p.departmentId === deptId)))
      .slice()
      .sort((a, b) => (stageNumber(a.stage) ?? 99) - (stageNumber(b.stage) ?? 99)
        || (a.displayOrder ?? 0) - (b.displayOrder ?? 0)
        || a.name.localeCompare(b.name))
      .map((p) => ({
        value: p.id,
        label: p.name,
        subtitle: p.stage ? stageLabel(p.stage) : 'No stage',
      }));
  }, [processes, form.departmentId, scopedDeptId]);

  const assigneeOptions = useMemo(() => (people || [])
    .slice()
    .sort((a, b) => (a.roleName === 'OPERATOR' ? 0 : 1) - (b.roleName === 'OPERATOR' ? 0 : 1)
      || a.name.localeCompare(b.name))
    .map((u) => ({
      value: u.id,
      label: u.name,
      subtitle: `${u.roleName || 'User'} · Active: ${u.activeTasks} · Pending: ${u.pendingTasks}${u.overdueTasks ? ` · Overdue: ${u.overdueTasks}` : ''}`,
    })), [people]);

  const dependencyOptions = useMemo(() => (projectTasks || [])
    .filter((t) => t.id !== task?.id)
    .map((t) => ({
      value: t.id,
      label: t.displayTitle || t.title || t.process?.name || `Task #${t.id}`,
      subtitle: `${t.status.replace(/_/g, ' ')}${t.process?.stage ? ` · ${t.process.stage}` : ''}`,
    })), [projectTasks, task?.id]);

  function setField(key, value) {
    setForm((f) => {
      const next = { ...f, [key]: value };
      if (key === 'departmentId') {
        next.assigneeIds = [];
        // a process from another department would be rejected by the server
        if (next.processId) {
          const proc = processes.find((p) => p.id === Number(next.processId));
          if (proc?.departmentId && proc.departmentId !== Number(value)) next.processId = '';
        }
      }
      if (key === 'processId' && value && !next.title) {
        const proc = processes.find((p) => p.id === Number(value));
        if (proc) next.title = proc.name;
      }
      return next;
    });
    setErrors((e) => (e[key] ? { ...e, [key]: undefined } : e));
  }

  function toggleAssignee(id) {
    setForm((f) => ({
      ...f,
      assigneeIds: f.assigneeIds.includes(id)
        ? f.assigneeIds.filter((x) => x !== id)
        : [...f.assigneeIds, id],
    }));
  }

  async function save() {
    if (terminal) return;
    const { errors: nextErrors, ok } = validateAll(form, {
      jobcardId: (v) => required(v, 'Project / Jobcard'),
      departmentId: (v) => required(v, 'Department'),
      ...(scopedDeptId ? { processId: (v) => required(v, 'Task Progress item') } : {}),
    });
    if (!ok) {
      setErrors(nextErrors);
      toast.error('Please fix the highlighted fields');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        jobcardId: Number(form.jobcardId),
        departmentId: Number(form.departmentId),
        processId: form.processId ? Number(form.processId) : null,
        title: form.title.trim() || null,
        notes: form.notes.trim() || null,
        assigneeIds: form.assigneeIds.map(Number),
        priority: form.priority,
        plannedStartAt: form.plannedStartAt || null,
        dueDate: form.dueDate || null,
        estimatedHours: form.estimatedHours === '' ? null : Number(form.estimatedHours),
        requiresApproval: !!form.requiresApproval,
        dependsOnOperationId: form.dependsOnOperationId ? Number(form.dependsOnOperationId) : null,
      };
      if (editing) {
        // jobcardId is immutable through the update schema
        delete payload.jobcardId;
        const beforeIds = (task.assignees || []).map((a) => a.userId).sort();
        const afterIds = payload.assigneeIds.slice().sort();
        const assigneesChanged = beforeIds.join(',') !== afterIds.join(',');
        if (assigneesChanged && beforeIds.length && !afterIds.length) {
          throw new Error('A task must keep at least one operator once it has been assigned. Cancel it instead if it is no longer needed.');
        }
        const { data } = await api.put(`/tasks/${task.id}`, payload);
        // assignee changes have their own audited endpoint so existing
        // operators' completion ticks survive a change that only adds someone
        if (assigneesChanged && afterIds.length) {
          await api.post(`/tasks/${task.id}/assign`, {
            assigneeIds: payload.assigneeIds,
            notes: 'Operators updated from the Edit Task form.',
          });
        }
        toast.success('Task updated');
        onSaved?.(data);
      } else {
        const { data } = await api.post('/tasks', payload);
        toast.success('Task created');
        onSaved?.(data);
      }
      onClose?.();
    } catch (err) {
      toast.error(err.response?.data?.message || err.message || 'Failed to save task');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? `Edit Task #${task.id}` : 'Add Task'}
      description={editing
        ? 'Changes are saved to the database and recorded in task activity'
        : 'Create a task from the manufacturing workflow and assign it to operators'}
      size="lg"
      footer={
        <>
          <button type="button" className={styles.secondaryBtn} onClick={onClose} disabled={saving}>Cancel</button>
          {!terminal && (
            <button type="button" className={styles.primaryBtn} onClick={save} disabled={saving || loadingOptions}>
              {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {saving ? 'Saving…' : editing ? 'Save Changes' : 'Create Task'}
            </button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        {terminal && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
            This task is {task.status.toLowerCase()}. Reopen it first if its details need to change.
          </div>
        )}

        <FormField id="task-jobcard" label="Project / Jobcard" required error={errors.jobcardId}>
          <SearchableSelect
            id="task-jobcard"
            value={form.jobcardId}
            onChange={(v) => setField('jobcardId', v)}
            options={jobcardOptions}
            placeholder={loadingOptions ? 'Loading projects…' : 'Select jobcard…'}
            disabled={editing}
          />
        </FormField>

        <div className={styles.formGrid}>
          <FormField
            id="task-dept"
            label="Department"
            required
            error={errors.departmentId}
            hint={scopedDeptId ? 'Locked to your department' : undefined}
          >
            <SearchableSelect
              id="task-dept"
              value={form.departmentId}
              onChange={(v) => setField('departmentId', v)}
              options={departmentOptions}
              placeholder="Select department…"
              disabled={!!scopedDeptId || terminal}
              allowClear={false}
            />
          </FormField>
          <FormField id="task-process" label="Task Progress Item / Sub-Process" required={!!scopedDeptId} error={errors.processId}>
            <SearchableSelect
              id="task-process"
              value={form.processId}
              onChange={(v) => setField('processId', v)}
              options={processOptions}
              placeholder={form.departmentId ? 'Select process…' : 'Pick a department first'}
              disabled={!form.departmentId || terminal}
            />
          </FormField>
        </div>

        <FormField id="task-title" label="Task Title" hint="Blank uses the selected process name">
          <input
            id="task-title"
            className={styles.input}
            value={form.title}
            onChange={(e) => setField('title', e.target.value)}
            placeholder="e.g. Complete OD turning as per drawing"
            disabled={terminal}
          />
        </FormField>

        <FormField id="task-notes" label="Description / Instructions">
          <textarea
            id="task-notes"
            rows={3}
            className={styles.textarea}
            value={form.notes}
            onChange={(e) => setField('notes', e.target.value)}
            disabled={terminal}
          />
        </FormField>

        <FormField
          id="task-assignees"
          label="Assign Operators"
          hint="Tick everyone who will work on this. Each ticks their own checkbox; the task closes when all are done."
        >
          <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100">
            {!form.departmentId && <div className="px-3 py-4 text-sm text-slate-400">Select a department to list its employees.</div>}
            {form.departmentId && !assigneeOptions.length && <div className="px-3 py-4 text-sm text-slate-400">No active employees in this department.</div>}
            {assigneeOptions.map((o) => {
              const on = form.assigneeIds.includes(o.value);
              return (
                <button
                  key={o.value}
                  type="button"
                  onClick={() => !terminal && toggleAssignee(o.value)}
                  className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left text-sm hover:bg-slate-50 disabled:opacity-60"
                  disabled={terminal}
                >
                  {on ? <CheckSquare className="w-4 h-4 text-brand-600 shrink-0" /> : <Square className="w-4 h-4 text-slate-300 shrink-0" />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-slate-700">{o.label}</span>
                    <span className="block truncate text-[11px] text-slate-400">{o.subtitle}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </FormField>

        <div className={styles.formGrid3}>
          <FormField id="task-priority" label="Priority">
            <select id="task-priority" className={styles.input} value={form.priority} onChange={(e) => setField('priority', e.target.value)} disabled={terminal}>
              {PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </FormField>
          <FormField id="task-start" label="Planned Start">
            <input id="task-start" type="date" className={styles.input} value={form.plannedStartAt} onChange={(e) => setField('plannedStartAt', e.target.value)} disabled={terminal} />
          </FormField>
          <FormField id="task-due" label="Due Date">
            <input id="task-due" type="date" className={styles.input} value={form.dueDate} onChange={(e) => setField('dueDate', e.target.value)} disabled={terminal} />
          </FormField>
        </div>

        <div className={styles.formGrid}>
          <FormField id="task-hours" label="Estimated Hours">
            <input
              id="task-hours"
              type="number"
              step="0.5"
              min="0"
              className={styles.input}
              value={form.estimatedHours}
              onChange={(e) => setField('estimatedHours', e.target.value)}
              disabled={terminal}
            />
          </FormField>
          <FormField id="task-dependency" label="Depends On (optional)" hint="Informational — does not block starting">
            <SearchableSelect
              id="task-dependency"
              value={form.dependsOnOperationId}
              onChange={(v) => setField('dependsOnOperationId', v)}
              options={dependencyOptions}
              placeholder="No dependency"
              disabled={terminal}
            />
          </FormField>
        </div>

        <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50/60 p-3 cursor-pointer">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-brand-600"
            checked={form.requiresApproval}
            onChange={(e) => setField('requiresApproval', e.target.checked)}
            disabled={terminal}
          />
          <span className="text-sm">
            <span className="font-medium text-slate-800">Needs my approval before it closes</span>
            <span className="block text-xs text-slate-500">
              Operators submit the work for review; a manager approves it or sends it back for rework.
            </span>
          </span>
        </label>
      </div>
    </Modal>
  );
}

export { PRIORITIES, WORKFLOW_STAGES };