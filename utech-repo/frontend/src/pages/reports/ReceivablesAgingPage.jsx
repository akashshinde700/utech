import { useEffect, useState } from 'react';
import { Clock3, RefreshCw } from 'lucide-react';
import api from '../../lib/api';
import PageHeader from '../../components/ui/PageHeader';
import { inr, todayLocal } from '../../lib/format';

/** ERPNext-style receivables ageing, bucketed by days past the due date. */
export default function ReceivablesAgingPage() {
  const [asOf, setAsOf] = useState(todayLocal);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  async function load(date = asOf) {
    setLoading(true);
    setError(null);
    try {
      const response = await api.get('/reports/receivables-aging.json', { params: { asOf: date } });
      setData(response.data);
    } catch {
      setError('Could not load receivables ageing');
    } finally {
      setLoading(false);
    }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, []);

  return (
    <div className="animate-fade-in space-y-5">
      <PageHeader title="Receivables Ageing" subtitle="Open invoice balances by days past the due date" icon={Clock3} />
      <div className="card flex flex-col gap-3 p-4 sm:flex-row sm:items-end sm:justify-between">
        <label className="text-sm text-slate-700" htmlFor="aging-asof">
          As of
          <input id="aging-asof" type="date" className="input mt-1" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
        </label>
        <button type="button" className="btn-secondary" onClick={() => load(asOf)}><RefreshCw className="h-4 w-4" /> Refresh</button>
      </div>
      {loading && <div className="text-sm text-slate-500">Loading ageing…</div>}
      {error && <div className="card p-8 text-center text-sm text-slate-600">{error}</div>}
      {!loading && !error && data && (
        <>
          {(data.warnings || []).map((w) => (
            <div key={w} className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{w}</div>
          ))}
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-6">
            {data.buckets.map((bucket) => (
              <div key={bucket.key} className="card p-4">
                <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{bucket.label}</div>
                <div className="mt-1 text-xl font-bold tabular-nums text-slate-900">{inr(data.totals[bucket.key] || 0)}</div>
              </div>
            ))}
            <div className="card border-brand-200 p-4">
              <div className="text-xs font-medium uppercase tracking-wide text-brand-700">Total outstanding</div>
              <div className="mt-1 text-xl font-bold tabular-nums text-brand-800">{inr(data.totals.total || 0)}</div>
            </div>
          </div>
          <div className="card overflow-x-auto">
            <table className="min-w-full">
              <thead><tr>
                <th className="table-th">Party</th>
                {data.buckets.map((b) => <th key={b.key} className="table-th text-right">{b.label}</th>)}
                <th className="table-th text-right">Total</th>
                <th className="table-th text-right">Invoices</th>
              </tr></thead>
              <tbody>
                {data.parties.map((party) => (
                  <tr key={party.partyId}>
                    <td className="table-td"><div className="font-medium">{party.name}</div><div className="text-xs text-slate-500">{party.code}</div></td>
                    {data.buckets.map((b) => <td key={b.key} className="table-td text-right tabular-nums">{inr(party.buckets[b.key] || 0)}</td>)}
                    <td className="table-td text-right font-semibold tabular-nums">{inr(party.buckets.total)}</td>
                    <td className="table-td text-right tabular-nums">{party.invoices.length}</td>
                  </tr>
                ))}
                {!data.parties.length && <tr><td className="table-td text-center text-slate-500" colSpan={data.buckets.length + 3}>No outstanding invoices</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
