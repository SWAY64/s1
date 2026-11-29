import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type SearchHit } from '../api';
import { PersonPicker } from '../components/PersonPicker';
import { collectDocs, readDocx, renderParas, splitClients } from '../docx';
import { go } from '../router';

// Import call notes: drop the Word files (or the .zip Google Drive gives you),
// check which client each one goes to, then import. Each document becomes that
// client's Initial Call notes. Notes a client already has are never replaced.
type Target = { name: string; recordId: string | null; where: string; hasNotes: boolean };
// One row in the checker: a whole document, or one client's section of a big document.
type Doc = { key: string; file: string; firstLine: string; html: string; error?: string; skip?: string; names: string[]; target: Target | null; exact: boolean; include: boolean; picking?: boolean };
type Outcome = { doc: Doc; state: 'done' | 'skipped' | 'failed'; why?: string };

const nameKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9&]+/g, ' ').trim();
const firstPart = (s: string) => s.split(/\s[–—-]\s|[_|]/).map((x) => x.trim()).find(Boolean) ?? '';
// "2. LEAD NOTES - John Smith.docx" -> "John Smith"
const fromFile = (file: string) => firstPart(file.replace(/\.docx$/i, '').replace(/^\s*copy of\s+/i, '').replace(/\(\d+\)\s*$/, '')
  .replace(/\b(lead|call|client|meeting)\s+notes?\b|\binitial\s+call\b|\bfact\s?find\b/gi, ' ').replace(/^\s*\d+[.)]\s*/, '')).slice(0, 80);
// "John Smith – OO Purchase – Fast Track" -> "John Smith"
const fromLine = (line: string) => { const s = firstPart(line).replace(/[:,]+$/, '').trim(); return s.length <= 60 ? s : ''; };
const toTarget = (p: SearchHit): Target => {
  const r = p.records.find((x) => !x.hasNotes) ?? p.records[0];
  return { name: p.name, recordId: r?.id ?? null, where: r ? `${r.grpLabel} · ${r.status}` : 'Not in the Pipeline', hasNotes: !!r?.hasNotes };
};
const canGo = (d: Doc) => !d.error && !d.skip && !!d.target?.recordId && !d.target.hasNotes && !!d.html;
const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString('en-AU')} ${n === 1 ? one : many}`;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function NotesImport() {
  const qc = useQueryClient();
  const picker = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [outcome, setOutcome] = useState<Outcome[] | null>(null);

  useEffect(() => {
    const stop = (e: DragEvent) => e.preventDefault();
    addEventListener('dragover', stop); addEventListener('drop', stop);
    return () => { removeEventListener('dragover', stop); removeEventListener('drop', stop); };
  }, []);

  const take = async (list: FileList | null | undefined) => {
    const files = [...(list ?? [])];
    if (!files.length || busy) return;
    setError(''); setBusy('Reading the documents…');
    try {
      const found = await collectDocs(files);
      if (!found.length) { setError('No Word documents (.docx) were found in that. In Google Drive, select the notes, right-click and choose Download: that gives a .zip you can drop here.'); return; }
      const read: Doc[] = [];
      for (const [i, f] of found.entries()) {
        const base = { target: null, exact: false, include: false };
        try {
          // One document may hold many clients' notes: each client's section becomes its own row.
          const sections = splitClients(await readDocx(f.data));
          if (!sections.length) { read.push({ ...base, key: `${i}`, file: f.name, firstLine: '', html: '', names: [], error: 'This document is empty.' }); continue; }
          sections.forEach((sec, n) => {
            const many = sections.length > 1;
            const blank = nameKey(sec.name) === 'name';     // the untouched template ("Name – OO Purchase – TBD")
            read.push({
              ...base, key: `${i}-${n}`, file: many ? sec.name || `Section ${n + 1}` : f.name, firstLine: many ? `${sec.title} · in ${f.name}` : sec.title,
              html: renderParas(sec.paras), names: many ? [sec.name] : [fromFile(f.name), fromLine(sec.title), sec.name],
              ...(blank ? { skip: 'The blank template. Left out.' } : {}),
            });
          });
        } catch { read.push({ ...base, key: `${i}`, file: f.name, firstLine: '', html: '', names: [], error: 'This file couldn’t be read as a Word document.' }); }
      }
      setBusy('Matching each document to a client…');
      // Asked for each document: the name from its file name, the name on its first line, and (as a fallback) just the surname.
      const surname = (n: string) => nameKey(n).split(' ').pop() ?? '';
      const wanted = [...new Set(read.flatMap((d) => d.names).flatMap((n) => [n, surname(n).length >= 3 ? surname(n) : '']).filter((n) => n.length >= 2))];
      const hits: Record<string, SearchHit[]> = {};
      for (let i = 0; i < wanted.length; i += 300) Object.assign(hits, await api<Record<string, SearchHit[]>>('/api/search/match', { method: 'POST', json: { names: wanted.slice(i, i + 300) } }));
      for (const d of read) {
        if (d.error || d.skip) continue;
        const tries = [...new Set(d.names)].filter((n) => n.length >= 2);
        // The same name exactly, from the file name or the document's first line; failing that, the closest suggestion.
        const exact = tries.map((n) => (hits[n] ?? []).find((p) => nameKey(p.name) === nameKey(n))).find(Boolean);
        // Otherwise suggest someone: a near name, or the one person with that surname who shares the first name
        // ("Olivia Hartley" -> "Olivia & James Hartley"). Suggestions are never ticked for you.
        const bySurname = (n: string) => { const first = nameKey(n).split(' ')[0]; const same = hits[surname(n)] ?? []; return same.find((p) => nameKey(p.name).split(' ').includes(first)) ?? (same.length === 1 ? same[0] : undefined); };
        const guess = exact ?? tries.map((n) => hits[n]?.[0]).find(Boolean) ?? tries.map(bySurname).find(Boolean);
        if (!guess) continue;
        d.target = toTarget(guess); d.exact = !!exact; d.include = d.exact && canGo(d);
      }
      setDocs(read); setOutcome(null);
    } catch (e) {
      setError(e instanceof Error && e.message === 'not_a_zip' ? 'That file couldn’t be opened. Drop Word documents (.docx) or the .zip from Google Drive.' : 'Something went wrong reading those. Please try again.');
    } finally { setBusy(''); }
  };
  const set = (key: string, patch: Partial<Doc>) => setDocs((all) => all && all.map((d) => (d.key === key ? { ...d, ...patch } : d)));

  const run = async () => {
    // Two sections for the same client (a second call, say) are joined into one set of notes, in document order.
    const queue: Doc[] = [];
    for (const d of (docs ?? []).filter((x) => x.include && canGo(x))) {
      const first = queue.find((x) => x.target!.recordId === d.target!.recordId);
      if (first) first.html += d.html; else queue.push({ ...d });
    }
    const done: Outcome[] = [];
    for (const [i, d] of queue.entries()) {
      setBusy(`Importing ${i + 1} of ${queue.length}…`);
      const save = () => api(`/api/pipeline/${d.target!.recordId}/notes`, { method: 'PUT', json: { html: d.html, rev: 0 } });   // rev 0: only if they have no notes yet
      try {
        try { await save(); } catch (e) { if (e instanceof ApiError && e.status === 429) { await pause(15000); await save(); } else throw e; }
        done.push({ doc: d, state: 'done' });
      } catch (e) {
        const status = e instanceof ApiError ? e.status : 0;
        done.push(status === 409 ? { doc: d, state: 'skipped', why: 'They already have notes, so these were left out.' }
          : { doc: d, state: 'failed', why: status === 400 ? 'The document is too long to store.' : 'Couldn’t save. Try this one again.' });
      }
      await pause(250);   // steady, so a big batch stays under the server’s request limit
    }
    for (const k of ['pipeline', 'record', 'search']) qc.invalidateQueries({ queryKey: [k] });
    setBusy(''); setOutcome(done);
  };

  if (!docs) {
    return (
      <div className="imp">
        <div className={'drop' + (over ? ' over' : '')}
          onDragEnter={(e) => { e.preventDefault(); setOver(true); }} onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); }}
          onDrop={(e) => { e.preventDefault(); setOver(false); void take(e.dataTransfer.files); }}>
          <input ref={picker} type="file" accept=".docx,.zip" multiple hidden onChange={(e) => { void take(e.target.files); e.target.value = ''; }} />
          <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 16V4m0 0-4 4m4-4 4 4" /><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></svg>
          <b>{busy || 'Drop your call notes here'}</b>
          <button type="button" className="btn" disabled={!!busy} onClick={() => picker.current?.click()}>or choose files</button>
          <p className="imp-hint">A Word document (.docx), several, or a .zip of them. One big document holding many clients’ notes is fine: it’s split at each client’s title line. You check the list before anything is saved.</p>
        </div>
        {error && <p className="imp-problem" role="alert">{error}</p>}
      </div>
    );
  }

  if (outcome) {
    const n = (s: Outcome['state']) => outcome.filter((o) => o.state === s).length;
    const rest = outcome.filter((o) => o.state !== 'done');
    return (
      <div className="imp">
        <section className="panel" aria-live="polite">
          <div className="panel-h"><span className="label">Done</span><b>{plural(n('done'), 'client')} now {n('done') === 1 ? 'has' : 'have'} call notes</b></div>
          {rest.length > 0 && <p className="imp-problem">{plural(rest.length, 'document')} didn’t go in. They are listed below.</p>}
          {rest.map((o) => <div key={o.doc.key} className="part-done"><b>{o.doc.target?.name}</b><span>{o.doc.file}: <span className="imp-bad">{o.why}</span></span></div>)}
          <div className="imp-row" style={{ borderTop: '1px solid var(--line)' }}>
            <button type="button" className="btn primary" onClick={() => go('pipeline')}>Go to Pipeline</button>
            <button type="button" className="btn" onClick={() => { setDocs(null); setOutcome(null); }}>Import more</button>
          </div>
        </section>
      </div>
    );
  }

  const going = new Set(docs.filter((d) => d.include && canGo(d)).map((d) => d.target!.recordId)).size;
  const toCheck = docs.filter((d) => canGo(d) && !d.include).length;
  const stuck = docs.filter((d) => !canGo(d) && !d.skip && !d.target?.hasNotes).length;
  return (
    <div className="imp">
      <section className="panel">
        <div className="imp-row">
          <span className="label">Check</span>
          <b className="imp-file">{plural(docs.length, 'set')} of notes found</b>
          <span className="imp-hint">{going} matched and ready{toCheck ? ` · ${toCheck} to check` : ''}{stuck ? ` · ${stuck} can’t go in yet` : ''}. Tick the ones to import. Nothing is saved until you press Import.</span>
          {toCheck > 0 && <button type="button" className="btn sm" disabled={!!busy} onClick={() => setDocs(docs.map((d) => (canGo(d) ? { ...d, include: true } : d)))}>Tick all {toCheck} to check</button>}
          <button type="button" className="btn" disabled={!!busy} onClick={() => setDocs(null)}>Use different files</button>
        </div>
      </section>

      <div className="tablewrap notes-check">
        <table>
          <thead><tr><th style={{ width: 44 }}>Import</th><th>Notes</th><th>Goes to</th><th>Status</th></tr></thead>
          <tbody>
            {docs.map((d) => {
              const ok = canGo(d);
              const twin = ok && d.include && docs.some((x) => x !== d && x.include && canGo(x) && x.target!.recordId === d.target!.recordId);
              const state = d.error ? ['bad', d.error]
                : d.skip ? ['plain', d.skip]
                : !d.target ? ['bad', 'No client found by that name. Choose one.']
                : !d.target.recordId ? ['bad', 'In Contacts, but not in the Pipeline. Add a lead for them first.']
                : d.target.hasNotes ? ['plain', 'Already has notes. Left alone.']
                : !d.exact ? ['warn', 'Closest match. Check it’s the right person.']
                : twin ? ['good', 'Ready. Joined with their other section.'] : ['good', 'Ready'];
              return (
                <tr key={d.key} className={ok && d.include ? '' : 'dim'}>
                  <td><input type="checkbox" aria-label={`Import ${d.file}`} checked={ok && d.include} disabled={!ok || !!busy} onChange={(e) => set(d.key, { include: e.target.checked })} /></td>
                  <td><b>{d.file.replace(/\.docx$/i, '')}</b>{d.firstLine && <span className="sub">{d.firstLine}</span>}</td>
                  <td className="goes">
                    {d.skip ? <span className="muted">–</span> : d.picking || (!d.target && !d.error) ? (
                      <PersonPicker create={false} value={null} onClear={() => {}} placeholder="Type the client’s name"
                        onPick={(_p, hit) => { const t = toTarget(hit); set(d.key, { target: t, exact: true, picking: false, include: !!t.recordId && !t.hasNotes }); }} />
                    ) : d.target ? (
                      <><b>{d.target.name}</b><span className="sub">{d.target.where}</span>
                        <button type="button" className="linkbtn dark" disabled={!!busy} onClick={() => set(d.key, { picking: true })}>Change</button></>
                    ) : <span className="muted">–</span>}
                  </td>
                  <td><span className={'st ' + state[0]}>{state[1]}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="imp-foot">
        <button type="button" className="btn primary" disabled={!!busy || going === 0} onClick={() => void run()}>{busy || `Import ${plural(going, 'set')} of notes`}</button>
        <span className="imp-hint">Each document becomes that client’s Initial Call notes, encrypted like the rest. A client who already has notes is never overwritten.</span>
      </div>
    </div>
  );
}
