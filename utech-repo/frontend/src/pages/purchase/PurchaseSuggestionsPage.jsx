import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle, ClipboardList, Loader2, RefreshCw, ShoppingCart,
} from 'lucide-react';
import api from '../../lib/api';
import PageHeader from '../../components/ui/PageHeader';
import EmptyState from '../../components/ui/EmptyState';
import FormField from '../../components/ui/FormField';
import { styles } from '../../lib/formStyles';
import { inr, quantity, todayLocal } from '../../lib/format';
import toast from 'react-hot-toast';

/**
 * ERPNext-style reorder screen: low-stock items enriched with the last GRN
 * vendor and rate, turned into ONE pending-approval purchase order.
 * Creating the PO never books stock — approval and GRN still do that.
 */
export default function PurchaseSuggestionsPage() {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [parties, setParties] = useState([]);
  const [vendorId, setVendorId] = useState('');
  const [date, setDate] = useState(todayLocal);
  const [selected, setSelected] = useState([]);
  const [edits, setEdits] = useState({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [suggestions, partyResponse] = await Promise.all([
        api.get('/purchase-orders/suggestions'),
        api.get('/parties', { params: { type: 'VENDOR', pageSize: 200 } }),
      ]);
      const rows = suggestions.data.suggestions || [];
      setData(suggestions.data);
      setParties((partyResponse.data && partyResponse.data.items) || []);
      setSelected(rows.map((r) => r.itemId));
      setEdits(Object.fromEntries(rows.map((r) => [r.itemId, { qty: r.suggestedQty, rate: r.rate }])));
      const vendorCounts = rows.reduce((map, r) => {
        if (r.vendorId) map.set(r.vendorId, (map.get(r.vendorId) || 0) + 1);
        return map;
      }, new Map());
      const preferred = [...vendorCounts.entries()].sort((a, b) => b[1] - a[1])[0];
      setVendorId(preferred ? String(preferred[0]) : '');
    } catch {
      setError('Could not load purchase suggestions');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  const rows = useMemo(() => data?.suggestions || [], [data]);
  const chosen = useMemo(() => rows.filter((r) => selected.includes(r.itemId)), [rows, selected]);
  const estimated = chosen.reduce((sum, r) => {
    const e = edits[r.itemId] || {};
    return sum + Number(e.qty || 0) * Number(e.rate || 0);
  }, 0);

  function setEdit(itemId, key, value) {
    setEdits((prev) => ({ ...prev, [itemId]: { ...(prev[itemId] || {}), [key]: value } }));
  }

  function toggle(itemId) {
    setSelected((prev) => prev.includes(itemId) ? prev.filter((id) => id !== itemId) : [...prev, itemId]);
  }

  async function createOrder() {
    if (!vendorId) { toast.error('Select a vendor first'); return; }
    if (!chosen.length) { toast.error('Select at least one item'); return; }
    setBusy(true);
    try {
      const res = await api.post('/purchase-orders/suggestions/purchase-order', {
        partyId: Number(vendorId),
        date,
        notes: 'Created from low-stock purchase suggestions',
        items: chosen.map((r) => ({
          itemId: r.itemId,
          qty: Number((edits[r.itemId] || {}).qty || r.suggestedQty),
          rate: Number((edits[r.itemId] || {}).rate || r.rate),
          gstRate: r.gstRate,
        })),
      });
      toast.success('Draft purchase order created — approve it to continue');
      navigate(`/purchase-orders/${res.data.id}`);
    } catch {
      // shared interceptor shows the server message
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <div className="text-sm text-slate-500">Loading suggestions…</div>;
  if (error) {
    return <div className="card p-8 text-center"><p className="text-sm text-slate-600">{error}</p><button className="btn-primary mt-4" onClick={load}>Retry</button></div>;
  }

  return (
    <div className="animate-fade-in space-y-5">
      <PageHeader
        title="Purchase Suggestions"
        subtitle="Items at or below their reorder level, with the last supplier and rate"
        icon={ShoppingCart}
        actions={<button type="button" className="btn-secondary" onClick={load}><RefreshCw className="h-4 w-4" /> Refresh</button>}
      />

      {rows.length === 0 ? (
        <EmptyState icon={ClipboardList} title="Nothing to reorder" description="Set a minimum stock on items to see purchase suggestions here." />
      ) : (
        <>
          {(data?.warnings || []).map((warning) => (
            <div key={warning} className="card flex items-center gap-2 border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              <AlertTriangle className="h-4 w-4 shrink-0" /> {warning}
            </div>
          ))}

          <div className="card overflow-x-auto">
            <table className="min-w-full">
              <thead>
                <tr>
                  <th className="table-th">Select</th>
                  <th className="table-th">Item</th>
                  <th className="table-th text-right">On hand</th>
                  <th className="table-th text-right">Min</th>
                  <th className="table-th text-right">Short</th>
                  <th className="table-th text-right">Order qty</th>
                  <th className="table-th text-right">Rate</th>
                  <th className="table-th">Last supplier</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const checked = selected.includes(row.itemId);
                  const edit = edits[row.itemId] || {};
                  return (
                    <tr key={row.itemId} className={checked ? '' : 'opacity-60'}>
                      <td className="table-td">
                        <input
                          type="checkbox"
                          aria-label={`Select ${row.name}`}
                          checked={checked}
                          onChange={() => toggle(row.itemId)}
                        />
                      </td>
                      <td className="table-td">
                        <div className="font-medium text-slate-800">{row.name}</div>
                        <div className="text-xs text-slate-500">
                          {row.code}{row.uom ? ` · ${row.uom}` : ''}
                          {row.method === 'lead-time ROP' && (
                            <span className="ml-1 text-brand-600"> · ROP {quantity(row.reorderPoint)}</span>
                          )}
                        </div>
                      </td>
                      <td className="table-td text-right tabular-nums">{quantity(row.currentStock)}</td>
                      <td className="table-td text-right tabular-nums">{quantity(row.minStock)}</td>
                      <td className="table-td text-right font-medium text-amber-700 tabular-nums">{quantity(row.shortQty)}</td>
                      <td className="table-td text-right">
                        <input
                          className={`${styles.input} h-9 w-24 text-right`}
                          aria-label={`Order quantity for ${row.name}`}
                          type="number" min="0" step="0.001"
                          value={edit.qty ?? row.suggestedQty}
                          onChange={(e) => setEdit(row.itemId, 'qty', e.target.value)}
                        />
                      </td>
                      <td className="table-td text-right">
                        <input
                          className={`${styles.input} h-9 w-24 text-right`}
                          aria-label={`Rate for ${row.name}`}
                          type="number" min="0" step="0.01"
                          value={edit.rate ?? row.rate}
                          onChange={(e) => setEdit(row.itemId, 'rate', e.target.value)}
                        />
                      </td>
                      <td className="table-td text-xs text-slate-600">
                        {row.vendorName || <span className="text-slate-400">Choose a vendor below</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="card flex flex-col gap-4 p-5 lg:flex-row lg:items-end lg:justify-between">
            <div className="grid flex-1 grid-cols-1 gap-4 sm:grid-cols-2">
              <FormField id="suggestion-vendor" label="Vendor" hint="Applied to every selected line" required>
                <select id="suggestion-vendor" className={styles.input} value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
                  <option value="">Select vendor…</option>
                  {parties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </FormField>
              <FormField id="suggestion-date" label="Order date">
                <input id="suggestion-date" type="date" className={styles.input} value={date} onChange={(e) => setDate(e.target.value)} />
              </FormField>
            </div>
            <div className="flex flex-col items-start gap-2 sm:items-end">
              <div className="text-sm text-slate-600">Estimated value: <strong className="text-slate-900">{inr(estimated)}</strong></div>
              <button type="button" className={`${styles.primaryBtn} w-full sm:w-auto`} onClick={createOrder} disabled={busy || !selected.length}>
                {busy ? <><Loader2 className="h-4 w-4 animate-spin" /> Creating…</> : <><ShoppingCart className="h-4 w-4" /> Create draft PO ({chosen.length})</>}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
