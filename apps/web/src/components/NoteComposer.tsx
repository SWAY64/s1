import { useEffect, useRef, useState } from 'react';
import { clock } from '../draft';
import type { NoteFields } from '../noteDrafts';
import { toast } from '../toast';
import { RichBox } from './RichBox';
import { PERSON, TypeChips, hasWords, useNoteSaver } from './NoteForm';

// The Note button on a contact's page: a big rich text box at the top of the
// middle column. It's for this person (on one of their opportunities, or just
// them), Note unless you pick Call, SMS or Email, and saves as you type.
export function NoteComposer({ contact, recs, startRec, onClose }: {
  contact: { id: string; name: string }; recs: { id: string; where: string }[]; startRec?: string; onClose: () => void;
}) {
  const [f, setF] = useState<NoteFields>(() => ({ person: contact, recs, rec: startRec ?? recs[0]?.id ?? PERSON, body: '', type: 'note' }));
  const { saver, saved, remove } = useNoteSaver(f);
  const words = hasWords(f.body);
  const first = contact.name.split(' ')[0];

  // Leaving the page mid-sentence still saves the last words.
  const flushRef = useRef(saver.flush); flushRef.current = saver.flush;
  const dropped = useRef(false), live = useRef(false); live.current = words;
  useEffect(() => () => { if (live.current && !dropped.current) void flushRef.current().catch(() => {}); }, []);

  const done = async () => {
    if (words) { try { await saver.flush(); } catch { return; } }
    dropped.current = true; onClose();
  };
  const discard = async () => {
    dropped.current = true;
    try { await saver.flush(); } catch { /* nothing saved to take off */ }   // a save mid-flight lands first, then comes off
    const undo = await remove().catch(() => null);
    onClose();
    if (undo) toast('Note discarded', () => void undo());
  };
  const s = saver.status;
  const status = s.state === 'error' ? s.why : s.state === 'saving' ? 'Saving…' : saved ? `Saved${s.at ? ' ' + clock(s.at) : ''}` : 'Saves as you type';
  return (
    <section className="pf-card note-box" aria-label={`Note for ${first}`}>
      <div className="note-top">
        <TypeChips value={f.type} onChange={(type) => setF((o) => ({ ...o, type }))} />
        {recs.length > 0 && (
          <select className="note-where" aria-label="Save to" value={f.rec} onChange={(e) => setF((o) => ({ ...o, rec: e.target.value }))}>
            {recs.map((r) => <option key={r.id} value={r.id}>Opportunity: {r.where}</option>)}
            <option value={PERSON}>Just {first}, not an opportunity</option>
          </select>
        )}
      </div>
      <RichBox className="note-rich" big autoFocus value={f.body} label={`Note for ${first}`} placeholder="What was said, what’s next" onChange={(body) => setF((o) => ({ ...o, body }))} />
      <div className="note-foot">
        <span className={'note-status' + (s.state === 'error' ? ' error' : saved ? ' saved' : '')} role="status" aria-live="polite">{status}</span>
        <span className="spacer" />
        {words && <button type="button" className="btn sm" onClick={() => void discard()}>Discard</button>}
        <button type="button" className="btn sm primary" onClick={() => void done()}>Done</button>
      </div>
    </section>
  );
}
