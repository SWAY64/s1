import { z } from 'zod';
import { sanitizeNotes } from './sanitize.js';

// The Fact Find document itself, shared by Contacts (the person's own Fact Find, from before it moved)
// and Pipeline (one per opportunity, the one in use now). Pure functions only: no database here.

const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
// Two documents become one: what's there first, then the rest under a heading saying where it came from.
const join = (first: string, more: { html: string; from: string }[]) =>
  [first, ...more.filter((m) => m.html.trim()).map((m) => (first.trim() || more.length > 1 ? `<p><b>${esc(m.from)}</b></p>` : '') + m.html)].filter((x) => x.trim()).join('');

// The new Fact Find is stored as its answers (one value per question, "income.0.base" and so on), plus
// the old page it was made from (legacy), kept so nothing typed before is ever lost. Old ones are one
// rich text page. Both are encrypted the same way. Answers that hold formatting (notes) are cleaned
// like any other notes; plain answers are stored as typed.
export const FfDoc = z.object({
  ff: z.literal(2),
  vals: z.record(z.string().min(1).max(120), z.string().max(60_000)).refine((o) => Object.keys(o).length <= 3000, 'too many answers'),
  legacy: z.string().max(400_000).optional(),
}).strict();
export type FfDoc = z.infer<typeof FfDoc>;
const RICH = /<[a-z!/]/i;   // looks like formatting (a tag), not just a "<" typed in a sentence
export function cleanDoc(d: FfDoc): FfDoc {
  const vals: Record<string, string> = {};
  for (const [k, val] of Object.entries(d.vals)) vals[k] = RICH.test(val) ? sanitizeNotes(val) : val;
  return { ff: 2, vals, ...(d.legacy ? { legacy: sanitizeNotes(d.legacy) } : {}) };
}
// What's stored, read back: the new kind or an old page.
export const parseStored = (text: string): { doc: FfDoc | null; html: string } => {
  if (text.startsWith('{"ff":2')) { try { return { doc: cleanDoc(FfDoc.parse(JSON.parse(text))), html: '' }; } catch { /* not a valid document: treat as a page */ } }
  return { doc: null, html: text };
};
export const storeDoc = (d: FfDoc) => JSON.stringify(cleanDoc(d));
// Anything stored again from elsewhere (a backup being restored): a document stays one, a page is cleaned as notes.
export const cleanStored = (text: string) => { const p = parseStored(text); return p.doc ? storeDoc(p.doc) : sanitizeNotes(p.html); };
// Has anything been filled in? Not counted: the page's own bookkeeping (keys with #), the notes box's headings and
// empty bullets, people's names that come from a linked contact, and, until something has been changed by hand
// ('#saved'), what it starts with: the opportunity's Objective and Timeframe, and linked applicants' relationships.
const hasText = (html: string) => /<img/i.test(html) || !!html.replace(/<b>\s*(Deal Summary|Goals (&amp;|&) Objectives|Call Notes|Objective|Timeframe|Property)\s*<\/b>/gi, '').replace(/<[^>]*>|&nbsp;|\s/g, '');
const STARTS = /^(deal\.(obj|when)|app\.(status|joint|more\.\d+\.rel))$/;
export const isFilled = (stored: string) => {
  const p = parseStored(stored);
  if (!p.doc) return hasText(p.html);
  const v = p.doc.vals;
  return Object.entries(v).some(([k, x]) => !k.includes('#') && !v[`${k}#id`] && (!!v['#saved'] || !STARTS.test(k)) && hasText(x));
};
// The notes box of a Fact Find: the Summary box ('deal.text') once it has been written in; it starts from the Call
// Notes ('call.text'), which is the box until then (Dec 2026).
const notesKey = (vals: Record<string, string>) => (vals['deal.text'] ? 'deal.text' : 'call.text');
// Adds a page of notes to what's stored: at the end of a Fact Find's notes box, or after an old page.
export const addNotes = (stored: string, more: { html: string; from: string }[]) => {
  const p = parseStored(stored);
  if (!p.doc) return sanitizeNotes(join(p.html, more));
  const k = notesKey(p.doc.vals);
  return storeDoc({ ...p.doc, vals: { ...p.doc.vals, [k]: sanitizeNotes(join(p.doc.vals[k] ?? '', more)) } });
};
// What a Fact Find holds as notes only: its notes box and the old page it came from (used when another
// person's copy is added to an opportunity's Fact Find, where their answers can't simply be laid over).
export const notesOf = (stored: string) => {
  const p = parseStored(stored);
  return p.doc ? [p.doc.vals[notesKey(p.doc.vals)] ?? '', p.doc.legacy ?? ''].filter((x) => x.trim()).join('') : p.html;
};
