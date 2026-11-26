import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  FileJson2, Download, Loader2, AlertTriangle, CheckCircle2, Info, ArrowRight,
} from 'lucide-react';
import PageHeader from '../../components/ui/PageHeader';
import FormField from '../../components/ui/FormField';
import { styles } from '../../lib/formStyles';
import { downloadFile } from '../../lib/download';
import toast from 'react-hot-toast';

const RETURNS = [
  {
    key: 'gstr1',
    name: 'GSTR-1',
    desc: 'B2B, B2C, credit notes, HSN summary and invoice count for the season',
    endpoint: (period) => `/reports/gstr-1.json?period=${period}`,
    file: (period) => `gstr1-${period}.json`,
  },
  {
    key: 'gstr3b',
    name: 'GSTR-3B (worksheet)',
    desc: 'Outward supplies and tax liability, net of processed credit notes',
    endpoint: (period) => `/reports/gstr-3b.json?period=${period}`,
    file: (period) => `gstr3b-${period}.json`,
  },
];

function currentMonth() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function toPortalPeriod(month) {
  const [year, mon] = String(month).split('-');
  return `${mon}${year}`;
}

export default function GstReturnsPage() {
  const [month, setMonth] = useState(currentMonth);
  const [busy, setBusy] = useState(null);
  const [warnings, setWarnings] = useState([]);

  async function download(report) {
    if (busy) return;
    const period = toPortalPeriod(month);
    if (!/^\d{6}$/.test(period)) {
      toast.error('Choose a filing month first');
      return;
    }
    setBusy(report.key);
    setWarnings([]);
    try {
      const result = await downloadFile(report.endpoint(period), report.file(period));
      setWarnings(result?.warnings || []);
      if (result?.warnings?.length) {
        toast(`${report.name} downloaded — check ${result.warnings.length} review note(s) below`, { icon: '⚠️', duration: 8000 });
      } else {
        toast.success(`${report.name} downloaded`);
      }
    } catch (err) {
      if (!err.response) toast.error('Download failed — check your connection');
      else if (![401, 403].includes(err.response.status)) {
        toast.error(err.response?.data?.message || 'Download failed');
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="animate-fade-in space-y-5">
      <PageHeader
        title="GST Filing Exports"
        subtitle="Review-ready JSON files for the GST portal — nothing is filed automatically"
        icon={FileJson2}
        action={<Link to="/reports" className="btn-secondary"><ArrowRight className="h-4 w-4" /> Other exports</Link>}
      />

      <div className="card max-w-xl p-5">
        <FormField id="gst-period" label="Filing month" hint="The whole calendar month is included.">
          <input
            id="gst-period"
            type="month"
            className={styles.input}
            value={month}
            max={currentMonth()}
            onChange={(e) => { setMonth(e.target.value); setWarnings([]); }}
          />
        </FormField>
        <p className="mt-2 text-xs text-slate-500">
          Portal period: <span className="font-mono font-semibold text-slate-700">{toPortalPeriod(month)}</span>.
          Set <code className="rounded bg-slate-100 px-1">COMPANY_GSTIN</code> in the backend environment before downloading.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {RETURNS.map((report) => (
          <div key={report.key} className="card flex flex-col p-5">
            <div className="flex items-start gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-600" aria-hidden="true">
                <FileJson2 className="h-5 w-5" />
              </span>
              <div>
                <div className="font-semibold text-slate-800">{report.name}</div>
                <div className="mt-0.5 text-xs text-slate-500">{report.desc}</div>
              </div>
            </div>
            <button
              type="button"
              className={`${styles.secondaryBtn} mt-4 w-full sm:w-auto`}
              disabled={!!busy}
              aria-busy={busy === report.key}
              aria-label={`Download ${report.name} JSON`}
              onClick={() => download(report)}
            >
              {busy === report.key
                ? <><Loader2 className="h-4 w-4 animate-spin" /> Preparing…</>
                : <><Download className="h-4 w-4" /> Download .json</>}
            </button>
          </div>
        ))}
      </div>

      {warnings.length > 0 && (
        <div className="card border-amber-200 bg-amber-50 p-5" role="status">
          <div className="flex items-center gap-2 font-semibold text-amber-900">
            <AlertTriangle className="h-4 w-4" aria-hidden="true" /> Review before filing
          </div>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-amber-900">
            {warnings.map((warning) => <li key={warning}>{warning}</li>)}
          </ul>
        </div>
      )}

      <div className="card space-y-2 p-5 text-sm text-slate-600">
        <div className="flex items-center gap-2 font-semibold text-slate-800"><Info className="h-4 w-4" /> What these files do and do not contain</div>
        <p>GSTR-1 includes issued invoices, processed credit notes and an HSN summary. GSTR-3B is a worksheet: input tax credit, reverse charge, interest and prior-period adjustments are not stored by this ERP and must be reviewed and edited before filing.</p>
        <p>For a single invoice, open the invoice and use <strong>Download e-invoice JSON</strong> (GST INV-01). For Tally, use the XML exports on the <Link className="text-brand-600 underline" to="/reports">Reports &amp; Exports</Link> page.</p>
        <p className="flex items-center gap-1.5 text-emerald-700"><CheckCircle2 className="h-4 w-4" aria-hidden="true" /> Every export is audited with the user, period and document count.</p>
      </div>
    </div>
  );
}
