import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type { NoteType } from '../noteDrafts';
import { toast } from '../toast';
import { RichBox } from './RichBox';
import { PERSON, TypeChips, hasWords, plainToRich, useNoteSaver } from './NoteForm';
import { clock } from '../draft';
import { useNoteBox } from '../noteBackup';
import type { NoteFields } from '../noteDrafts';

// Editing and deleting a note in the activity. Click a note first: then Edit and
// Delete show. Delete asks first, then sends it to Recently deleted (30 days), with Undo.
export type NoteRef = { id: string; body: string; type?: NoteType; recordId: string | null; contactId: string };
const baseOf = (n: NoteRef) => (n.recordId ? `/api/pipeline/${n.recordId}/activity` : `/api/contacts/${n.contactId}/notes`);
const binOf = (n: NoteRef) => (n.recordId ? '/api/pipeline/note-bin' : '/api/contacts/note-bin');
const useRefresh = () => {
  const qc = useQueryClient();
  return () => { for (const k of [['activity'], ['record'], ['cnotes'], ['bin']]) qc.invalidateQueries({ queryKey: k }); };
};

// Editing auto-saves as you type, like a new note. Leaving mid-edit saves it too.
export function NoteEdit({ note, onDone }: { note: NoteRef; onDone: () => void }) {
  const contact = { id: note.contactId, name: '' };
  const [f, setF] = useState<NoteFields>(() => ({ person: contact, recs: [], rec: note.recordId ?? PERSON, body: /<[a-z]/i.test(note.body) ? note.body : plainToRich(note.body), type: note.type ?? 'note' }));
  const { saver, ids } = useNoteSaver(f, { start: { base: baseOf(note), noteId: note.id }, edit: true });
  const words = hasWords(f.body);
  const box = useNoteBox(note.contactId, 'edit', f, words, saver, ids);
  const done = async () => {
    if (!words) { toast('A note needs some words. To remove it, use Delete.'); return; }
    try { await saver.flush(); } catch { return; }
    if (!saver.saved.current) return;
    box.close(); onDone();
  };
  const st = saver.status;
  const status = st.state === 'error' ? st.why : st.state === 'saving' ? 'Saving…' : st.state === 'saved' ? `Auto-saved${st.at ? ' ' + clock(st.at) : ''}` : !words ? 'A note needs some words' : 'Auto-saves as you type';
  return (
    <div className="note-edit" onClick={(e) => e.stopPropagation()}>
      <TypeChips value={f.type} onChange={(type) => setF((o) => ({ ...o, type }))} />
      <RichBox className="note-rich" big autoFocus images={note.recordId ? null : note.contactId} noImages="Pictures can only go in notes on the person (not an opportunity), for now." value={f.body} label="Edit note" placeholder="What was said, what’s next" onChange={(body) => setF((o) => ({ ...o, body }))} />
      <div className="note-foot">
        <span className={'note-status' + (st.state === 'error' ? ' error' : st.state === 'saved' ? ' saved' : '')} role="status" aria-live="polite">{status}</span>
        <span className="spacer" />
        <button type="button" className="btn sm primary" onClick={() => void done()}>Done</button>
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
