import { useState } from 'react';
import { FileSpreadsheet, FileCode2, Download, Loader2 } from 'lucide-react';
import PageHeader from '../../components/ui/PageHeader';
import { styles } from '../../lib/formStyles';
import { downloadFile } from '../../lib/download';
import toast from 'react-hot-toast';

const REPORTS = [
  { key: 'invoices', name: 'Invoices', desc: 'All invoices with GST breakup', endpoint: '/reports/invoices.xlsx', file: 'invoices.xlsx' },
  { key: 'jobcards', name: 'Jobcards', desc: 'Production jobcards summary', endpoint: '/reports/jobcards.xlsx', file: 'jobcards.xlsx' },
  { key: 'items', name: 'Items', desc: 'Item master with stock + pricing', endpoint: '/reports/items.xlsx', file: 'items.xlsx' },
  { key: 'expenses', name: 'Expenses', desc: 'Operational expenses by date/category', endpoint: '/reports/expenses.xlsx', file: 'expenses.xlsx' },
  { key: 'customer-stock', name: 'Customer Stock', desc: 'Customer-owned material lots and status', endpoint: '/reports/customer-stock.xlsx', file: 'customer-stock.xlsx' },
  { key: 'vendor-stock', name: 'Vendor Stock', desc: 'Material currently outstanding at vendors', endpoint: '/reports/vendor-stock.xlsx', file: 'vendor-stock.xlsx' },
  { key: 'stock-ledger', name: 'Stock Ledger', desc: 'Every stock movement, company + customer', endpoint: '/reports/stock-ledger.xlsx', file: 'stock-ledger.xlsx' },
];

// Tally accepts XML masters/vouchers — these are the same endpoints the Tally
// connector uses, surfaced here so the export is reachable without a script.
const TALLY_EXPORTS = [
  { key: 'tally-parties', name: 'Ledgers (Parties)', desc: 'Customers and vendors as Tally ledgers', endpoint: '/tally/export/masters?type=parties', file: 'tally-ledgers.xml' },
  { key: 'tally-items', name: 'Stock Items', desc: 'Active items with UOM and GST details', endpoint: '/tally/export/masters?type=items', file: 'tally-stock-items.xml' },
  // the voucher endpoint rejects a request with no date range, so this card
  // carries one; `needsRange` tells the page to append the chosen dates
  { key: 'tally-vouchers', name: 'Sales Vouchers', desc: 'Issued, paid and partially paid invoices for the chosen period', endpoint: '/tally/export/vouchers?type=invoices', file: 'tally-sales-vouchers.xml', needsRange: true },
];

function ReportCard({ report, busy, downloading, onDownload, icon: Icon, tone }) {
  const active = downloading === report.key;
  return (
    <div className="card flex flex-col p-5">
      <div className="flex flex-1 items-start gap-3">
        <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-lg ${tone === 'amber' ? 'bg-amber-50 text-amber-600' : 'bg-brand-50 text-brand-600'}`} aria-hidden="true">
          <Icon className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-slate-800">{report.name}</div>
          <div className="mt-0.5 text-xs text-slate-500">{report.desc}</div>
        </div>
      </div>
      <div className="mt-4 border-t border-slate-100 pt-3">
        <button
          type="button"
          className={`${styles.secondaryBtn} !h-9 w-full !py-1.5 sm:w-auto`}
          onClick={() => onDownload(report)}
          disabled={busy}
          aria-busy={active}
          aria-label={`Download ${report.name}${tone === 'amber' ? ' for Tally' : ' report'}${report.file.endsWith('.xlsx') ? ' as XLSX' : ' as XML'}`}
        >
          {active ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Preparing…
            </>
          ) : (
            <>
              <Download className="h-4 w-4" aria-hidden="true" /> {report.file.endsWith('.xlsx') ? 'Download .xlsx' : 'Download .xml'}
            </>
          )}
        </button>
      </div>
    </div>
  );
}

export default function ReportsPage() {
  // key of the report currently downloading (null when idle) — the active
  // button shows a spinner and every button is disabled so downloads queue up
  // one at a time instead of racing
  const [downloading, setDownloading] = useState(null);
  const monthStart = new Date();
  monthStart.setDate(1);
  // Format from the LOCAL date parts. toISOString() converts to UTC first, so
  // east of Greenwich a local midnight lands on the previous day — the
  // Education Mode preset was handing back the 30th instead of the 1st.
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const [from, setFrom] = useState(iso(monthStart));
  const [to, setTo] = useState(iso(new Date()));

  // Tally running in Education Mode posts a voucher only if it is dated the
  // 1st, 2nd or 31st of a month. Work out which of those days the chosen
  // range actually contains, so the warning is about THIS range, not general
  // advice the user has to apply themselves.
  const EDU_DAYS = [1, 2, 31];
  const eduDaysInRange = (() => {
    if (!from || !to) return [];
    const start = new Date(`${from}T00:00:00`);
    const end = new Date(`${to}T00:00:00`);
    if (Number.isNaN(start) || Number.isNaN(end) || end < start) return [];
    const out = [];
    for (const d = new Date(start); d <= end && out.length < 8; d.setDate(d.getDate() + 1)) {
      if (EDU_DAYS.includes(d.getDate())) out.push(iso(new Date(d)));
    }
    return out;
  })();

  function useEducationModeRange() {
    const now = new Date();
    setFrom(iso(new Date(now.getFullYear(), now.getMonth(), 1)));
    setTo(iso(new Date(now.getFullYear(), now.getMonth(), 2)));
  }

  async function handleDownload(report) {
    if (downloading) return;
    if (report.needsRange && (!from || !to)) {
      toast.error('Pick a from and to date for the voucher export');
      return;
    }
    setDownloading(report.key);
    try {
      const endpoint = report.needsRange
        ? `${report.endpoint}&from=${from}&to=${to}`
        : report.endpoint;
      const result = await downloadFile(endpoint, report.file);
      if (result?.truncated) {
        toast.error(`${report.name} downloaded but is incomplete — capped at ${result.rowLimit ?? 5000} rows. Narrow the date range and export again.`, { duration: 8000 });
      } else {
        toast.success(`${report.name} downloaded`);
      }
    } catch (err) {
      // 401/403 already surfaced by the axios interceptor; anything else gets
      // a readable message instead of a silent no-op
      if (!err.response?.status) toast.error('Download failed — check your connection');
      else if (err.response.status !== 401 && err.response.status !== 403) {
        toast.error(err.response?.data?.message || 'Download failed — check permissions');
      }
    } finally {
      setDownloading(null);
    }
  }

  return (
    <div className="animate-fade-in space-y-5">
      <div>
        <PageHeader title="Reports & Exports" subtitle="Download data as XLSX" />
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {REPORTS.map((r) => (
            <ReportCard
              key={r.key}
              report={r}
              icon={FileSpreadsheet}
              busy={downloading != null}
              downloading={downloading}
              onDownload={handleDownload}
            />
          ))}
        </div>
      </div>

      <div>
        <PageHeader title="Tally Export" subtitle="Download XML files to import into Tally (ERP 9 / Prime)" />
        <div className="mb-4 flex flex-wrap items-end gap-3 rounded-lg border border-amber-200 bg-amber-50/60 p-3">
          <div>
            <label htmlFor="tally-from" className="block text-xs font-medium text-slate-600">Vouchers from</label>
            <input id="tally-from" type="date" className={`${styles.input} !h-9`} value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div>
            <label htmlFor="tally-to" className="block text-xs font-medium text-slate-600">Vouchers to</label>
            <input id="tally-to" type="date" className={`${styles.input} !h-9`} value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          <button type="button" className={`${styles.secondaryBtn} !h-9`} onClick={useEducationModeRange}>
            Education Mode range
          </button>
          <p className="min-w-[16rem] flex-1 text-xs text-slate-600">
            The voucher export needs a period. Ledgers and Stock Items ignore these dates.
            {eduDaysInRange.length ? (
              <span className="mt-1 block font-medium text-amber-800">
                Tally in Education Mode only posts vouchers dated the 1st, 2nd or 31st. This range covers{' '}
                {eduDaysInRange.join(', ')} — only invoices on those dates will import.
              </span>
            ) : (
              <span className="mt-1 block font-medium text-danger-700">
                This range contains no 1st, 2nd or 31st, so Tally in Education Mode will refuse every voucher in it.
                Use the Education Mode range button, or widen the dates.
              </span>
            )}
          </p>
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {TALLY_EXPORTS.map((r) => (
            <ReportCard
              key={r.key}
              report={r}
              icon={FileCode2}
              tone="amber"
              busy={downloading != null}
              downloading={downloading}
              onDownload={handleDownload}
            />
          ))}
        </div>
        <p className="mt-3 text-xs text-slate-500">
          XML exports use the Tally Prime 2.1 format. Connect a Tally server on your LAN to push data directly.
        </p>
      </div>
    </div>
  );
}
