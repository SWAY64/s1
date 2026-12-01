import { useEffect, useRef } from 'react';
import type { NoteFields, NoteType } from './noteDrafts';
import type { Ids } from './components/NoteForm';

// A copy, on this device, of the note you're writing or editing on a contact's
// page, kept until you press Done (or Discard / Cancel). The note also saves to
// S1 as you type; this copy covers closing the tab or losing the connection
// before the last words reached S1. Coming back to the contact opens it again.
export type NoteBackup = { kind: 'new' | 'edit'; ids: Ids | null; rec: string; body: string; type: NoteType; at: number };
const KEY = (contactId: string) => `s1.notebox.${contactId}`;
export function getNoteBackup(contactId: string): NoteBackup | null {
  try { return JSON.parse(localStorage.getItem(KEY(contactId)) ?? 'null'); } catch { return null; }
}
export const dropNoteBackup = (contactId: string) => { try { localStorage.removeItem(KEY(contactId)); } catch { /* fine */ } };

// Keeps the copy up to date, and when the box goes away (leaving the page, Back,
// another contact) saves the last words to S1 first; the copy is only cleared
// once S1 has them.
export function useNoteBox(contactId: string, kind: 'new' | 'edit', f: NoteFields, words: boolean, saver: { flush: () => Promise<void>; saved: React.MutableRefObject<boolean> }, ids: React.MutableRefObject<Ids | null>) {
  const closed = useRef(false);   // Done, Discard or Cancel: nothing left to keep
  useEffect(() => {
    if (closed.current) return;
    try {
      if (words) localStorage.setItem(KEY(contactId), JSON.stringify({ kind, ids: ids.current, rec: f.rec, body: f.body, type: f.type, at: Date.now() } satisfies NoteBackup));
      else if (kind === 'new' && !ids.current) dropNoteBackup(contactId);
    } catch { /* this device won't keep a copy */ }
  });
  const latest = useRef({ flush: saver.flush, words }); latest.current = { flush: saver.flush, words };
  useEffect(() => () => {
    if (closed.current || !latest.current.words) return;
    latest.current.flush().then(() => { if (saver.saved.current) dropNoteBackup(contactId); }, () => { /* the copy stays; it opens again next time */ });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => { closed.current = true; dropNoteBackup(contactId); };
  return { close };
}
