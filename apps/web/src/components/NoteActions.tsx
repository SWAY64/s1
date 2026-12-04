import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type { NoteType } from '../noteDrafts';
import { toast } from '../toast';
import { RichBox } from './RichBox';
import { PERSON, hasWords, plainToRich, useNoteSaver, whereOf } from './NoteForm';
import { clock } from '../draft';
import { useNoteBox } from '../noteBackup';
import { placeCaret } from '../notes';
import type { NoteFields } from '../noteDrafts';

// Editing and deleting a note in the activity. Click a note first: then Edit and
// Delete show. Delete asks first, then sends it to Recently deleted (30 days), with Undo.
export type NoteRef = { id: string; at: string; body: string; type?: NoteType; recordId: string | null; contactId: string; draft?: string | null };
const baseOf = (n: NoteRef) => (n.recordId ? `/api/pipeline/${n.recordId}/activity` : `/api/contacts/${n.contactId}/notes`);
const binOf = (n: NoteRef) => (n.recordId ? '/api/pipeline/note-bin' : '/api/contacts/note-bin');
const useRefresh = () => {
  const qc = useQueryClient();
  return () => { for (const k of [['activity'], ['record'], ['cnotes'], ['bin']]) qc.invalidateQueries({ queryKey: k }); };
};

// Re-categorising a note (Note, Call, SMS, Email) from its label: saved straight away, a draft is left alone.
export async function setNoteType(note: NoteRef, type: NoteType) {
  await api(`${baseOf(note)}/${note.id}/type`, { method: 'PUT', json: { type } });
}

// Editing a note: what's typed is kept as a draft (saved as you go, and when you click away), shown "Draft" on the
// note. Save makes it the note; Discard draft goes back to the note as it was. caretAt: where to put the cursor
// (characters in, from where the note was clicked).
export function NoteEdit({ note, caretAt, onDone }: { note: NoteRef; caretAt?: number | null; onDone: () => void }) {
  const contact = { id: note.contactId, name: '' };
  const rich = (t: string) => (/<[a-z]/i.test(t) ? t : plainToRich(t));
  const original = rich(note.body);
  const [f, setF] = useState<NoteFields>(() => ({ person: contact, recs: [], rec: note.recordId ?? PERSON, body: rich(note.draft ?? note.body), type: note.type ?? 'note' }));
  const { saver, ids } = useNoteSaver(f, { start: { base: baseOf(note), noteId: note.id }, edit: true, original });
  const words = hasWords(f.body);
  const box = useNoteBox(note.contactId, 'edit', f, words, saver, ids);
  const refresh = useRefresh();
  const wrap = useRef<HTMLDivElement>(null);
  const finished = useRef(false);
  // The cursor goes where the note was clicked (after the box has put it at the end).
  useLayoutEffect(() => {
    const ed = wrap.current?.querySelector<HTMLElement>('.note-rich');
    if (ed && caretAt != null) { ed.focus({ preventScroll: true }); placeCaret(ed, caretAt); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const hasDraft = !!note.draft || f.body !== original;
  const save = async () => {
    if (!words) { toast('A note needs some words. To remove it, use Delete.'); return; }
    finished.current = true;
    // Its @ opportunity tag changed (added, removed or swapped): the note moves there, keeping its date.
    const to = whereOf(f.body), from = note.recordId ?? PERSON;
    try {
      // (Its type is changed from its label, straight away, so Save leaves the type as it is.)
      if (to === from) await api(`${baseOf(note)}/${note.id}`, { method: 'PATCH', json: { body: f.body } });
      else {
        const base = to === PERSON ? `/api/contacts/${note.contactId}/notes` : `/api/pipeline/${to}/activity`;
        await api(base, { method: 'POST', json: { body: f.body, type: note.type ?? 'note', at: note.at } });
        await api(`${baseOf(note)}/${note.id}`, { method: 'DELETE' });
      }
    }
    catch { finished.current = false; toast('Couldn’t save the note. Your draft is kept.'); return; }
    box.close(); refresh(); onDone();
  };
  const discard = async () => {
    finished.current = true;
    try { await api(`${baseOf(note)}/${note.id}/draft`, { method: 'PUT', json: { draft: null } }); } catch { /* the draft stays */ }
    box.close(); refresh(); onDone();
    toast('Draft discarded');
  };
  // Clicking away: the draft is kept (saved now), and the note closes.
  const away = async (e: React.FocusEvent) => {
    if (finished.current || (e.relatedTarget && wrap.current?.contains(e.relatedTarget as Node))) return;
    if ((e.relatedTarget as HTMLElement | null)?.closest?.('.toast, .pf-dialog')) return;
    // (Its own card, such as its label to change the type, isn't clicking away.)
    const card = wrap.current?.closest('.pf-ev');
    if (card && e.relatedTarget && card.contains(e.relatedTarget as Node)) return;
    finished.current = true;
    try { await saver.flush(); } catch { /* kept on this device too */ }
    onDone();
  };
  const st = saver.status;
  const status = st.state === 'error' ? st.why : st.state === 'saving' ? 'Saving draft…' : hasDraft ? `Draft${st.state === 'saved' && st.at ? ' · kept ' + clock(st.at) : ''}: Save to make it the note` : 'Editing: click away to keep a draft, Save to finish';
  return (
    <div ref={wrap} className="note-edit" onClick={(e) => e.stopPropagation()} onBlur={(e) => void away(e)}>
      <RichBox className="note-rich inline" tools sticky autoFocus images={note.contactId} mentions={{}} value={f.body} label="Edit note" placeholder="What was said, what’s next" onChange={(body) => setF((o) => ({ ...o, body }))} />
      <div className="note-foot">
        <span className={'note-status' + (st.state === 'error' ? ' error' : hasDraft ? ' draft' : '')} role="status" aria-live="polite">{status}</span>
        <span className="spacer" />
        {hasDraft && <button type="button" className="btn sm" onMouseDown={(e) => e.preventDefault()} onClick={() => void discard()}>Discard draft</button>}
        <button type="button" className="btn sm primary" onMouseDown={(e) => e.preventDefault()} onClick={() => void save()}>Save</button>
      </div>
    </div>
  );
}

export function DeleteNote({ note, onClose }: { note: NoteRef; onClose: (deleted: boolean) => void }) {
  const refresh = useRefresh();
  const go = async () => {
    try {
      await api(`${baseOf(note)}/${note.id}/trash`, { method: 'POST' });
      refresh(); onClose(true);
      toast('Note deleted. It’s in Recently deleted for 30 days.', () => {
        void api(`${binOf(note)}/${note.id}/restore`, { method: 'POST' }).then(refresh, () => toast('Couldn’t bring it back. Try Recently deleted.'));
      });
    } catch { toast('Couldn’t delete that. Try again.'); onClose(false); }
  };
  return createPortal(
    <div className="pf-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(false); }} onKeyDown={(e) => { if (e.key === 'Escape') onClose(false); }}>
      <div className="pf-dialog" role="alertdialog" aria-modal="true" aria-labelledby="dn-h">
        <h2 id="dn-h">Delete this note?</h2>
        <p>It moves to Recently deleted, where you can restore it for 30 days. After that it’s gone for good.</p>
        <footer><button type="button" className="btn" autoFocus onClick={() => onClose(false)}>Cancel</button><button type="button" className="btn dangerbtn" onClick={() => void go()}>Delete</button></footer>
      </div>
    </div>, document.body);
}
