import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type { NoteType } from '../noteDrafts';
import { toast } from '../toast';
import { RichBox } from './RichBox';
import { TypeChips, hasWords, plainToRich } from './NoteForm';

// Editing and deleting a note in the activity. Click a note first: then Edit and
// Delete show. Delete asks first, then sends it to Recently deleted (30 days), with Undo.
export type NoteRef = { id: string; body: string; type?: NoteType; recordId: string | null; contactId: string };
const baseOf = (n: NoteRef) => (n.recordId ? `/api/pipeline/${n.recordId}/activity` : `/api/contacts/${n.contactId}/notes`);
const binOf = (n: NoteRef) => (n.recordId ? '/api/pipeline/note-bin' : '/api/contacts/note-bin');
const useRefresh = () => {
  const qc = useQueryClient();
  return () => { for (const k of [['activity'], ['record'], ['cnotes'], ['bin']]) qc.invalidateQueries({ queryKey: k }); };
};

export function NoteEdit({ note, onDone }: { note: NoteRef; onDone: () => void }) {
  const refresh = useRefresh();
  const [body, setBody] = useState(() => (/<[a-z]/i.test(note.body) ? note.body : plainToRich(note.body)));
  const [type, setType] = useState<NoteType>(note.type ?? 'note');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!hasWords(body)) { toast('A note needs some words. To remove it, use Delete.'); return; }
    setBusy(true);
    try { await api(`${baseOf(note)}/${note.id}`, { method: 'PATCH', json: { body, type } }); refresh(); onDone(); }
    catch { toast('Couldn’t save that. Check your connection and try again.'); setBusy(false); }
  };
  return (
    <div className="note-edit" onClick={(e) => e.stopPropagation()}>
      <TypeChips value={type} onChange={setType} />
      <RichBox className="note-rich" big autoFocus value={body} label="Edit note" placeholder="What was said, what’s next" onChange={setBody} />
      <div className="note-foot">
        <span className="spacer" />
        <button type="button" className="btn sm" onClick={onDone}>Cancel</button>
        <button type="button" className="btn sm primary" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button>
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
