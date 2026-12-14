import { useSyncExternalStore } from 'react';
import type { Picked } from './components/PersonPicker';

// Notes started from the + menu before anyone is chosen. They're kept on this
// device only (nothing reaches S1 until someone is picked), listed under Note
// in the + menu, and each opens again from there. Once a note is saved to
// someone it leaves this list: from then on it's a real note in S1.
export type NoteType = 'note' | 'call' | 'meeting' | 'booked' | 'sms' | 'email';   // booked: saved by the Meeting pop-up, not offered to pick
export type NoteFields = { person: Picked | null; recs: { id: string; where: string }[]; rec: string; body: string; type: NoteType };
export type NoteDraft = { id: string; f: NoteFields; at: number };

const KEY = 's1.notes.drafts';
const OLD = 's1.draft.note';   // the single draft the panel kept before
const read = (): NoteDraft[] => {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]') as NoteDraft[];
    // Bring over a draft from before (unsaved, with words in it) once.
    const old = JSON.parse(localStorage.getItem(OLD) ?? 'null') as { f: Omit<NoteFields, 'type'>; ids: unknown } | null;
    if (old) {
      localStorage.removeItem(OLD);
      if (!old.ids && old.f?.body?.trim()) {
        list.unshift({ id: crypto.randomUUID(), f: { ...old.f, type: 'note' }, at: Date.now() });
        localStorage.setItem(KEY, JSON.stringify(list));
      }
    }
    return list;
  } catch { return []; }
};
let drafts = read();
const subs = new Set<() => void>();
const write = (next: NoteDraft[]) => {
  drafts = next;
  try { if (next.length) localStorage.setItem(KEY, JSON.stringify(next)); else localStorage.removeItem(KEY); } catch { /* kept for this visit only */ }
  subs.forEach((f) => f());
};
export const getNoteDraft = (id: string) => drafts.find((d) => d.id === id) ?? null;
export function putNoteDraft(id: string, f: NoteFields) {
  const d = { id, f, at: Date.now() };
  write(drafts.some((x) => x.id === id) ? drafts.map((x) => (x.id === id ? d : x)) : [d, ...drafts]);
}
export const dropNoteDraft = (id: string) => { if (drafts.some((x) => x.id === id)) write(drafts.filter((x) => x.id !== id)); };
export const useNoteDrafts = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => drafts);

// The note's first words, for the + menu.
export function draftTitle(d: NoteDraft): string {
  const words = (new DOMParser().parseFromString(d.f.body, 'text/html').body.textContent ?? '')   // parsed inert: nothing in it runs.replace(/\s+/g, ' ').trim();
  return words ? (words.length > 34 ? words.slice(0, 34).trimEnd() + '…' : words) : 'Empty note';
}
