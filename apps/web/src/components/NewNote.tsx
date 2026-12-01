import { useEffect, useRef } from 'react';
import type { Preset } from '../create';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type RecDetail, type SearchHit } from '../api';
import { PersonPicker, type Picked } from './PersonPicker';
import { CreatePanel } from './CreatePanel';
import { AutoFill, useGlow } from './AutoFill';
import { nameCandidates, type Found } from '../autofill';
import { useAutoSave, useDraft } from '../draft';
import { toast } from '../toast';

// Call / Note on anyone. It goes on one of their loans, or on just the person
// (anyone can have notes, loan or not). Saves itself once someone is chosen
// and there's some text; after that every change saves into the same note.
type Rec = { id: string; where: string };
type F = { person: Picked | null; recs: Rec[]; rec: string; body: string };   // rec: a loan id, or PERSON
type Ids = { base: string; noteId: string; rec?: string };
const PERSON = 'person';
const baseOf = (f: F) => (f.rec === PERSON ? `/api/contacts/${f.person!.id}/notes` : `/api/pipeline/${f.rec}/activity`);
const oldBase = (ids: Ids) => ids.base ?? `/api/pipeline/${ids.rec}/activity`;   // drafts saved before notes on people
const INIT: F = { person: null, recs: [], rec: '', body: '' };

export function NewNote({ recordId, onClose, preset }: { recordId?: string; onClose: () => void; preset?: Preset }) {
  const qc = useQueryClient();
  const d = useDraft<F, Ids>('note', INIT);
  const { f, ids } = d;
  const here = useQuery({ queryKey: ['record', recordId], queryFn: () => api<RecDetail>(`/api/pipeline/${recordId}`), enabled: !!recordId && !d.resumed });
  // Opened from someone's page with no draft waiting: start pointed at them.
  useEffect(() => { const p = preset?.person; if (p && !d.resumed && !f.person) d.setF({ ...f, person: { id: p.id, name: p.name }, recs: p.recs ?? [], rec: p.recs?.[0]?.id ?? PERSON }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // On a client's page with no draft waiting: start pointed at them.
  useEffect(() => {
    if (here.data && !f.person) d.setF({ ...f, person: { id: here.data.contact_id, name: here.data.name }, recs: [{ id: here.data.id, where: here.data.status }], rec: here.data.id });
  }, [here.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (p: Picked, hit: SearchHit) => {
    const recs = hit.records.map((x) => ({ id: x.id, where: `${x.grpLabel} · ${x.status}` }));
    d.setF({ ...f, person: p, recs, rec: recs[0]?.id ?? PERSON });
  };
  const refresh = () => { for (const k of [['activity'], ['record'], ['cnotes']]) qc.invalidateQueries({ queryKey: k }); };
  const saver = useAutoSave([f.person?.id, f.rec, f.body], async () => {
    const body = f.body.trim();
    const base = f.person && f.rec ? baseOf(f) : '';
    if (ids && (oldBase(ids) !== base || !body)) {      // moved somewhere else, or emptied: take it off the old one
      await api(`${oldBase(ids)}/${ids.noteId}`, { method: 'DELETE' });
      refresh(); d.setIds(null);
      if (!body || !base) return 'draft';
    }
    if (!base || !body) return 'draft';
    if (ids && oldBase(ids) === base) await api(`${base}/${ids.noteId}`, { method: 'PATCH', json: { body } });
    else d.setIds({ base, noteId: (await api<{ id: string }>(base, { method: 'POST', json: { body } })).id });
    refresh();
    return 'saved';
  });
  const onLoan = !!f.rec && f.rec !== PERSON;
  const attempt = async () => {
    if (!onLoan) return;
    const r = await api<{ attempts: number }>(`/api/pipeline/${f.rec}/call-attempt`, { method: 'POST' }).catch(() => null);
    for (const k of [['activity', f.rec], ['record', f.rec], ['pipeline'], ['groups']]) qc.invalidateQueries({ queryKey: k });
    toast(r ? `Call attempt ${r.attempts} logged for ${f.person?.name}` : 'Couldn’t log that. Try again.');
  };

  // Auto-Fill: the message becomes the note (added below anything already
  // written), and if no client is chosen yet, the person it names is looked
  // up in S1 and picked when there's exactly one match.
  const { g, flash } = useGlow();
  const autoFill = (x: Found): string | { now: string; later: Promise<string> } => {
    const body = f.body.trim() ? `${f.body.trim()}\n\n${x.text}` : x.text;
    d.setF({ ...f, body }); flash(['body']);
    if (f.person) return 'Added the message to the note. Check it over.';
    const names = nameCandidates(x.text, x);
    if (!names.length) return 'Added the message to the note. Choose the client.';
    const later = Promise.all(names.map((n) => api<SearchHit[]>(`/api/search?q=${encodeURIComponent(n)}`).then((hits) => hits.filter((h) => h.name.toLowerCase().startsWith(n.toLowerCase()))).catch(() => [] as SearchHit[])))
      .then((lists) => {
        const all = [...new Map(lists.flat().map((h) => [h.id, h])).values()];
        if (all.length === 1) { pickLatest.current(all[0]); flash(['body', 'person']); return `Added the note for ${all[0].name}. Change the client if that’s wrong.`; }
        return all.length ? 'Added the message to the note. More than one possible client, so choose who it’s for.' : 'Added the message to the note. Nobody it names is in S1 yet, so choose the client.';
      });
    return { now: 'Added the message to the note. Looking for the client…', later };
  };
  // The lookup finishes after the note is filled in, so pick into the latest fields.
  const pickLatest = useRef<(h: SearchHit) => void>(() => {});
  pickLatest.current = (h) => pick({ id: h.id, name: h.name }, h);

  // Done saves what's typed first (the auto-save waits 0.7s after typing stops, so
  // pressing Done straight after typing used to close before the note was saved).
  const done = async () => {
    if (f.person && f.rec && f.body.trim()) {
      try { await saver.flush(); } catch { /* status shows the error */ }
    }
    if (saver.saved.current) d.clear();
    onClose();
  };
  const discard = () => { d.clear(); d.setF(INIT); onClose(); };
  return (
    <CreatePanel empty={d.empty} title="Call / Note" status={saver.status} saved={!!ids}
      hint={!f.person ? (d.empty ? 'Saves itself once you choose who and write something' : 'Draft · choose who it’s for to save') : 'Draft · write the note to save'} onDone={done} onDiscard={discard} top={<AutoFill onFound={autoFill} />}>
      <div className="two">
        <div className={'field' + (g('person') ? ' glowwrap' : '')}><span id="nn-who">Who</span>
          <PersonPicker value={f.person} onPick={pick} onClear={() => d.setF({ ...f, person: null, recs: [], rec: '' })} labelledBy="nn-who" placeholder="Type anyone’s name" />
        </div>
        {f.person && f.recs.length > 0 && (
          <label className="field"><span>Save to</span>
            <select value={f.rec} onChange={(e) => d.setF({ ...f, rec: e.target.value })}>
              {f.recs.map((r) => <option key={r.id} value={r.id}>Opportunity: {r.where}</option>)}
              <option value={PERSON}>Just {f.person.name.split(' ')[0]}, not an opportunity</option>
            </select>
          </label>
        )}
      </div>
      <label className="field"><span>Note</span><textarea rows={8} autoFocus={!!recordId} className={g('body')} value={f.body} onChange={(e) => d.setF({ ...f, body: e.target.value })} maxLength={4000} placeholder="What was said, what’s next" /></label>
      {onLoan && <div><button type="button" className="btn sm" onClick={() => void attempt()}>Log a call attempt</button></div>}
    </CreatePanel>
  );
}
