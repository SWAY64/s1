import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type { NoteType } from '../noteDrafts';
import { toast } from '../toast';
import { RichBox } from './RichBox';
import { NoteTags, PERSON, hasWords, plainToRich, tagged, useNoteSaver, whereOf } from './NoteForm';
import { clock } from '../draft';
import { useNoteBox } from '../noteBackup';
import { placeCaret } from '../notes';
import type { NoteFields } from '../noteDrafts';
import { leftWindow } from '../focus';

// Editing and deleting a note in the activity. Click a note first: then Edit and
// Delete show. Delete asks first, then sends it to Recently deleted (30 days), with Undo.
export type NoteRef = { id: string; at: string; written?: string; body: string; type?: NoteType; recordId: string | null; contactId: string; draft?: string | null; pinned?: boolean };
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

// Pinning a note to the top of the activity (from its ⋯ menu), or unpinning it.
export async function setNotePin(note: NoteRef, pinned: boolean) {
  await api(`${baseOf(note)}/${note.id}/pin`, { method: 'PUT', json: { pinned } });
}

// Editing a note: what's typed saves into the note as you go; clicking away finishes (with Undo). caretAt: where to
// put the cursor (characters in, from where the note was clicked).
export function NoteEdit({ note, caretAt, onDone }: { note: NoteRef; caretAt?: number | null; onDone: () => void }) {
  const contact = { id: note.contactId, name: '' };
  const rich = (t: string) => (/<[a-z]/i.test(t) ? t : plainToRich(t));
  const [original] = useState(() => rich(note.body));   // the note as it was when editing began (for Undo)
  const [wasEdited] = useState(() => (note.written && note.at !== note.written ? note.at : null));   // its edit time then (Undo puts it back)
  const [f, setF] = useState<NoteFields>(() => ({ person: contact, recs: [], rec: note.recordId ?? PERSON, body: rich(note.draft ?? note.body), type: note.type ?? 'note' }));
  const { saver, ids } = useNoteSaver(f, { start: { base: baseOf(note), noteId: note.id }, edit: true, original: rich(note.body) });
  const words = hasWords(f.body);
  const box = useNoteBox(note.contactId, 'edit', f, words, saver, ids);
  const refresh = useRefresh();
  const wrap = useRef<HTMLDivElement>(null);
  const finished = useRef(false);
  // Its @ tags show in the card's header (taking one off asks first), the words in the box.
  const t = tagged(f.body, (fn) => setF((o) => ({ ...o, body: fn(o.body) })));
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { setSlot(wrap.current?.closest('.pf-ev')?.querySelector<HTMLElement>('.pf-tags') ?? null); }, []);
  // Saving shows in the card's header, where its time is ("Auto-Saved 3:42 pm", in green).
  const [timeSlot, setTimeSlot] = useState<HTMLElement | null>(null);
  // Its highlighter panel goes in the row under the labels (kept open since the note was opened, so nothing moves).
  const [toolSlot, setToolSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { setToolSlot(wrap.current?.closest('.pf-ev')?.querySelector<HTMLElement>('.pf-toolrow') ?? null); }, []);
  useLayoutEffect(() => { setTimeSlot(wrap.current?.closest('.pf-ev')?.querySelector<HTMLElement>('.pf-savedslot') ?? null); }, []);
  const untag = (x: Parameters<typeof t.remove>[0]) => { t.remove(x); requestAnimationFrame(() => wrap.current?.querySelector<HTMLElement>('.note-rich')?.focus({ preventScroll: true })); };
  // The cursor goes where the note was clicked (after the box has put it at the end).
  useLayoutEffect(() => {
    const ed = wrap.current?.querySelector<HTMLElement>('.note-rich');
    if (ed && caretAt != null) { ed.focus({ preventScroll: true }); placeCaret(ed, caretAt); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const changed = f.body !== original;
  // Clicking away: the edit is already saved into the note as you type (no Save button). If its @ opportunity tag
  // changed (added, removed or swapped), the note moves there now, keeping its date. Undo puts the note back as it was.
  const away = async (e: React.FocusEvent) => {
    if (finished.current || (e.relatedTarget && wrap.current?.contains(e.relatedTarget as Node))) return;
    if (leftWindow(e)) return;   // another tab or app: still editing (what's typed is already saving)
    if ((e.relatedTarget as HTMLElement | null)?.closest?.('.toast, .pf-dialog, .lk-ask, .lk-bubble')) return;   // (the add-a-link box isn't away)
    // (Its own card, such as its label to change the type, isn't clicking away.)
    const card = wrap.current?.closest('.pf-ev');
    if (card && e.relatedTarget && card.contains(e.relatedTarget as Node)) return;
    finished.current = true;
    if (!words) { box.close(); onDone(); if (changed) toast('A note needs some words, so it’s kept as it was. To remove it, use Delete.'); return; }
    try { await saver.flush(); } catch { /* kept on this device too, and offered again */ }
    const to = whereOf(f.body), from = note.recordId ?? PERSON;
    let at = { base: baseOf(note), id: note.id };
    if (to !== from) {
      try {
        const base = to === PERSON ? `/api/contacts/${note.contactId}/notes` : `/api/pipeline/${to}/activity`;
        const made = await api<{ id: string }>(base, { method: 'POST', json: { body: f.body, type: note.type ?? 'note', at: note.at } });
        await api(`${baseOf(note)}/${note.id}`, { method: 'DELETE' });
        at = { base, id: made.id };
      } catch { toast('Couldn’t move the note to that opportunity. Its text is saved.'); }
    }
    box.close(); refresh(); onDone();
    if (changed && at.base === baseOf(note)) toast('Note updated', () => { void api(`${at.base}/${at.id}`, { method: 'PATCH', json: { body: original, editedAt: wasEdited } }).then(refresh, () => toast('Couldn’t undo. Try again.')); });
  };
  const st = saver.status;
  const status = st.state === 'error' ? st.why : st.state === 'saving' ? 'Saving…' : st.state === 'saved' && st.at ? `Auto-Saved ${clock(st.at)}` : '';
  return (
    <div ref={wrap} className="note-edit" onClick={(e) => e.stopPropagation()} onBlur={(e) => void away(e)}>
      {slot && createPortal(<NoteTags tags={t.tags} onRemove={untag} />, slot)}
      <RichBox className="note-rich inline" tools toolsIn={toolSlot} autoFocus images={note.contactId} mentions={{ onPick: t.add }} value={t.rest} label="Edit note" placeholder="What was said, what’s next (@ to tag)" onChange={t.write} />
      {timeSlot && createPortal(<span className={'pf-saved' + (st.state === 'error' ? ' error' : st.state === 'saving' ? ' saving' : '')} role="status" aria-live="polite">{status}</span>, timeSlot)}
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
