import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Plus, Truck, Send, CheckCircle2, RotateCcw, FileText } from 'lucide-react';
import api from '../../lib/api';
import PageHeader from '../../components/ui/PageHeader';
import DataTable from '../../components/ui/DataTable';
import Pagination from '../../components/ui/Pagination';
import Badge from '../../components/ui/Badge';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import Modal from '../../components/ui/Modal';
import { downloadFile } from '../../lib/download';
import { useAuth } from '../../store/auth';
import { hasPermission } from '../../lib/permissions';
import { date } from '../../lib/format';
import toast from 'react-hot-toast';

// E-way bill modal: eligibility derived from the challan's consignment value
// against the notified threshold, plus the ready-to-use Part-A payload. The
// actual 12-digit EWB number is issued on the NIC portal and typed back on
// the challan — this modal never invents one.
function EwayBillModal({ challan, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!challan) return undefined;
    setData(null);
    setError(null);
    api.get(`/dispatch/${challan.id}/eway-bill`)
      .then((r) => setData(r.data))
      .catch(() => setError('Could not load the e-way bill derivation'));
    return undefined;
  }, [challan]);

  return (
    <Modal open={!!challan} onClose={onClose} title={`E-way bill — ${challan?.number || ''}`} size="lg">
      {error && <p className="text-sm text-danger-700">{error}</p>}
      {!error && !data && <p className="text-sm text-slate-500">Deriving…</p>}
      {data && (
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            {data.required
              ? <span className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-900">E-way bill required</span>
              : <span className="inline-flex items-center rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">Not required</span>}
            <span className="text-xs text-slate-500">consignment value ₹{Number(data.consignmentValue).toLocaleString('en-IN')} vs notified limit ₹{Number(data.threshold).toLocaleString('en-IN')}</span>
          </div>
          {data.ewayBillNo && (
            <p className={data.ewayBillNoValid ? 'text-emerald-800' : 'text-danger-700'}>
              EWB number on record: <strong>{data.ewayBillNo}</strong>{data.ewayBillNoValid === false && ' — invalid, must be 12 digits'}
            </p>
          )}
          <button
            type="button"
            className="btn-secondary !px-2 !py-1 text-xs"
            onClick={async () => {
              try {
                await downloadFile(`/dispatch/${challan.id}/eway-bill.json`, `eway-bill-${challan.number}.json`);
                toast.success('EWB JSON downloaded — review before uploading on the portal');
              } catch { toast.error('Download failed'); }
            }}
          >
            Download EWB JSON (bulk-upload shape)
          </button>
          {data.warnings.length > 0 && (
            <ul className="list-disc space-y-1 pl-5 text-xs text-amber-900">
              {data.warnings.map((w) => <li key={w}>{w}</li>)}
            </ul>
          )}
          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">Part A (type into the portal)</span>
              <button
                type="button"
                className="btn-secondary !px-2 !py-1 text-xs"
                onClick={async () => {
                  try { await navigator.clipboard.writeText(JSON.stringify(data.partA, null, 2)); toast.success('Part A JSON copied'); } catch { toast.error('Copy failed'); }
                }}
              >
                Copy JSON
              </button>
            </div>
            <pre className="max-h-72 overflow-auto rounded-lg bg-slate-900 p-3 text-xs leading-relaxed text-slate-100">{JSON.stringify(data.partA, null, 2)}</pre>
          </div>
          <p className="text-xs text-slate-500">Part B (vehicle {data.partB.vehicleNo || '—'}) is filled before movement; until then the bill has no validity on the portal.</p>
        </div>
      )}
    </Modal>
  );
}

export default function DispatchPage() {
  const navigate = useNavigate();
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ items: [], pagination: null });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const [ewbTarget, setEwbTarget] = useState(null);
  const user = useAuth((s) => s.user);
  const canUpdate = hasPermission(user, 'dispatch.update');

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const r = await api.get('/dispatch', { params: { page } });
      setData(r.data);
    } catch (err) {
      console.error(err);
      setError('Failed to load dispatch challans');
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { load(); }, [page]); // eslint-disable-line react-hooks/exhaustive-deps

  async function setStatus(id, status) {
    try {
      await api.post(`/dispatch/${id}/status/${status}`);
      toast.success(`Challan marked ${status.toLowerCase()}`);
      await load();
      return true;
    } catch (err) {
      console.error(err);
      toast.error(err.response?.data?.message || 'Failed to update challan status');
      return false;
    }
  }

  return (
    <div>
      <PageHeader title="Dispatch Challans" action={<Link to="/dispatch/new" className="btn-primary"><Plus className="w-4 h-4" /> New dispatch</Link>} />

      <div className="mb-4 flex items-center gap-1.5 text-xs text-slate-500 bg-white px-3 py-1.5 rounded-lg border border-slate-200/80 shadow-sm w-fit">
        <Truck className="w-3.5 h-3.5" />
        {data.pagination?.total ?? 0} challans
      </div>

      <DataTable
        loading={loading}
        error={error}
        onRetry={load}
        rows={data.items}
        emptyTitle="No dispatch challans"
        emptyDescription="Create a challan to ship goods out — stock is deducted automatically."
        emptyAction={{ label: 'New dispatch', onClick: () => navigate('/dispatch/new'), icon: Plus }}
        columns={[
          { key: 'number', title: 'Number' },
          { key: 'date', title: 'Date', render: (r) => date(r.date) },
          { key: 'party', title: 'Customer', render: (r) => r.party?.name },
          { key: 'vehicleNo', title: 'Vehicle' },
          { key: 'status', title: 'Status', render: (r) => <Badge status={r.status}>{r.status}</Badge> },
          { key: '__act', title: '', render: (r) => (
            <div className="flex gap-1 justify-end">
              {canUpdate && r.status === 'DRAFT' && <button className="btn-secondary !px-2 !py-1" onClick={() => setStatus(r.id, 'DISPATCHED')}><Send className="w-3.5 h-3.5" /> Dispatch</button>}
              <button className="btn-secondary !px-2 !py-1" title="E-way bill eligibility and Part-A data" onClick={() => setEwbTarget(r)}><FileText className="w-3.5 h-3.5" /> EWB</button>
              {canUpdate && r.status === 'DISPATCHED' && <button className="btn-secondary !px-2 !py-1" onClick={() => setStatus(r.id, 'DELIVERED')}><CheckCircle2 className="w-3.5 h-3.5" /> Deliver</button>}
              {canUpdate && ['DRAFT', 'DISPATCHED'].includes(r.status) && <button className="btn-secondary !px-2 !py-1 text-danger-700" onClick={() => setCancelTarget(r)}><RotateCcw className="w-3.5 h-3.5" /> Cancel dispatch</button>}
            </div>
          )},
        ]}
      />
      <Pagination pagination={data.pagination} onPage={setPage} />
      <EwayBillModal challan={ewbTarget} onClose={() => setEwbTarget(null)} />
      <ConfirmDialog
        open={!!cancelTarget}
        title="Cancel dispatch?"
        message={`Cancelling ${cancelTarget?.number || 'this dispatch'} restores its quantities to company stock. This cannot be undone.`}
        confirmLabel="Cancel dispatch"
        loading={cancelling}
        onClose={() => setCancelTarget(null)}
        onConfirm={async () => {
          setCancelling(true);
          if (await setStatus(cancelTarget.id, 'CANCELLED')) setCancelTarget(null);
          setCancelling(false);
        }}
      />
    </div>
  );
}
