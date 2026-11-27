import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Factory, PackageCheck, ClipboardCheck, CheckCheck, ShieldAlert, Loader2, Inbox,
} from 'lucide-react';
import PageHeader from '../../components/ui/PageHeader';
import DataTable from '../../components/ui/DataTable';
import Badge from '../../components/ui/Badge';
import api from '../../lib/api';
import { date, inr } from '../../lib/format';
import toast from 'react-hot-toast';

// The vendor portal: one screen where an external vendor sees exactly their
// own documents — purchase orders (with acknowledgment), open vendor work
// orders and their automated scorecard. Every number comes from endpoints
// scoped server-side to the login's party.

const RISK_COLORS = {
  LOW: 'bg-emerald-100 text-emerald-800',
  MEDIUM: 'bg-amber-100 text-amber-900',
  HIGH: 'bg-red-100 text-red-800',
  INSUFFICIENT_DATA: 'bg-slate-100 text-slate-600',
};

function Tile({ icon: Icon, label, value, tone }) {
  return (
    <div className="card flex items-center gap-3 p-4">
      <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-lg ${tone}`} aria-hidden="true">
        <Icon className="h-5 w-5" />
      </span>
      <div>
        <div className="text-xl font-bold text-slate-900">{value ?? '—'}</div>
        <div className="text-xs text-slate-500">{label}</div>
      </div>
    </div>
  );
}

function Scorecard() {
  const [card, setCard] = useState(null);
  useEffect(() => {
    api.get('/vendor-portal/scorecard').then((r) => setCard(r.data)).catch(() => setCard(false));
  }, []);
  if (!card) return null;
  if (card === false) return null;
  const pct = (v) => (v == null ? '—' : `${Math.round(v * 100)}%`);
  return (
    <div className="card p-5" data-testid="vendor-scorecard">
      <div className="flex flex-wrap items-center gap-3">
        <ShieldAlert className="h-4 w-4 text-slate-500" aria-hidden="true" />
        <span className="font-semibold text-slate-800">Your scorecard</span>
        <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${RISK_COLORS[card.riskBand] || RISK_COLORS.INSUFFICIENT_DATA}`}>
          {card.riskBand === 'INSUFFICIENT_DATA' ? 'Not enough receipts yet' : `${card.riskBand} risk${card.grade != null ? ` — ${card.grade}/100` : ''}`}
        </span>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
        {[
          ['Receipt acceptance', pct(card.metrics.acceptanceRate)],
          ['On-time delivery', pct(card.metrics.onTimeRate)],
          ['Return rate', pct(card.metrics.returnRate)],
          ['Orders acknowledged', pct(card.metrics.acknowledgmentRate)],
        ].map(([label, value]) => (
          <div key={label} className="rounded-lg bg-slate-50 px-3 py-2">
            <dt className="text-xs text-slate-600">{label}</dt>
            <dd className="font-mono font-semibold text-slate-800">{value}</dd>
          </div>
        ))}
      </dl>
      {card.flags.length > 0 && (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-amber-900">
          {card.flags.map((f) => <li key={f}>{f}</li>)}
        </ul>
      )}
      <p className="mt-2 text-xs text-slate-500">{card.note}</p>
    </div>
  );
}

export default function VendorPortalPage() {
  const [summary, setSummary] = useState(null);
  const [pos, setPos] = useState(null);
  const [vwos, setVwos] = useState([]);
  const [error, setError] = useState(null);
  const [acknowledging, setAcknowledging] = useState(false);

  async function load() {
    setError(null);
    try {
      const [s, p, w] = await Promise.all([
        api.get('/vendor-portal/summary'),
        api.get('/vendor-portal/purchase-orders'),
        api.get('/vendor-portal/vendor-work-orders'),
      ]);
      setSummary(s.data);
      setPos(p.data.items);
      setVwos(w.data.items);
    } catch (err) {
      console.error(err);
      setError(err.response?.data?.message || 'Could not load the vendor portal');
    }
  }
  useEffect(() => { load(); }, []);

  async function acknowledge(po) {
    setAcknowledging(true);
    try {
      await api.post(`/vendor-portal/purchase-orders/${po.id}/acknowledge`);
      toast.success(`${po.number} acknowledged — the buyer has been notified`);
      await load();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not acknowledge the order');
    } finally {
      setAcknowledging(false);
    }
  }

  const canAcknowledge = (r) => r.status === 'APPROVED' && !r.acknowledgedAt;

  return (
    <div className="animate-fade-in space-y-5">
      <PageHeader
        title="Vendor Portal"
        subtitle="Your purchase orders, work in progress and performance — all in one place"
        icon={Factory}
      />

      {error && <p className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800" role="alert">{error}</p>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile icon={ClipboardCheck} label="Open purchase orders" value={summary?.openPurchaseOrders} tone="bg-brand-50 text-brand-600" />
        <Tile icon={Inbox} label="Awaiting your acknowledgment" value={summary?.awaitingAcknowledgment} tone="bg-amber-50 text-amber-600" />
        <Tile icon={PackageCheck} label="Goods receipts" value={summary?.goodsReceipts} tone="bg-emerald-50 text-emerald-600" />
        <Tile icon={Factory} label="Open work orders" value={summary?.openWorkOrders} tone="bg-slate-100 text-slate-600" />
      </div>

      <Scorecard />

      <div className="space-y-2">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500">Purchase orders</h2>
        <DataTable
          loading={pos === null && !error}
          error={error && pos === null ? error : null}
          onRetry={load}
          rows={pos || []}
          emptyTitle="No purchase orders yet"
          emptyDescription="When the buyer releases an order for you, it appears here for acknowledgment."
          columns={[
            { key: 'number', title: 'Number', render: (r) => <span className="font-mono font-semibold">{r.number}</span> },
            { key: 'date', title: 'Date', render: (r) => date(r.date) },
            { key: 'expectedDate', title: 'Expected', render: (r) => (r.expectedDate ? date(r.expectedDate) : '—') },
            { key: 'total', title: 'Value', render: (r) => inr(r.total) },
            { key: 'status', title: 'Status', render: (r) => <Badge status={r.status}>{r.status}</Badge> },
            {
              key: 'ack', title: 'Acknowledged',
              render: (r) => (r.acknowledgedAt
                ? <span className="text-xs font-semibold text-emerald-700">{date(r.acknowledgedAt)}</span>
                : <span className="text-xs text-slate-400">—</span>),
            },
            {
              key: '__act', title: '', render: (r) => (
                canAcknowledge(r) && (
                  <button
                    type="button"
                    className="btn-primary !px-2 !py-1 text-xs"
                    disabled={acknowledging}
                    onClick={() => acknowledge(r)}
                  >
                    {acknowledging ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCheck className="h-3.5 w-3.5" />} Acknowledge
                  </button>
                )
              ),
            },
          ]}
        />
      </div>

      <div className="space-y-2">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500">Work orders</h2>
        {vwos.length === 0 && !error && <p className="card p-4 text-sm text-slate-500">No vendor work orders yet.</p>}
        {vwos.map((w) => (
          <div key={w.id} className="card p-4">
            <div className="flex flex-wrap items-center gap-2">
              <Link to="/vendor-work-orders" className="font-mono font-semibold text-brand-700">{w.number}</Link>
              <Badge status={w.status}>{w.status}</Badge>
              <span className="ml-auto text-xs text-slate-500">
                {w.expectedReturnDate ? `Expected back ${date(w.expectedReturnDate)}` : `Raised ${date(w.date)}`}
              </span>
            </div>
            {w.scopeDescription && <p className="mt-1 text-sm text-slate-600">{w.scopeDescription}</p>}
          </div>
        ))}
      </div>
    </div>
  );
}
