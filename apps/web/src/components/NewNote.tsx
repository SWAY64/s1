import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, type SearchHit } from '../api';
import { PersonPicker, type Picked } from './PersonPicker';
import { CreatePanel } from './CreatePanel';
import { AutoFill, useGlow } from './AutoFill';
import { RichBox } from './RichBox';
import { nameCandidates, type Found } from '../autofill';
import { dropNoteDraft, getNoteDraft, putNoteDraft, type NoteFields } from '../noteDrafts';
import { PERSON, TypeChips, hasWords, plainToRich, useNoteSaver } from './NoteForm';
import { toast } from '../toast';

// The + menu's Note. Nobody is assumed: choose who it's for. Until someone is
// chosen it's a draft on this device, listed under Note in the + menu (Save
// draft); once someone is chosen and there are words, it saves to S1 as you type.
const INIT: NoteFields = { person: null, recs: [], rec: '', body: '', type: 'note' };

export function NewNote({ draftId, onClose }: { draftId?: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [id] = useState(() => draftId ?? crypto.randomUUID());
  const [f, setF] = useState<NoteFields>(() => getNoteDraft(id)?.f ?? INIT);
  const { saver, saved } = useNoteSaver(f);
  const words = hasWords(f.body);
  // Kept on this device while it isn't in S1 yet; gone from the list once it is.
  useEffect(() => {
    if (saved || !words) dropNoteDraft(id); else putNoteDraft(id, f);
  }, [f, saved]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (p: Picked, hit: SearchHit) => {
    const recs = hit.records.map((x) => ({ id: x.id, where: `${x.grpLabel} · ${x.status}` }));
    setF((o) => ({ ...o, person: p, recs, rec: recs[0]?.id ?? PERSON }));
  };
  const onLoan = !!f.rec && f.rec !== PERSON;
  const attempt = async () => {
    if (!onLoan) return;
    const r = await api<{ attempts: number }>(`/api/pipeline/${f.rec}/call-attempt`, { method: 'POST' }).catch(() => null);
    for (const k of [['activity', f.rec], ['record', f.rec], ['pipeline'], ['groups']]) qc.invalidateQueries({ queryKey: k });
    toast(r ? `Call attempt ${r.attempts} logged for ${f.person?.name}` : 'Couldn’t log that. Try again.');
  };

  // Auto-Fill: the message becomes the note (added below anything already written), and if
  // no one is chosen yet, the person it names is looked up and picked when there's one match.
  const { g, flash } = useGlow();
  const autoFill = (x: Found): string | { now: string; later: Promise<string> } => {
    setF((o) => ({ ...o, body: o.body + plainToRich(x.text) })); flash(['body']);
    if (f.person) return 'Added the message to the note. Check it over.';
    const names = nameCandidates(x.text, x);
    if (!names.length) return 'Added the message to the note. Choose who it’s for.';
    const later = Promise.all(names.map((n) => api<SearchHit[]>(`/api/search?q=${encodeURIComponent(n)}`).then((hits) => hits.filter((h) => h.name.toLowerCase().startsWith(n.toLowerCase()))).catch(() => [] as SearchHit[])))
      .then((lists) => {
        const all = [...new Map(lists.flat().map((h) => [h.id, h])).values()];
        if (all.length === 1) { pickLatest.current(all[0]); flash(['body', 'person']); return `Added the note for ${all[0].name}. Change who it’s for if that’s wrong.`; }
        return all.length ? 'Added the message to the note. More than one possible match, so choose who it’s for.' : 'Added the message to the note. Nobody it names is in S1 yet, so choose who it’s for.';
      });
    return { now: 'Added the message to the note. Looking for who it’s for…', later };
  };
  const pickLatest = useRef<(h: SearchHit) => void>(() => {});
  pickLatest.current = (h) => pick({ id: h.id, name: h.name }, h);

  // Done (someone chosen): saves now, then closes. Save draft (no one yet): keeps it under + › Note.
  const done = async () => {
    if (f.person && words) { try { await saver.flush(); } catch { /* status shows it */ } }
    else if (words) toast('Saved as a draft. Open it again from + › Note.');
    onClose();
  };
  const discard = () => { dropNoteDraft(id); onClose(); };
  return (
    <CreatePanel empty={!words} title="Note" status={saver.status} saved={saved} doneLabel={f.person ? 'Done' : 'Save draft'}
      hint={!f.person ? (words ? 'Draft · choose who it’s for to save it to S1' : 'Choose who it’s for and write the note') : 'Write the note to save'}
      onDone={() => void done()} onClose={onClose} onDiscard={discard} top={<AutoFill onFound={autoFill} />}>
      <div className="two">
        <div className={'field' + (g('person') ? ' glowwrap' : '')}><span id="nn-who">Who</span>
          <PersonPicker value={f.person} onPick={pick} onClear={() => setF((o) => ({ ...o, person: null, recs: [], rec: '' }))} labelledBy="nn-who" placeholder="Type anyone’s name" />
        </div>
        {f.person && f.recs.length > 0 && (
          <label className="field"><span>Save to</span>
            <select value={f.rec} onChange={(e) => { const rec = e.target.value; if (rec !== PERSON && /data-s1-img/.test(f.body)) { toast('This note has a picture, so it stays on the person (pictures can’t go on an opportunity yet).'); return; } setF((o) => ({ ...o, rec })); }}>
              {f.recs.map((r) => <option key={r.id} value={r.id}>Opportunity: {r.where}</option>)}
              <option value={PERSON}>Just {f.person.name.split(' ')[0]}, not an opportunity</option>
            </select>
          </label>
        )}
      </div>
      <div className="field"><span>Type</span><TypeChips value={f.type} onChange={(type) => setF((o) => ({ ...o, type }))} /></div>
      <div className={'field' + (g('body') ? ' glowwrap' : '')}><span id="nn-note">Note</span>
        <RichBox className="note-rich" big images={f.person && f.rec === PERSON ? f.person.id : null} noImages={f.person ? 'Pictures can go in notes saved to the person, not an opportunity (for now).' : 'Pick who the note is for first, then paste the picture.'} value={f.body} label="Note" placeholder="What was said, what’s next" onChange={(body) => setF((o) => ({ ...o, body }))} />
      </div>
      {onLoan && <div><button type="button" className="btn sm" onClick={() => void attempt()}>Log a call attempt</button></div>}
    </CreatePanel>
  );
}
