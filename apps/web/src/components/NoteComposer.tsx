import { useState } from 'react';
import { clock } from '../draft';
import type { NoteFields } from '../noteDrafts';
import { useNoteBox, type NoteBackup } from '../noteBackup';
import { toast } from '../toast';
import { RichBox } from './RichBox';
import { NoteTags, PERSON, TypeChips, hasWords, tagged, useNoteSaver } from './NoteForm';
import { atChip, type AtOpt } from '../notes';

// The Note button on a contact's page: a big rich text box at the top of the
// middle column. It's for this person, Note unless you pick Call, SMS or Email, and saves as you type.
// When they have an opportunity, the note starts with its @ tag (the open one, else their newest): that's the
// opportunity it's saved with, on every applicant's page. Delete the tag and it's on just this person.
// Leaving mid-note saves it; a note that hadn't reached S1 (tab closed, no
// connection) opens here again next time (resume).
export function NoteComposer({ contact, recs, startRec, resume, onClose }: {
  contact: { id: string; name: string }; recs: AtOpt[]; startRec?: string; resume?: NoteBackup | null; onClose: () => void;
}) {
  const editing = resume?.kind === 'edit';
  const [slot, setSlot] = useState<HTMLSpanElement | null>(null);   // where the highlighter panel goes: the type row
  const [f, setF] = useState<NoteFields>(() => {
    const tag = recs.find((r) => r.id === startRec) ?? recs[0];
    return { person: contact, recs: [], rec: PERSON, body: resume?.body ?? (tag ? `<p>${atChip(tag)}&nbsp;</p>` : ''), type: resume?.type ?? 'note' };
  });
  const { saver, saved, remove, ids } = useNoteSaver(f, { start: resume?.ids, edit: editing });
  const words = hasWords(f.body);
  const t = tagged(f.body, (fn) => setF((o) => ({ ...o, body: fn(o.body) })));
  const first = contact.name.split(' ')[0];
  const box = useNoteBox(contact.id, editing ? 'edit' : 'new', f, words, saver, ids);

  const done = async () => {
    if (words) { try { await saver.flush(); } catch { return; } }
    if (words && !saver.saved.current) return;   // not in S1 yet: stay open (the status says why)
    box.close(); onClose();
  };
  const discard = async () => {
    box.close();
    try { await saver.flush(); } catch { /* nothing saved to take off */ }   // a save mid-flight lands first, then comes off
    const undo = await remove().catch(() => null);
    onClose();
    if (undo) toast('Note discarded', () => void undo());
  };
  const s = saver.status;
  const status = s.state === 'error' ? s.why : s.state === 'saving' ? 'Saving…' : saved ? `Auto-saved${s.at ? ' ' + clock(s.at) : ''}` : 'Auto-saves as you type';
  return (
    <section className="pf-card note-box" aria-label={`Note for ${first}`}>
      {resume && <p className="note-resumed">{editing ? 'Carrying on with your edit from earlier.' : 'Carrying on with your note from earlier.'}</p>}
      <div className="note-top">
        <TypeChips value={f.type} onChange={(type) => setF((o) => ({ ...o, type }))} />
        <NoteTags tags={t.tags} onRemove={t.remove} />
        <span className="note-toolslot" ref={setSlot} />
      </div>
      <RichBox className="note-rich" big tools toolsIn={slot} autoFocus images={contact.id} mentions={{ suggest: recs, onPick: t.add }} value={t.rest} label={`Note for ${first}`} placeholder="What was said, what’s next (@ to tag)" onChange={t.write} />
      <div className="note-foot">
        <span className={'note-status' + (s.state === 'error' ? ' error' : saved ? ' saved' : '')} role="status" aria-live="polite">{status}</span>
        <span className="spacer" />
        {words && !editing && <button type="button" className="btn sm" onClick={() => void discard()}>Discard</button>}
        <button type="button" className="btn sm primary" onClick={() => void done()}>Done</button>
      </div>
    </section>
  );
}
