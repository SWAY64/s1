import { useRef, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type Group, type ImportResult } from '../api';
import { go } from '../router';

// Import: bring a spreadsheet tab into S1. The file is read in the browser and
// sent only to S1's own server. Nothing is saved until "Import" is pressed:
// everything before that is a preview.
const KINDS = [
  { key: 'referrers', label: 'Referrers', to: 'contacts' },
  { key: 'services', label: 'Services', to: 'contacts' },
  { key: 'network', label: 'Network', to: 'contacts' },
  { key: 'leads', label: 'Leads', to: 'pipeline', open: 'pipeline/Lead' },
  { key: 'deals', label: 'Deals', to: 'pipeline', open: 'pipeline/Deal' },
  { key: 'lodgements', label: 'Lodgements', to: 'pipeline', open: 'pipeline/Lodged' },
  { key: 'settlements', label: 'Settlements', to: 'pipeline', open: 'pipeline/Settled' },
] as const;
type Kind = (typeof KINDS)[number];

const ERRORS: Record<string, string> = {
  too_many_rows: 'That file has more than 5,000 rows. Split it into smaller files and import them one at a time.',
  empty_file: 'That file is empty.',
  contacts_unavailable: 'Contacts couldn’t be reached, so nothing was imported. Please try again.',
  name_column_missing: 'Choose which column holds the name first.',
};
const friendly = (e: unknown) =>
  e instanceof ApiError ? ERRORS[e.message] ?? (e.status === 413 ? 'That file is too big (4 MB at most).' : 'Something went wrong, and nothing was imported. Please try again.') : 'Couldn’t reach S1. Check your connection and try again.';

export function ImportPage() {
  const qc = useQueryClient();
  const picker = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<Kind>(KINDS[0]);
  const [file, setFile] = useState<{ name: string; csv: string; rev: number } | null>(null);
  const [fileError, setFileError] = useState('');
  const [mapping, setMapping] = useState<(string | null)[] | null>(null);
  const [statusMap, setStatusMap] = useState<Record<string, string>>({});
  const [defaultStatus, setDefaultStatus] = useState<string | undefined>();
  const [dayFirst, setDayFirst] = useState(true);
  const [done, setDone] = useState<ImportResult | null>(null);

  const url = `/api/${kind.to}/import`;
  const body = (dryRun: boolean) => ({ kind: kind.key, csv: file!.csv, ...(mapping ? { mapping } : {}), statusMap, ...(defaultStatus ? { defaultStatus } : {}), dayFirst, dryRun });
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api<Group[]>('/api/pipeline/groups'), enabled: kind.to === 'pipeline' });
  const preview = useQuery({
    queryKey: ['import-preview', kind.key, file?.rev, mapping, statusMap, defaultStatus, dayFirst],
    queryFn: () => api<ImportResult>(url, { method: 'POST', json: body(true) }),
    enabled: !!file && !done, placeholderData: keepPreviousData, staleTime: 0, gcTime: 0, retry: false,
  });
  const run = useMutation({
    mutationFn: () => api<ImportResult>(url, { method: 'POST', json: body(false) }),
    onSuccess: (r) => { setDone(r); for (const k of ['contacts', 'pipeline', 'groups']) qc.invalidateQueries({ queryKey: [k] }); },
  });

  const reset = () => { setMapping(null); setStatusMap({}); setDefaultStatus(undefined); setDone(null); run.reset(); };
  const choose = async (f: File | undefined) => {
    if (!f) return;
    setFileError('');
    if (/\.(xlsx?|numbers|ods)$/i.test(f.name)) return setFileError('That’s a spreadsheet file, not a CSV. In Google Sheets, open the tab, then File → Download → Comma-separated values (.csv).');
    if (f.size > 4_000_000) return setFileError('That file is too big (4 MB at most).');
    const csv = await f.text();
    if (!csv.trim()) return setFileError('That file is empty.');
    reset();
    setFile({ name: f.name, csv, rev: Date.now() });
  };

  const p = preview.data;
  const map = mapping ?? p?.mapping ?? [];
  const setCol = (col: number, key: string | null) => setMapping(map.map((m, i) => (i === col ? key : key && m === key ? null : m)));
  const statusOptions = groups.data?.map((g) => (
    <optgroup key={g.key} label={g.label}>{g.statuses.map((s) => <option key={s.name} value={`${g.key}|${s.name}`}>{s.name}</option>)}</optgroup>
  ));
  const changes = p ? p.totals.filter((t) => t.tone === 'good').reduce((a, t) => a + t.n, 0) + (p.totals.find((t) => /^Already/.test(t.label))?.n ?? 0) : 0;

  return (
    <div className="imp">
      <section className="panel">
        <div className="imp-row">
          <span className="label">Importing</span>
          <div className="imp-kinds" role="group" aria-label="What are you importing?">
            {KINDS.map((k, i) => (
              <button key={k.key} type="button" className="seg" aria-pressed={k.key === kind.key} disabled={run.isPending}
                onClick={() => { if (k.key !== kind.key) { setKind(k); reset(); } }}>
                <span className="step num">{i + 1}</span>{k.label}
              </button>
            ))}
          </div>
        </div>
        <div className="imp-row" style={{ borderTop: '1px solid var(--line)' }}>
          <input ref={picker} type="file" accept=".csv,.tsv,.txt,text/csv" hidden onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ''; }} />
          <button type="button" className="btn" onClick={() => picker.current?.click()} disabled={run.isPending}>{file ? 'Choose another file' : 'Choose the CSV file'}</button>
          {file ? <b className="imp-file">{file.name}</b> : null}
          <span className="imp-hint">In Google Sheets: open the tab, then File → Download → Comma-separated values (.csv). One tab at a time, in the order above, so each tab can link to the ones before it.</span>
        </div>
        {fileError && <p className="imp-problem" role="alert">{fileError}</p>}
      </section>

      {done ? (
        <section className="panel" aria-live="polite">
          <div className="panel-h"><span className="label">Done</span><b>{kind.label} imported from {file?.name}</b></div>
          <Totals r={done} />
          <Warnings r={done} />
          <div className="imp-row">
            <button type="button" className="btn primary" onClick={() => go('open' in kind ? kind.open : kind.to)}>Go to {kind.to === 'contacts' ? 'Contacts' : 'Pipeline'}</button>
            <button type="button" className="btn" onClick={() => { setFile(null); reset(); }}>Import another tab</button>
          </div>
        </section>
      ) : file && preview.isError && !p ? (
        <p className="imp-problem" role="alert">{friendly(preview.error)}</p>
      ) : file && p ? (
        <>
          <div className="imp-cols">
            <section className="panel">
              <div className="panel-h"><span className="label">Columns</span><span className="imp-hint">Headings found on row {p.headerLine}. Change any that are wrong.</span></div>
              <div className="imp-scroll">
                <table className="fit">
                  <thead><tr><th style={{ width: '27%' }}>In your sheet</th><th style={{ width: '31%' }}>Example</th><th>Goes to</th></tr></thead>
                  <tbody>
                    {p.headings.map((h, i) => (
                      <tr key={i}>
                        <td className="name">{h || <span className="muted">(no heading)</span>}</td>
                        <td className="imp-eg">{p.samples[i] || <span className="muted">–</span>}</td>
                        <td>
                          <select className={'pick' + (map[i] ? '' : ' skip')} aria-label={`Where “${h || 'column ' + (i + 1)}” goes`} value={map[i] ?? ''} onChange={(e) => setCol(i, e.target.value || null)}>
                            <option value="">Leave out</option>
                            {p.fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <div className="imp-side">
            {kind.to === 'pipeline' && (
              <section className="panel">
                <div className="panel-h"><span className="label">Statuses</span><span className="imp-hint">How your sheet’s wording lines up with S1.</span></div>
                <div className="imp-scroll">
                  <table className="fit">
                    <thead><tr><th>In your sheet</th><th className="r" style={{ width: 64 }}>Rows</th><th style={{ width: '46%' }}>Becomes</th></tr></thead>
                    <tbody>
                      {(p.statusValues ?? []).filter((s) => s.value).map((s) => (
                        <tr key={s.value}>
                          <td className="name">{s.value}</td>
                          <td className="r num">{s.n}</td>
                          <td>
                            <select className="pick" aria-label={`What “${s.value}” becomes`} value={statusMap[s.value] ?? s.to} onChange={(e) => setStatusMap({ ...statusMap, [s.value]: e.target.value })}>{statusOptions}</select>
                          </td>
                        </tr>
                      ))}
                      <tr>
                        <td className="muted">No status in the sheet</td>
                        <td className="r num">{p.statusValues?.find((s) => !s.value)?.n ?? (p.statusValues ? 0 : 'All')}</td>
                        <td>
                          <select className="pick" aria-label="Status for rows with no status" value={defaultStatus ?? p.defaultStatus ?? ''} onChange={(e) => setDefaultStatus(e.target.value)}>{statusOptions}</select>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <label className="imp-check">
                  <input type="checkbox" checked={dayFirst} onChange={(e) => setDayFirst(e.target.checked)} />
                  Dates are day first (3/11 is 3 November)
                </label>
              </section>
            )}

          <section className="panel" aria-live="polite" aria-busy={preview.isFetching}>
            <div className="panel-h"><span className="label">Preview</span><span className="imp-hint">{preview.isFetching ? 'Checking…' : 'Nothing is saved until you press Import.'}</span></div>
            {p.problem ? <p className="imp-problem" role="alert">{p.problem}</p> : (
              <>
                <Totals r={p} />
                <Warnings r={p} />
                {p.rows.length > 0 && (
                  <div className="imp-scroll">
                    <table>
                      <thead><tr><th className="r">Row</th><th>Name</th><th>What happens</th><th>{kind.to === 'contacts' ? 'Business' : 'Where'}</th></tr></thead>
                      <tbody>{p.rows.map((r) => (
                        <tr key={r.line}><td className="r num muted">{r.line}</td><td className="name">{r.name}</td><td>{r.action}</td><td className="muted wrap">{r.detail}</td></tr>
                      ))}</tbody>
                    </table>
                  </div>
                )}
              </>
            )}
            <div className="imp-row" style={{ borderTop: '1px solid var(--line)' }}>
              <button type="button" className="btn primary" disabled={!!p.problem || preview.isFetching || run.isPending || changes === 0} onClick={() => run.mutate()}>
                {run.isPending ? 'Importing…' : `Import ${kind.label}`}
              </button>
              {changes === 0 && !p.problem && <span className="imp-hint">There’s nothing in this file to import.</span>}
              {run.isError && <span className="imp-problem" role="alert">{friendly(run.error)}</span>}
            </div>
          </section>
            </div>
          </div>
        </>
      ) : file ? <p className="imp-hint" style={{ padding: '0 4px' }}>Reading the file…</p> : null}
    </div>
  );
}

function Totals({ r }: { r: ImportResult }) {
  return (
    <div className="tiles">
      {r.totals.map((t) => (
        <div key={t.label} className={'tile ' + (t.n === 0 ? 'zero' : t.tone)}><b className="num">{t.n.toLocaleString('en-AU')}</b><span>{t.label}</span></div>
      ))}
    </div>
  );
}

function Warnings({ r }: { r: ImportResult }) {
  if (!r.warningsTotal) return null;
  return (
    <details className="imp-warn" open={r.warningsTotal <= 6}>
      <summary>{r.warningsTotal} thing{r.warningsTotal === 1 ? '' : 's'} to know about</summary>
      <ul>
        {r.warnings.map((w, i) => <li key={i}>{w.line ? <span className="num muted">Row {w.line}: </span> : null}{w.text}</li>)}
        {r.warningsTotal > r.warnings.length && <li className="muted">…and {r.warningsTotal - r.warnings.length} more.</li>}
      </ul>
    </details>
  );
}
