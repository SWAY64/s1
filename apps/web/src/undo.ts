import { toast } from './toast';

// One list of things that can be undone, newest last. Ctrl+Z (⌘Z on a Mac)
// undoes the latest, when you're not typing in a box (there it undoes typing).
// Anything shown with an Undo button joins the list automatically.
type Entry = { id: number; label: string; undo: () => unknown };
const list: Entry[] = [];
let next = 1;

export function remember(label: string, undo: () => unknown): number {
  const id = next++;
  list.push({ id, label, undo });
  if (list.length > 30) list.shift();
  return id;
}
export const forget = (id: number) => { const i = list.findIndex((e) => e.id === id); if (i >= 0) list.splice(i, 1); };
// Whether this entry is still the newest (nothing joined the list after it, and it hasn't been undone).
export const isLatest = (id: number) => list.length > 0 && list[list.length - 1].id === id;

export async function undoLast() {
  const e = list.pop();
  if (!e) { toast('Nothing to undo'); return; }
  try { await e.undo(); toast(`Undone: ${e.label}`); }
  catch { toast('Couldn’t undo that. Check your connection and try again.'); }
}

const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z' && !typing(e.target)) { e.preventDefault(); void undoLast(); }
});

// For "set these fields" edits: what the fields were before, so they can be put back.
const snake = (k: string) => k.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());
export function before(fields: Record<string, unknown>, old: Record<string, unknown> | undefined) {
  if (!old) return null;
  const f: Record<string, unknown> = {}, l: Record<string, unknown> = {};
  for (const k of Object.keys(fields)) { const v = old[snake(k)] ?? null; f[k] = v; l[snake(k)] = v; }
  const what = Object.keys(fields).map((k) => snake(k).replace(/_label$/, ' label').replace(/_/g, ' ')).join(', ').replace('business', 'company').replace('email consent', 'OK to email').replace('in effi', 'In EFFI').replace('effi url', 'Effi link').replace('effi email', 'Effi Email');
  return { fields: f, local: l, what };
}
