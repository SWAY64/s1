import { useEffect, useRef, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type Group, type ImportResult, type Inspection, type ImportKind, type ImportPart } from '../api';
import { go } from '../router';
import { NotesImport } from './NotesImport';
import { Backup } from './Backup';
import { useRoute } from '../router';
import { usePlace } from '../place';

// Import: drop a spreadsheet file, check what S1 found, then import it.
// The file is read in the browser and sent only to S1's own server. One file
// can hold several kinds of rows; each part is shown in the checker with what
// it will go in as. Nothing is saved until "Import" is pressed.
type Settings = { kind: string; mapping: (string | null)[] | null; statusMap: Record<string, string>; defaultStatus?: string };
type State = 'loading' | 'ok' | 'problem' | 'skip' | 'undecided';
type Outcome = { part: ImportPart; kind: ImportKind; result?: ImportResult; error?: string };
const SKIP = 'skip';
const OPEN: Record<string, string> = { leads: 'pipeline/Lead', deals: 'pipeline/Deal', lodgements: 'pipeline/Lodged', settlements: 'pipeline/Settled' };

const ERRORS: Record<string, string> = {
  too_many_rows: 'That file has more than 5,000 rows in one part. Split it into smaller files.',
  empty_file: 'That file is empty.',
  contacts_unavailable: 'Contacts couldn’t be reached. Please try again.',
  name_column_missing: 'Choose which column holds the name first.',
};
const friendly = (e: unknown) =>
  e instanceof ApiError ? ERRORS[e.message] ?? (e.status === 413 ? 'That file is too big (4 MB at most).' : 'Something went wrong. Please try again.') : 'Couldn’t reach S1. Check your connection and try again.';
const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString('en-AU')} ${n === 1 ? one : many}`;

// Import has two parts: a spreadsheet of people and loans, and a batch of call-note documents.
export function ImportPage() {
  const route = useRoute();            // #/import/backup opens the Backup tab (where Google returns you after its check)
  const [kept, setWhat] = usePlace<'sheet' | 'notes' | 'backup'>('s1.import.tab', 'sheet');
  const what = route.id === 'backup' ? 'backup' : kept;
  return (
    <div className="imp-hub">
      <div className="filters" role="group" aria-label="What to import">
        <button type="button" className="seg" aria-pressed={what === 'sheet'} onClick={() => { setWhat('sheet'); if (route.id) go('import'); }}>Spreadsheet</button>
        <button type="button" className="seg" aria-pressed={what === 'notes'} onClick={() => { setWhat('notes'); if (route.id) go('import'); }}>Call notes</button>
        <button type="button" className="seg" aria-pressed={what === 'backup'} onClick={() => setWhat('backup')}>Backup</button>
      </div>
      {what === 'sheet' ? <SheetImport /> : what === 'notes' ? <NotesImport /> : <Backup />}
    </div>
  );
}

function SheetImport() {
  const qc = useQueryClient();
  const picker = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [reading, setReading] = useState(false);
  const [fileError, setFileError] = useState('');
  const [file, setFile] = useState<{ name: string; rev: number; found: Inspection } | null>(null);
  const [sets, setSets] = useState<Record<string, Settings>>({});
  const [states, setStates] = useState<Record<string, State>>({});
  const [dayFirst, setDayFirst] = useState(true);
  const [running, setRunning] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome[] | null>(null);
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api<Group[]>('/api/pipeline/groups') });

  // A file dropped beside the box shouldn't make the browser open it.
  useEffect(() => {
    const stop = (e: DragEvent) => e.preventDefault();
    addEventListener('dragover', stop); addEventListener('drop', stop);
    return () => { removeEventListener('dragover', stop); removeEventListener('drop', stop); };
  }, []);

  const startOver = () => { setFile(null); setSets({}); setStates({}); setOutcome(null); setRunning(null); setFileError(''); };
  const take = async (f: File | undefined) => {
    if (!f || reading) return;
    setFileError('');
    if (/\.(xlsx?|numbers|ods)$/i.test(f.name)) return setFileError('That’s a spreadsheet file, not a CSV. In Google Sheets: File → Download → Comma-separated values (.csv).');
    if (f.size > 4_000_000) return setFileError('That file is too big (4 MB at most).');
    setReading(true);
    try {
      const csv = await f.text();
      if (!csv.trim()) return setFileError('That file is empty.');
      const found = await api<Inspection>('/api/import/inspect', { method: 'POST', json: { csv } });
      setSets(Object.fromEntries(found.parts.map((p) => [p.id, { kind: p.kind ?? '', mapping: null, statusMap: {} }])));
      setStates({}); setOutcome(null);
      setFile({ name: f.name, rev: Date.now(), found });
    } catch (e) { setFileError(friendly(e)); } finally { setReading(false); }
  };

  if (!file) {
    return (
      <div className="imp">
        <div className={'drop' + (over ? ' over' : '')}
          onDragEnter={(e) => { e.preventDefault(); setOver(true); }} onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); }}
          onDrop={(e) => { e.preventDefault(); setOver(false); void take(e.dataTransfer.files?.[0]); }}>
          <input ref={picker} type="file" accept=".csv,.tsv,.txt,text/csv" hidden onChange={(e) => { void take(e.target.files?.[0]); e.target.value = ''; }} />
          <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 16V4m0 0-4 4m4-4 4 4" /><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></svg>
          <b>{reading ? 'Reading the file…' : 'Drop your CSV file here'}</b>
          <button type="button" className="btn" disabled={reading} onClick={() => picker.current?.click()}>or choose a file</button>
          <p className="imp-hint">One tab or several in one file: S1 works out what each part is and shows you before anything is saved.</p>
        </div>
        {fileError && <p className="imp-problem" role="alert">{fileError}</p>}
      </div>
    );
  }

  const { found } = file;
  const kind = (key: string) => found.kinds.find((k) => k.key === key);
  const included = found.parts.filter((p) => sets[p.id].kind && sets[p.id].kind !== SKIP);
  const undecided = found.parts.some((p) => !sets[p.id].kind);
  const waiting = included.some((p) => states[p.id] !== 'ok');
  const peopleFirst = included.some((p) => sets[p.id].kind === 'referrers');
  const hasPipeline = included.some((p) => kind(sets[p.id].kind)?.to === 'pipeline');
  const rowsIn = included.reduce((a, p) => a + p.rows, 0);
  const body = (p: ImportPart, dryRun: boolean) => {
    const s = sets[p.id];
    return { kind: s.kind, csv: p.csv, ...(s.mapping ? { mapping: s.mapping } : {}), statusMap: s.statusMap, ...(s.defaultStatus ? { defaultStatus: s.defaultStatus } : {}), dayFirst, dryRun };
  };

  // People first, then the pipeline from the start, so each part can link to the ones before it.
  const run = async () => {
    const queue = [...included].sort((a, b) => kind(sets[a.id].kind)!.order - kind(sets[b.id].kind)!.order);
    const done: Outcome[] = [];
    for (const p of queue) {
      const k = kind(sets[p.id].kind)!;
      setRunning(`Importing ${k.label}… (${done.length + 1} of ${queue.length})`);
      try {
        done.push({ part: p, kind: k, result: await api<ImportResult>(`/api/${k.to}/import`, { method: 'POST', json: body(p, false) }) });
      } catch (e) { done.push({ part: p, kind: k, error: friendly(e) }); break; }
    }
    for (const p of queue.slice(done.length)) done.push({ part: p, kind: kind(sets[p.id].kind)!, error: 'Not imported, because an earlier part stopped.' });
    for (const k of ['contacts', 'pipeline', 'groups']) qc.invalidateQueries({ queryKey: [k] });
    setRunning(null); setOutcome(done);
  };

  if (outcome) {
    const failed = outcome.some((o) => o.error);
    const last = [...outcome].reverse().find((o) => o.result);
    return (
      <div className="imp">
        <section className="panel" aria-live="polite">
          <div className="panel-h"><span className="label">{failed ? 'Stopped part-way' : 'Done'}</span><b>{file.name}</b></div>
          {failed && <p className="imp-problem" role="alert">Some parts weren’t imported. Drop the same file again to finish: nothing is doubled up.</p>}
          {outcome.map((o) => (
            <div key={o.part.id} className="part-done">
              <b>{o.kind.label}</b>
              {o.error ? <span className="imp-bad">{o.error}</span> : (
                <span>{o.result!.totals.filter((t) => t.n > 0).map((t) => `${t.label}: ${t.n.toLocaleString('en-AU')}`).join(' · ') || 'Nothing to add'}</span>
              )}
              {o.result && <Notes r={o.result} hideRefs={false} />}
            </div>
          ))}
          <div className="imp-row" style={{ borderTop: '1px solid var(--line)' }}>
            {last && <button type="button" className="btn primary" onClick={() => go(OPEN[last.kind.key] ?? last.kind.to)}>Go to {last.kind.to === 'contacts' ? 'Contacts' : 'Pipeline'}</button>}
            <button type="button" className="btn" onClick={startOver}>Import another file</button>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="imp">
      <section className="panel">
        <div className="imp-row">
          <span className="label">Check</span>
          <b className="imp-file">{file.name}</b>
          <span className="imp-hint">
            {found.layout === 'blocks' ? `${found.parts.length} tables found in this file.` : found.layout === 'column' ? `The “${found.typeColumn}” column says what each row is.` : 'One table found.'}
            {' '}Check what each part is going in as. Nothing is saved until you press Import.
          </span>
          {hasPipeline && (
            <label className="imp-check"><input type="checkbox" checked={dayFirst} disabled={!!running} onChange={(e) => setDayFirst(e.target.checked)} />Dates are day first (3/11 is 3 November)</label>
          )}
          <button type="button" className="btn" disabled={!!running} onClick={startOver}>Use a different file</button>
        </div>
      </section>

      {found.parts.map((p) => (
        <PartCard key={p.id} part={p} rev={file.rev} kinds={found.kinds} groups={groups.data} set={sets[p.id]} dayFirst={dayFirst} locked={!!running}
          alone={found.parts.length === 1} ranged={found.layout === 'blocks'} hideRefs={peopleFirst && sets[p.id].kind !== 'referrers'} body={body(p, true)}
          onSet={(patch) => setSets((all) => ({ ...all, [p.id]: { ...all[p.id], ...patch } }))}
          onState={(st) => setStates((all) => (all[p.id] === st ? all : { ...all, [p.id]: st }))} />
      ))}

      <div className="imp-foot">
        <button type="button" className="btn primary" disabled={!!running || undecided || waiting || included.length === 0} onClick={() => void run()}>
          {running ?? (included.length > 1 ? 'Import everything' : 'Import')}
        </button>
        <span className="imp-hint">
          {undecided ? 'Choose what the highlighted part is, or leave it out.'
            : included.length === 0 ? 'Every part is set to be left out.'
            : included.some((p) => states[p.id] === 'problem') ? 'One part needs a column chosen: open it to fix.'
            : `${plural(rowsIn, 'row')} in ${plural(included.length, 'part')}, imported in this order: ${[...new Set([...included].sort((a, b) => kind(sets[a.id].kind)!.order - kind(sets[b.id].kind)!.order).map((p) => kind(sets[p.id].kind)!.label))].join(', ')}.`}
        </span>
      </div>
    </div>
  );
}

function PartCard({ part, rev, kinds, groups, set, dayFirst, locked, alone, ranged, hideRefs, body, onSet, onState }: {
  part: ImportPart; rev: number; kinds: ImportKind[]; groups?: Group[]; set: Settings; dayFirst: boolean; locked: boolean; alone: boolean; ranged: boolean; hideRefs: boolean;
  body: unknown; onSet: (patch: Partial<Settings>) => void; onState: (s: State) => void;
}) {
  const k = kinds.find((x) => x.key === set.kind);
  const preview = useQuery({
    queryKey: ['import-preview', rev, part.id, set.kind, set.mapping, set.statusMap, set.defaultStatus, dayFirst],
    queryFn: () => api<ImportResult>(`/api/${k!.to}/import`, { method: 'POST', json: body }),
    enabled: !!k, placeholderData: keepPreviousData, staleTime: 0, gcTime: 0, retry: false,
  });
  const p = k ? preview.data : undefined;
  const state: State = !set.kind ? 'undecided' : set.kind === SKIP ? 'skip' : preview.isError ? 'problem' : !p || preview.isFetching ? 'loading' : p.problem ? 'problem' : 'ok';
  useEffect(() => { onState(state); }, [state]); // eslint-disable-line react-hooks/exhaustive-deps
  const [open, setOpen] = useState(alone);
  const show = open || state === 'problem';

  const map = set.mapping ?? p?.mapping ?? [];
  const setCol = (col: number, key: string | null) => onSet({ mapping: map.map((m, i) => (i === col ? key : key && m === key ? null : m)) });
  const statusOptions = groups?.map((g) => (
    <optgroup key={g.key} label={g.label}>{g.statuses.map((s) => <option key={s.name} value={`${g.key}|${s.name}`}>{s.name}</option>)}</optgroup>
  ));
  const leftOut = p?.totals.find((t) => /left out/i.test(t.label))?.n ?? 0;
  const notes = p ? p.warnings.filter((w) => !(hideRefs && w.tag === 'refs')).length + Math.max(0, p.warningsTotal - p.warnings.length) : 0;
  const totals = p?.totals.filter((t) => !(hideRefs && t.tag === 'refs')) ?? [];
  const unsure = p?.statusValues?.filter((s) => !s.matched).length ?? 0;   // statuses S1 didn't recognise

  return (
    <section className={'panel part' + (state === 'undecided' ? ' ask' : '') + (state === 'skip' ? ' skipped' : '')} aria-busy={state === 'loading'}>
      <div className="part-h">
        <div className="part-what">
          <b>{part.title ?? (alone ? 'This file' : `Rows ${part.firstLine}–${part.lastLine}`)}</b>
          <span className="num">{plural(part.rows, 'row')}{part.title && ranged ? (part.firstLine === part.lastLine ? ` · row ${part.firstLine}` : ` · rows ${part.firstLine}–${part.lastLine}`) : ''}</span>
        </div>
        <label className="part-as">
          <span>Going in as</span>
          <select className={'pick' + (set.kind ? '' : ' need')} value={set.kind} disabled={locked}
            onChange={(e) => onSet({ kind: e.target.value, mapping: null, statusMap: {}, defaultStatus: undefined })}>
            {!set.kind && <option value="">Choose…</option>}
            {kinds.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
            <option value={SKIP}>Leave out</option>
          </select>
        </label>
        <span className="part-sum">
          {state === 'skip' ? 'Not imported'
            : state === 'undecided' ? 'S1 couldn’t tell what this is'
            : preview.isError ? <span className="imp-bad">{friendly(preview.error)}</span>
            : !p ? 'Checking…'
            : p.problem ? <span className="imp-bad">{p.problem}</span>
            : <>{plural(part.rows - leftOut, 'row')} to import{leftOut ? ` · ${leftOut} left out` : ''}{unsure ? <b className="imp-bad"> · {plural(unsure, 'status', 'statuses')} to check</b> : null}{notes ? ` · ${plural(notes, 'thing')} to know` : ''}</>}
        </span>
        {k && p && <button type="button" className="linkbtn dark" aria-expanded={show} onClick={() => setOpen(!show)}>{show ? 'Hide details' : 'Check columns'}</button>}
      </div>

      {show && k && p && (
        <div className="part-b">
          <div className="imp-cols">
            <div className="imp-box">
              <div className="panel-h"><span className="label">Columns</span><span className="imp-hint">Headings on row {p.headerLine}. Change any that are wrong.</span></div>
              <div className="imp-scroll">
                <table className="fit">
                  <thead><tr><th style={{ width: '27%' }}>In your sheet</th><th style={{ width: '31%' }}>Example</th><th>Goes to</th></tr></thead>
                  <tbody>
                    {p.headings.map((h, i) => (!h && !p.samples[i] ? null : (
                      <tr key={i}>
                        <td className="name">{h || <span className="muted">(no heading)</span>}</td>
                        <td className="imp-eg">{p.samples[i] || <span className="muted">–</span>}</td>
                        <td>
                          <select className={'pick' + (map[i] ? '' : ' skip')} aria-label={`Where “${h || 'column ' + (i + 1)}” goes`} value={map[i] ?? ''} disabled={locked} onChange={(e) => setCol(i, e.target.value || null)}>
                            <option value="">Leave out</option>
                            {p.fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                          </select>
                        </td>
                      </tr>
                    )))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="imp-side">
              {k.to === 'pipeline' && (
                <div className="imp-box">
                  <div className="panel-h"><span className="label">Statuses</span><span className="imp-hint">How your sheet’s wording lines up with S1.</span></div>
                  <div className="imp-scroll">
                    <table className="fit">
                      <thead><tr><th>In your sheet</th><th className="r" style={{ width: 64 }}>Rows</th><th style={{ width: '46%' }}>Becomes</th></tr></thead>
                      <tbody>
                        {(p.statusValues ?? []).filter((s) => s.value).map((s) => (
                          <tr key={s.value}>
                            <td className="name">{s.value}{!s.matched && <span className="imp-bad"> · not recognised</span>}</td>
                            <td className="r num">{s.n}</td>
                            <td><select className="pick" aria-label={`What “${s.value}” becomes`} value={set.statusMap[s.value] ?? s.to} disabled={locked} onChange={(e) => onSet({ statusMap: { ...set.statusMap, [s.value]: e.target.value } })}>{statusOptions}</select></td>
                          </tr>
                        ))}
                        <tr>
                          <td className="muted">No status in the sheet</td>
                          <td className="r num">{p.statusValues?.find((s) => !s.value)?.n ?? (p.statusValues ? 0 : 'All')}</td>
                          <td><select className="pick" aria-label="Status for rows with no status" value={set.defaultStatus ?? p.defaultStatus ?? ''} disabled={locked} onChange={(e) => onSet({ defaultStatus: e.target.value })}>{statusOptions}</select></td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {!p.problem && (
                <div className="imp-box">
                  <div className="panel-h"><span className="label">Preview</span><span className="imp-hint">{preview.isFetching ? 'Checking…' : alone ? 'What will happen when you press Import.' : 'For this part on its own. Clients in earlier parts are joined up as they go in.'}</span></div>
                  <div className="tiles">
                    {totals.map((t) => <div key={t.label} className={'tile ' + (t.n === 0 ? 'zero' : t.tone)}><b className="num">{t.n.toLocaleString('en-AU')}</b><span>{t.label}</span></div>)}
                  </div>
                  <Notes r={p} hideRefs={hideRefs} />
                  {p.rows.length > 0 && (
                    <div className="imp-scroll">
                      <table>
                        <thead><tr><th className="r">Row</th><th>Name</th><th>What happens</th><th>{k.to === 'contacts' ? 'Business' : 'Where'}</th></tr></thead>
                        <tbody>{p.rows.map((r) => <tr key={r.line}><td className="r num muted">{r.line}</td><td className="name">{r.name}</td><td>{r.action}</td><td className="muted wrap">{r.detail}</td></tr>)}</tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function Notes({ r, hideRefs }: { r: ImportResult; hideRefs: boolean }) {
  const list = r.warnings.filter((w) => !(hideRefs && w.tag === 'refs'));
  const more = Math.max(0, r.warningsTotal - r.warnings.length);
  const n = list.length + more;
  if (!n) return null;
  return (
    <details className="imp-warn" open={n <= 4}>
      <summary>{plural(n, 'thing')} to know about</summary>
      <ul>
        {list.map((w, i) => <li key={i}>{w.line ? <span className="num muted">Row {w.line}: </span> : null}{w.text}</li>)}
        {more > 0 && <li className="muted">…and {more} more.</li>}
      </ul>
    </details>
  );
}
