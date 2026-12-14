import { useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useAutoSave } from '../draft';
import { cleanHtml, recOf, splitTags, withTags, type NoteTag } from '../notes';
import { ConfirmX } from './ConfirmX';
import type { NoteFields, NoteType } from '../noteDrafts';

// What a note, call, SMS or email note needs, shared by the note box on a
// contact's page and the + menu's Note panel.
export const PERSON = 'person';   // where a note is saved: just the person, not one of their opportunities
// Where a note goes: the opportunity its first @ opportunity tag names, or else just the person.
export const whereOf = (body: string) => recOf(body) ?? PERSON;
export const NOTE_TYPES: [NoteType, string][] = [['note', 'Note'], ['call', 'Call'], ['meeting', 'Meeting'], ['sms', 'SMS'], ['email', 'Email']];
export const typeName = (t?: string) => (t === 'booked' ? 'Meeting Booked' : NOTE_TYPES.find(([k]) => k === t)?.[1] ?? 'Note');

// Rich text with any words in it (an empty bullet isn't a note).
const inert = (html: string) => new DOMParser().parseFromString(html, 'text/html').body;   // parsed inert: nothing in it runs
// (A pasted image counts: a note can be just a picture.)
// (@ tags alone aren't words: a note that's only its opportunity tag so far isn't saved yet.)
export const hasWords = (html: string) => { const b = inert(html); b.querySelectorAll('[data-s1-at]').forEach((x) => x.remove()); return !!b.textContent?.replace(/\u00a0/g, ' ').trim() || !!b.querySelector('img[data-s1-img]'); };
export const textOf = (html: string) => (/<[a-z]/i.test(html) ? inert(html).textContent ?? '' : html);
// Plain text (an Auto-Fill message) as rich text lines.
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const plainToRich = (s: string) => s.split(/\n{2,}/).map((p) => `<p>${p.split('\n').map(esc).join('<br>')}</p>`).join('');

// A note as shown in the activity: older notes are plain text, newer ones rich text (cleaned again here).
// A note's text. When it's cut short (a closed note), it's marked "clipped", so its card can fade it out softly.
export function NoteText({ body, className }: { body: string; className: string }) {
  const el = useRef<HTMLElement | null>(null);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const d = el.current;
    if (!d) return;
    const look = () => setClipped(d.scrollHeight > d.clientHeight + 1);
    look();
    const ro = new ResizeObserver(look); ro.observe(d);
    return () => ro.disconnect();
  }, [body, className]);
  const cls = className + (clipped ? ' clipped' : '');
  return /<[a-z]/i.test(body)
    ? <div ref={(n) => { el.current = n; }} className={cls + ' rich'} dangerouslySetInnerHTML={{ __html: cleanHtml(body) }} />
    : <p ref={(n) => { el.current = n; }} className={cls}>{body}</p>;
}

// A note's @ tags, shown in its header. In a note being written each has a × that asks first ("Remove tag"):
// taking off the opportunity tag moves the note onto just the person.
export function NoteTags({ tags, onRemove }: { tags: NoteTag[]; onRemove?: (t: NoteTag) => void }) {
  if (!tags.length) return null;
  return (
    <span className="note-tags">
      {tags.map((t) => (
        <span key={t.kind + t.id} className={'at note-tag' + (onRemove ? ' x' : '')}>@{t.label}
          {onRemove && <ConfirmX className="note-tagx" label={`Remove the tag @${t.label}`} confirm="Remove tag" onConfirm={() => onRemove(t)} />}
        </span>
      ))}
    </span>
  );
}
// A note body as its tags (for the header) and its words (for the text box), with ways to change either.
export function tagged(body: string, set: (fn: (b: string) => string) => void) {
  const { tags, rest } = splitTags(body);
  const same = (a: NoteTag, b: NoteTag) => a.kind === b.kind && a.id === b.id;
  return {
    tags, rest,
    write: (r: string) => set((b) => withTags(splitTags(b).tags, r)),
    add: (t: NoteTag) => set((b) => { const x = splitTags(b); return x.tags.some((y) => same(y, t)) ? b : withTags([...x.tags, t], x.rest); }),
    remove: (t: NoteTag) => set((b) => { const x = splitTags(b); return withTags(x.tags.filter((y) => !same(y, t)), x.rest); }),
  };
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
const baseOf = (f: NoteFields) => { const rec = whereOf(f.body); return rec === PERSON ? `/api/contacts/${f.person!.id}/notes` : `/api/pipeline/${rec}/activity`; };
// edit: an existing note being changed. It stays where it is, and emptying it doesn't remove it.
// edit: editing a saved note: what's typed is kept as its draft (original: the note's own text, when the draft
// matches it again there's no draft), and Save (in NoteEdit) makes it the note.
export function useNoteSaver(f: NoteFields, opts: { start?: Ids | null; edit?: boolean; original?: string } = {}) {
  const qc = useQueryClient();
  const ids = useRef<Ids | null>(opts.start ?? null);
  const last = useRef(opts.original ?? '');   // editing: the text last saved into the note
  const [saved, setSaved] = useState(!!opts.start);
  const setIds = (x: Ids | null) => { ids.current = x; setSaved(!!x); };
  const refresh = () => { for (const k of [['activity'], ['record'], ['cnotes']]) qc.invalidateQueries({ queryKey: k }); };
  const saver = useAutoSave([f.person?.id, f.rec, f.body, f.type], async () => {
    const body = hasWords(f.body) ? f.body : '';
    const base = f.person ? baseOf(f) : '';
    const was = ids.current;
    if (opts.edit) {
      // Editing a saved note: the text saves straight into it (an empty note isn't saved; clicking away says so).
      if (!was || !body || body === last.current) return 'draft';   // (nothing changed: nothing to save)
      await api(`${was.base}/${was.noteId}`, { method: 'PATCH', json: { body } });
      last.current = body;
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
