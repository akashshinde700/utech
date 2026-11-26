import { useEffect, useState } from 'react';
import {
  AlertTriangle, BarChart3, ClipboardList, RefreshCw,
} from 'lucide-react';
import api from '../../lib/api';
import PageHeader from '../../components/ui/PageHeader';
import EmptyState from '../../components/ui/EmptyState';
import { inr, quantity } from '../../lib/format';

const CLASS_COLORS = {
  A: 'bg-brand-100 text-brand-700',
  B: 'bg-amber-100 text-amber-800',
  C: 'bg-slate-100 text-slate-600',
};

function Badge({ children }) {
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${CLASS_COLORS[children] || 'bg-slate-100 text-slate-600'}`}>{children || '—'}</span>;
}

/**
 * ABC-XYZ / EOQ decision support built from the immutable stock ledger.
 * Read-only: nothing here reserves stock, posts a movement or creates a PO.
 */
export default function InventoryAbcPage() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [filter, setFilter] = useState('ALL');

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const response = await api.get('/dashboard/inventory-abc.json');
      setData(response.data);
    } catch {
      setError('Could not load the inventory analysis');
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { load(); }, []);

  const rows = (data?.items || []).filter((r) => filter === 'ALL' || r.abc === filter);

  return (
    <div className="animate-fade-in space-y-5">
      <PageHeader
        title="Inventory ABC / EOQ"
        subtitle="Consumption value, demand variability and order quantity from the stock ledger — read-only"
        icon={BarChart3}
        actions={<button type="button" className="btn-secondary" onClick={load}><RefreshCw className="h-4 w-4" /> Refresh</button>}
      />

      {loading && <div className="text-sm text-slate-500">Analysing stock movements…</div>}
      {error && <div className="card p-8 text-center"><p className="text-sm text-slate-600">{error}</p><button className="btn-primary mt-4" onClick={load}>Retry</button></div>}

      {!loading && !error && data && (
        <>
          {(data.warnings || []).map((warning) => (
            <div key={warning} className="card flex items-start gap-2 border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {warning}
            </div>
          ))}

          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[
              ['Annual consumption value', inr(data.totals.annualConsumptionValue)],
              ['A items (weekly count)', data.totals.aItems],
              ['B items (monthly count)', data.totals.bItems],
              ['Below reorder point', data.totals.belowReorderPoint],
            ].map(([label, value]) => (
              <div key={label} className="card p-4">
                <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
                <div className="mt-1 text-2xl font-bold tabular-nums text-slate-900">{value}</div>
              </div>
            ))}
          </div>

          <div className="card flex flex-wrap items-center gap-2 p-3">
            <span className="text-xs font-medium uppercase tracking-wide text-slate-500">Class</span>
            {['ALL', 'A', 'B', 'C'].map((key) => (
              <button
                key={key}
                type="button"
                className={`rounded-full px-3 py-1 text-xs font-medium ${filter === key ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                onClick={() => setFilter(key)}
              >
                {key === 'ALL' ? 'All items' : `${key} · ${data.totals[`${key.toLowerCase()}Items`]}`}
              </button>
            ))}
            <span className="ml-auto text-xs text-slate-500">Count cadence: A weekly · B monthly · C quarterly</span>
          </div>

          {!rows.length ? (
            <div className="card"><EmptyState icon={ClipboardList} title="No movements in this class" description="Dispatch, production and jobwork out-movements feed this analysis." /></div>
          ) : (
            <div className="card overflow-x-auto">
              <table className="min-w-full">
                <thead><tr>
                  <th className="table-th">Item</th>
                  <th className="table-th">ABC / XYZ</th>
                  <th className="table-th text-right">Annual qty</th>
                  <th className="table-th text-right">Annual value</th>
                  <th className="table-th text-right">ROP</th>
                  <th className="table-th text-right">Safety</th>
                  <th className="table-th text-right">EOQ</th>
                  <th className="table-th text-right">On hand</th>
                  <th className="table-th">Count</th>
                </tr></thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.itemId}>
                      <td className="table-td">
                        <div className="font-medium text-slate-800">{row.name}</div>
                        <div className="text-xs text-slate-500">{row.code}{row.uom ? ` · ${row.uom}` : ''}</div>
                      </td>
                      <td className="table-td"><span className="flex gap-1"><Badge>{row.abc}</Badge><Badge>{row.xyz}</Badge></span></td>
                      <td className="table-td text-right tabular-nums">{quantity(row.annualQty)}</td>
                      <td className="table-td text-right tabular-nums">{inr(row.annualValue)}</td>
                      <td className="table-td text-right tabular-nums">{quantity(row.reorderPoint)}</td>
                      <td className="table-td text-right tabular-nums">{quantity(row.safetyStock)}</td>
                      <td className="table-td text-right tabular-nums">{quantity(row.eoq)}</td>
                      <td className={`table-td text-right tabular-nums ${row.currentStock <= row.reorderPoint && row.reorderPoint > 0 ? 'font-semibold text-amber-700' : ''}`}>
                        {quantity(row.currentStock)}
                      </td>
                      <td className="table-td text-xs text-slate-600">{row.cycleCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-xs text-slate-500">
            EOQ assumptions: ₹{data.assumptions.orderingCost} per order · {Math.round(data.assumptions.holdingRate * 100)}% annual holding cost ·
            {' '}{data.assumptions.leadTimeDays}-day lead time · {data.assumptions.months} months of ledger history. Review before ordering.
          </p>
        </>
      )}
    </div>
  );
}
