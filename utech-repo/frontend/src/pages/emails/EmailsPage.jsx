import { useEffect, useState } from 'react';
import { Mail, RefreshCw, Inbox } from 'lucide-react';
import PageHeader from '../../components/ui/PageHeader';
import Badge from '../../components/ui/Badge';
import api from '../../lib/api';
import { datetime } from '../../lib/format';

// Admin view of the ERP's email delivery record. With no SMTP configured the
// backend runs in outbox mode: every message the ERP would have emailed is
// recorded here. With SMTP, failed sends land here as smtp-failed entries.
export default function EmailsPage() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const r = await api.get('/emails');
      setData(r.data);
    } catch {
      setData({ status: { mode: '?' }, emails: [] });
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { load(); }, []);

  return (
    <div className="animate-fade-in space-y-5">
      <PageHeader
        title="Email Outbox"
        subtitle={data?.status.mode === 'smtp'
          ? `SMTP delivery via ${data.status.host} — failed sends are recorded here`
          : 'No SMTP configured — this is exactly what would be emailed'}
        icon={Mail}
        action={(
          <button type="button" className="btn-secondary" onClick={load} disabled={loading} aria-label="Refresh outbox">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        )}
      />

      {!data && <p className="text-sm text-slate-500">Loading…</p>}

      {data && (
        <div className="space-y-3">
          {data.emails.length === 0 && (
            <div className="card flex flex-col items-center gap-2 p-10 text-center">
              <Inbox className="h-8 w-8 text-slate-300" aria-hidden="true" />
              <p className="text-sm font-semibold text-slate-700">Nothing emailed yet</p>
              <p className="max-w-md text-xs text-slate-500">Assignments, vendor work orders, purchase orders, GRNs and invoices all notify by email. Trigger one of those actions and it will appear here.</p>
            </div>
          )}
          {data.emails.map((mail, i) => (
            <div key={`${mail.at}-${i}`} className="card p-4">
              <div className="flex flex-wrap items-center gap-2">
                <Badge status={mail.mode === 'outbox' ? 'DRAFT' : 'ISSUED'}>{mail.mode === 'outbox' ? 'would send' : (mail.mode === 'smtp-failed' ? 'send failed' : mail.mode)}</Badge>
                <span className="text-sm font-semibold text-slate-800">{mail.subject}</span>
                <span className="ml-auto text-xs text-slate-500">{mail.at ? datetime(mail.at) : ''}</span>
              </div>
              <p className="mt-1 text-xs text-slate-500">To: <span className="font-mono">{mail.to}</span>{mail.error ? ` — ${mail.error}` : ''}</p>
              {mail.text && <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">{mail.text}</p>}
              {mail.meta?.type && <p className="mt-1 text-[11px] uppercase tracking-wider text-slate-400">{mail.meta.type}{mail.meta.refId ? ` #${mail.meta.refId}` : ''}</p>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
