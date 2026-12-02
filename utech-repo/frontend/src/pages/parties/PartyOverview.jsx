import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, FileSpreadsheet, Pencil } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../../lib/api';
import { downloadFile } from '../../lib/download';
import { date, inr } from '../../lib/format';
import { hasPermission, writablePartyTypes } from '../../lib/permissions';
import { useAuth } from '../../store/auth';
import PageHeader from '../../components/ui/PageHeader';
import Pagination from '../../components/ui/Pagination';
import Badge from '../../components/ui/Badge';

// Reuses the scoped list endpoints. In particular, project visibility is still
// enforced by /jobcards; no company-wide aggregates are inferred from one page.
function Records({ title, endpoint, partyId, kind }) {
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({ loading: true, data: null, error: false });

  useEffect(() => {
    let active = true;
    setState({ loading: true, data: null, error: false });
    api.get(endpoint, { params: { partyId, page, pageSize: 10 } })
      .then(({ data }) => { if (active) setState({ loading: false, data, error: false }); })
      .catch(() => { if (active) setState({ loading: false, data: null, error: true }); });
    return () => { active = false; };
  }, [endpoint, partyId, page, attempt]);

  const rows = state.data?.items || [];
  return (
    <section className="card p-4 sm:p-5" aria-label={title}>
      <h2 className="text-lg font-bold text-slate-900">{title}</h2>
      {kind === 'project' && <p className="mt-1 text-xs text-slate-500">Only projects you have access to are shown.</p>}
      {state.loading ? <p role="status" className="mt-4 text-sm text-slate-500">Loading {title.toLowerCase()}…</p> :
        state.error ? <p role="alert" className="mt-4 text-sm">Could not load {title.toLowerCase()}. <button type="button" className="text-brand-700 underline" onClick={() => setAttempt((n) => n + 1)}>Try again</button></p> :
          rows.length === 0 ? <p className="mt-4 text-sm text-slate-500">No {title.toLowerCase()} found.</p> : (
            <ul className="mt-3 divide-y divide-slate-100">
              {rows.map((row) => (
                <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                  <div className="min-w-0">
                    <Link className="font-semibold text-brand-700 underline" to={`/${kind === 'invoice' ? 'invoices' : 'jobcards'}/${row.id}`}>{row.number}</Link>
                    <span className="ml-2 text-slate-500">{date(row.date)}</span>
                    {kind === 'project' && row.itemDescription && <p className="mt-1 text-slate-600">{row.itemDescription}</p>}
                    {kind === 'invoice' && <p className="mt-1 text-slate-600">Total {inr(row.total)} · Paid {inr(row.amountPaid)} · Balance {inr(Number(row.total || 0) - Number(row.amountPaid || 0))}</p>}
                  </div>
                  <Badge status={row.overdue ? 'OVERDUE' : row.status}>{row.overdue ? 'OVERDUE' : row.status}</Badge>
                </li>
              ))}
            </ul>
          )}
      {!state.error && !state.loading && <Pagination pagination={state.data?.pagination} onPage={setPage} itemLabel={title.toLowerCase()} />}
    </section>
  );
}

export default function PartyOverview() {
  const { id } = useParams();
  const user = useAuth((s) => s.user);
  const [party, setParty] = useState(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [downloading, setDownloading] = useState('');

  useEffect(() => {
    let active = true;
    setParty(null);
    setError(false);
    api.get(`/parties/${id}`).then(({ data }) => { if (active) setParty(data); })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [id, attempt]);

  async function exportFile(kind) {
    setDownloading(kind);
    try {
      const endpoint = kind === 'ledger' ? `/reports/party-ledger/${id}.xlsx` : `/reports/invoices.xlsx?partyId=${encodeURIComponent(id)}`;
      const result = await downloadFile(endpoint, `${kind}-${id}.xlsx`);
      if (result?.truncated) toast.error('Download is incomplete: export row limit reached.', { duration: 8000 });
      else toast.success('Download ready');
    } catch (err) {
      if (![401, 403].includes(err.response?.status)) toast.error('Could not download the report');
    } finally { setDownloading(''); }
  }

  if (error) return <div role="alert">Could not load this party. <button type="button" className="text-brand-700 underline" onClick={() => setAttempt((n) => n + 1)}>Try again</button> <Link className="text-brand-700 underline" to="/parties">Back to parties</Link></div>;
  if (!party) return <p role="status">Loading party…</p>;
  const customer = party.type === 'CUSTOMER' || party.type === 'BOTH';
  const canEdit = writablePartyTypes(user, 'update').includes(party.type);
  return (
    <div className="space-y-5">
      <PageHeader title={party.name} subtitle={`${party.code || ''} · ${party.type}${party.isActive === false ? ' · Inactive' : ''}`} action={
        <>
          <Link to="/parties" className="btn-secondary"><ArrowLeft className="h-4 w-4" /> Parties</Link>
          {canEdit && <Link to={`/parties/${id}`} className="btn-secondary"><Pencil className="h-4 w-4" /> Edit details</Link>}
          {hasPermission(user, 'report.read') && <button type="button" className="btn-secondary" onClick={() => exportFile('ledger')} disabled={!!downloading}><FileSpreadsheet className="h-4 w-4" /> {downloading === 'ledger' ? 'Preparing…' : 'Ledger (.xlsx)'}</button>}
          {customer && hasPermission(user, 'report.read') && hasPermission(user, 'invoice.read') && <button type="button" className="btn-secondary" onClick={() => exportFile('invoices')} disabled={!!downloading}><FileSpreadsheet className="h-4 w-4" /> {downloading === 'invoices' ? 'Preparing…' : 'Invoices (.xlsx)'}</button>}
        </>
      } />
      <section className="card p-4 sm:p-5" aria-label="Contact details">
        <h2 className="text-lg font-bold text-slate-900">Contact details</h2>
        <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          {[['Contact', party.contactPerson], ['Phone', party.phone], ['Email', party.email], ['GSTIN', party.gstin]].map(([label, value]) => <div key={label}><dt className="text-slate-500">{label}</dt><dd className="break-words font-medium text-slate-800">{value || '—'}</dd></div>)}
        </dl>
      </section>
      {customer && hasPermission(user, 'invoice.read') && <Records key={`invoice-${id}`} title="Invoices" endpoint="/invoices" partyId={id} kind="invoice" />}
      {customer && hasPermission(user, 'jobcard.read') && <Records key={`project-${id}`} title="Projects" endpoint="/jobcards" partyId={id} kind="project" />}
      {customer && !hasPermission(user, 'invoice.read') && !hasPermission(user, 'jobcard.read') && <p className="text-sm text-slate-500">Invoice and project details are available to users with the relevant permissions.</p>}
    </div>
  );
}
