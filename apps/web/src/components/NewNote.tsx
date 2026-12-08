import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, type SearchHit } from '../api';
import { PersonPicker, type Picked } from './PersonPicker';
import { CreatePanel } from './CreatePanel';
import { AutoFill, useGlow } from './AutoFill';
import { RichBox } from './RichBox';
import { nameCandidates, type Found } from '../autofill';
import { dropNoteDraft, getNoteDraft, putNoteDraft, type NoteFields } from '../noteDrafts';
import { NoteTags, PERSON, TypeChips, hasWords, plainToRich, tagged, useNoteSaver, whereOf } from './NoteForm';
import { atChip, recOf } from '../notes';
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
  const t = tagged(f.body, (fn) => setF((o) => ({ ...o, body: fn(o.body) })));
  // Kept on this device while it isn't in S1 yet; gone from the list once it is.
  useEffect(() => {
    if (saved || !words) dropNoteDraft(id); else putNoteDraft(id, f);
  }, [f, saved]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (p: Picked, hit: SearchHit) => {
    // Their newest opportunity is tagged at the start of the note (unless it's already tagged with one).
    const r0 = hit.records[0];
    const tag = r0 ? atChip({ kind: 'o', id: r0.id, label: `${p.name} · ${r0.grpLabel}` }) : '';
    setF((o) => ({ ...o, person: p, recs: [], rec: PERSON, body: tag && !recOf(o.body) ? `<p>${tag}&nbsp;</p>` + o.body : o.body }));
  };
  const rec = whereOf(f.body), onLoan = !!f.person && rec !== PERSON;
  const attempt = async () => {
    if (!onLoan) return;
    const r = await api<{ attempts: number }>(`/api/pipeline/${rec}/call-attempt`, { method: 'POST' }).catch(() => null);
    for (const k of [['activity', rec], ['record', rec], ['pipeline'], ['groups']]) qc.invalidateQueries({ queryKey: k });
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
      </div>
      <div className="field"><span>Type</span><TypeChips value={f.type} onChange={(type) => setF((o) => ({ ...o, type }))} /></div>
      <div className={'field' + (g('body') ? ' glowwrap' : '')}><span id="nn-note" className="nn-notehead">Note<NoteTags tags={t.tags} onRemove={t.remove} /></span>
        <RichBox className="note-rich" big tools images={f.person?.id ?? null} noImages="Pick who the note is for first, then paste the picture." mentions={{ onPick: t.add }} value={t.rest} label="Note" placeholder="What was said, what’s next (@ to tag)" onChange={t.write} />
      </div>
      {onLoan && <div><button type="button" className="btn sm" onClick={() => void attempt()}>Log a call attempt</button></div>}
    </CreatePanel>
  );
}
