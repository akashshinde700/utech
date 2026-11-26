import { useEffect, useState } from 'react';
import {
  AlertTriangle, ClipboardList, Factory, RefreshCw,
} from 'lucide-react';
import api from '../../lib/api';
import PageHeader from '../../components/ui/PageHeader';
import EmptyState from '../../components/ui/EmptyState';
import { quantity } from '../../lib/format';

/**
 * ERPNext-style Production Plan. Read-only by design: open jobcards and
 * pending back orders are exploded through each item's BOM to show what raw
 * material is short. Actual procurement/production remains an explicit act.
 */
export default function ProductionPlanPage() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const response = await api.get('/production/plan');
      setData(response.data);
    } catch {
      setError('Could not load the production plan');
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { load(); }, []);

  const bucketClass = (short) => short > 0 ? 'text-danger-700 font-semibold' : 'text-emerald-700';

  return (
    <div className="animate-fade-in space-y-5">
      <PageHeader
        title="Production Plan"
        subtitle="Open work demand exploded through BOMs — read-only, nothing is reserved"
        icon={Factory}
        actions={<button type="button" className="btn-secondary" onClick={load}><RefreshCw className="h-4 w-4" /> Refresh</button>}
      />

      {loading && <div className="text-sm text-slate-500">Building plan…</div>}
      {error && <div className="card p-8 text-center"><p className="text-sm text-slate-600">{error}</p><button className="btn-primary mt-4" onClick={load}>Retry</button></div>}

      {!loading && !error && (
        <>
          {(data?.warnings || []).map((warning) => (
            <div key={warning} className="card flex items-center gap-2 border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              <AlertTriangle className="h-4 w-4 shrink-0" /> {warning}
            </div>
          ))}

          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[
              ['Finished items', data?.totals.finishedItems ?? 0],
              ['Pending qty', quantity(data?.totals.pendingQty ?? 0)],
              ['Material lines', data?.totals.materialLines ?? 0],
              ['Short lines', data?.totals.shortLines ?? 0],
            ].map(([label, value]) => (
              <div key={label} className="card p-4">
                <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
                <div className="mt-1 text-2xl font-bold tabular-nums text-slate-900">{value}</div>
              </div>
            ))}
          </div>

          {!data?.demand?.length ? (
            <div className="card"><EmptyState icon={ClipboardList} title="No open demand" description="Open jobcards and pending back orders appear here automatically." /></div>
          ) : (
            <div className="card overflow-x-auto">
              <div className="border-b border-slate-100 px-5 py-3 text-sm font-semibold text-slate-700">Finished-goods demand</div>
              <table className="min-w-full">
                <thead><tr>
                  <th className="table-th">Item</th><th className="table-th">BOM</th>
                  <th className="table-th text-right">Job cards</th><th className="table-th text-right">Back orders</th>
                  <th className="table-th text-right">Pending</th><th className="table-th text-right">On hand</th>
                </tr></thead>
                <tbody>
                  {data.demand.map((row) => (
                    <tr key={row.itemId}>
                      <td className="table-td"><div className="font-medium">{row.name}</div><div className="text-xs text-slate-500">{row.code}</div></td>
                      <td className="table-td">{row.bomCode || <span className="text-amber-600">No BOM</span>}</td>
                      <td className="table-td text-right tabular-nums">{row.jobcardCount}</td>
                      <td className="table-td text-right tabular-nums">{row.backOrderCount}</td>
                      <td className="table-td text-right font-medium tabular-nums">{quantity(row.pendingQty)}</td>
                      <td className="table-td text-right tabular-nums">{quantity(row.onHandQty)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {!!data?.materials?.length && (
            <div className="card overflow-x-auto">
              <div className="border-b border-slate-100 px-5 py-3 text-sm font-semibold text-slate-700">Raw-material requirement</div>
              <table className="min-w-full">
                <thead><tr>
                  <th className="table-th">Item</th><th className="table-th">Used in BOM</th>
                  <th className="table-th text-right">Required</th><th className="table-th text-right">On hand</th>
                  <th className="table-th text-right">Shortage</th>
                </tr></thead>
                <tbody>
                  {data.materials.map((row) => (
                    <tr key={row.itemId}>
                      <td className="table-td"><div className="font-medium">{row.name}</div><div className="text-xs text-slate-500">{row.code}</div></td>
                      <td className="table-td text-xs text-slate-600">{row.boms.join(', ')}</td>
                      <td className="table-td text-right tabular-nums">{quantity(row.requiredQty)}</td>
                      <td className="table-td text-right tabular-nums">{quantity(row.onHandQty)}</td>
                      <td className={`table-td text-right tabular-nums ${bucketClass(row.shortQty)}`}>{quantity(row.shortQty)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
