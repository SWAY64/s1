import { useState } from 'react';
import { clock } from '../draft';
import type { NoteFields } from '../noteDrafts';
import { useNoteBox, type NoteBackup } from '../noteBackup';
import { toast } from '../toast';
import { RichBox } from './RichBox';
import { PERSON, TypeChips, hasWords, useNoteSaver } from './NoteForm';

// The Note button on a contact's page: a big rich text box at the top of the
// middle column. It's for this person (on one of their opportunities, or just
// them), Note unless you pick Call, SMS or Email, and saves as you type.
// Leaving mid-note saves it; a note that hadn't reached S1 (tab closed, no
// connection) opens here again next time (resume).
export function NoteComposer({ contact, recs, startRec, resume, onClose }: {
  contact: { id: string; name: string }; recs: { id: string; where: string }[]; startRec?: string; resume?: NoteBackup | null; onClose: () => void;
}) {
  const editing = resume?.kind === 'edit';
  const [f, setF] = useState<NoteFields>(() => ({ person: contact, recs, rec: resume?.rec ?? startRec ?? recs[0]?.id ?? PERSON, body: resume?.body ?? '', type: resume?.type ?? 'note' }));
  const { saver, saved, remove, ids } = useNoteSaver(f, { start: resume?.ids, edit: editing });
  const words = hasWords(f.body);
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
        {recs.length > 0 && !editing && (
          <select className="note-where" aria-label="Save to" value={f.rec} onChange={(e) => { const rec = e.target.value; if (rec !== PERSON && /data-s1-img/.test(f.body)) { toast('This note has a picture, so it stays on the person (pictures can’t go on an opportunity yet).'); return; } setF((o) => ({ ...o, rec })); }}>
            {recs.map((r) => <option key={r.id} value={r.id}>Opportunity: {r.where}</option>)}
            <option value={PERSON}>Just {first}, not an opportunity</option>
          </select>
        )}
      </div>
      <RichBox className="note-rich" big autoFocus images={f.rec === PERSON ? contact.id : null} noImages={`Pictures can go in notes saved to just ${first}, not an opportunity (for now). Change “Save to” first.`} value={f.body} label={`Note for ${first}`} placeholder="What was said, what’s next" onChange={(body) => setF((o) => ({ ...o, body }))} />
      <div className="note-foot">
        <span className={'note-status' + (s.state === 'error' ? ' error' : saved ? ' saved' : '')} role="status" aria-live="polite">{status}</span>
        <span className="spacer" />
        {words && !editing && <button type="button" className="btn sm" onClick={() => void discard()}>Discard</button>}
        <button type="button" className="btn sm primary" onClick={() => void done()}>Done</button>
      </div>
    </section>
  );
}
