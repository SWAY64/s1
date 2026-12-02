import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useAutoSave } from '../draft';
import { cleanHtml } from '../notes';
import type { NoteFields, NoteType } from '../noteDrafts';

// What a note, call, SMS or email note needs, shared by the note box on a
// contact's page and the + menu's Note panel.
export const PERSON = 'person';   // "Save to": just the person, not one of their opportunities
export const NOTE_TYPES: [NoteType, string][] = [['note', 'Note'], ['call', 'Call'], ['sms', 'SMS'], ['email', 'Email']];
export const typeName = (t?: string) => NOTE_TYPES.find(([k]) => k === t)?.[1] ?? 'Note';

// Rich text with any words in it (an empty bullet isn't a note).
const inert = (html: string) => new DOMParser().parseFromString(html, 'text/html').body;   // parsed inert: nothing in it runs
// (A pasted image counts: a note can be just a picture.)
export const hasWords = (html: string) => { const b = inert(html); return !!b.textContent?.trim() || !!b.querySelector('img[data-s1-img]'); };
export const textOf = (html: string) => (/<[a-z]/i.test(html) ? inert(html).textContent ?? '' : html);
// Plain text (an Auto-Fill message) as rich text lines.
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const plainToRich = (s: string) => s.split(/\n{2,}/).map((p) => `<p>${p.split('\n').map(esc).join('<br>')}</p>`).join('');

// A note as shown in the activity: older notes are plain text, newer ones rich text (cleaned again here).
export function NoteText({ body, className }: { body: string; className: string }) {
  return /<[a-z]/i.test(body)
    ? <div className={className + ' rich'} dangerouslySetInnerHTML={{ __html: cleanHtml(body) }} />
    : <p className={className}>{body}</p>;
}

export function TypeChips({ value, onChange }: { value: NoteType; onChange: (t: NoteType) => void }) {
  return (
    <span className="note-types" role="radiogroup" aria-label="What it was">
      {NOTE_TYPES.map(([k, l]) => (
        <button key={k} type="button" role="radio" aria-checked={value === k} className={'seg' + (value === k ? ' on' : '')} onClick={() => onChange(k)}>{l}</button>
      ))}
    </span>
  );
}

// Saves the note as you type once there's someone and some words; every change after that
// saves into the same note. Moving it (another opportunity, someone else) or emptying it
// takes it off where it was.
export type Ids = { base: string; noteId: string };
const baseOf = (f: NoteFields) => (f.rec === PERSON ? `/api/contacts/${f.person!.id}/notes` : `/api/pipeline/${f.rec}/activity`);
// edit: an existing note being changed. It stays where it is, and emptying it doesn't remove it.
export function useNoteSaver(f: NoteFields, opts: { start?: Ids | null; edit?: boolean } = {}) {
  const qc = useQueryClient();
  const ids = useRef<Ids | null>(opts.start ?? null);
  const [saved, setSaved] = useState(!!opts.start);
  const setIds = (x: Ids | null) => { ids.current = x; setSaved(!!x); };
  const refresh = () => { for (const k of [['activity'], ['record'], ['cnotes']]) qc.invalidateQueries({ queryKey: k }); };
  const saver = useAutoSave([f.person?.id, f.rec, f.body, f.type], async () => {
    const body = hasWords(f.body) ? f.body : '';
    const base = f.person && f.rec ? baseOf(f) : '';
    const was = ids.current;
    if (opts.edit) {
      if (!was || !body) return 'draft';
      await api(`${was.base}/${was.noteId}`, { method: 'PATCH', json: { body, type: f.type } });
      refresh();
      return 'saved';
    }
    if (was && (was.base !== base || !body)) {
      await api(`${was.base}/${was.noteId}`, { method: 'DELETE' });
      setIds(null); refresh();
    }
    if (!base || !body) return 'draft';
    const now = ids.current;
    if (now) await api(`${base}/${now.noteId}`, { method: 'PATCH', json: { body, type: f.type } });
    else setIds({ base, noteId: (await api<{ id: string }>(base, { method: 'POST', json: { body, type: f.type } })).id });
    refresh();
    return 'saved';
  });
  // Take the saved note off again (Discard); gives back a way to put it back (Undo).
  const remove = async (): Promise<(() => Promise<void>) | null> => {
    const was = ids.current;
    if (!was) return null;
    await api(`${was.base}/${was.noteId}`, { method: 'DELETE' });
    setIds(null); refresh();
    const body = f.body, type = f.type;
    return async () => { await api(was.base, { method: 'POST', json: { body, type } }); refresh(); };
  };
  return { saver, saved, remove, ids };
}
