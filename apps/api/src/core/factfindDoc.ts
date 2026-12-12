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
// Adds a page of notes to what's stored: under the Call Notes of a new Fact Find, or after an old page.
export const addNotes = (stored: string, more: { html: string; from: string }[]) => {
  const p = parseStored(stored);
  if (!p.doc) return sanitizeNotes(join(p.html, more));
  const call = p.doc.vals['call.text'] ?? '';
  return storeDoc({ ...p.doc, vals: { ...p.doc.vals, 'call.text': sanitizeNotes(join(call, more)) } });
};
// What a Fact Find holds as notes only: its Call Notes and the old page it came from (used when another
// person's copy is added to an opportunity's Fact Find, where their answers can't simply be laid over).
export const notesOf = (stored: string) => {
  const p = parseStored(stored);
  return p.doc ? [p.doc.vals['call.text'] ?? '', p.doc.legacy ?? ''].filter((x) => x.trim()).join('') : p.html;
};

// "Make primary" on an opportunity: the Fact Find puts the new primary first. Each applicant has a place
// (0 the primary, 1 the spouse, 2 onwards anyone added) and their income answers are kept by place, so the
// two swap places: the new primary's income moves to 0, the old primary's moves to where the new one was,
// and the old primary's name goes in that box (linked, and on the opportunity). Title ownership follows.
export type Who = { id: string; name: string };
export function swapPrimary(vals: Record<string, string>, to: Who, from: Who, recordId: string): Record<string, string> {
  const v = { ...vals };
  const same = (k: string) => v[k + '#id'] === to.id || (!!v[k]?.trim() && v[k].trim().toLowerCase() === to.name.trim().toLowerCase());
  const n = Number(v['app.more#'] ?? '0');
  let slot = same('app.p_name') ? 1 : -1;
  for (let i = 0; slot < 0 && i < n; i++) if (same(`app.more.${i}.name`)) slot = 2 + i;
  if (slot < 0) { slot = 2 + n; v['app.more#'] = String(n + 1); }   // not named in the Fact Find yet: the old primary is added under More applicants
  const box = slot === 1 ? { name: 'app.p_name', mobile: 'app.p_mobile', email: 'app.p_email' }
    : { name: `app.more.${slot - 2}.name`, mobile: `app.more.${slot - 2}.mobile`, email: `app.more.${slot - 2}.email` };
  // Income, relationship, household, citizenship, their note and dependants: places 0 and `slot` trade answers.
  const swap = (n: number) => (n === 0 ? slot : n === slot ? 0 : n);
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) {
    const m = k.match(/^emp\.(\d+)\.(.*)$/), r = k.match(/^app\.(rs|hh|pn|pnopen|dp|cit|citl|citopen)\.(\d+)$/);
    if (m) out[`emp.${swap(Number(m[1]))}.${m[2]}`] = val;
    else if (r) out[`app.${r[1]}.${swap(Number(r[2]))}`] = val;
    else if (/^app\.kids\.\d+\.of$/.test(k)) out[k] = String(swap(Number(val)));   // whose dependant it is
    else out[k] = val;
  }
  // "Married to the applicant in place 1" points at the person, wherever they now are.
  for (const [k, val] of Object.entries(out)) { const p = k.startsWith('app.rs.') ? val.match(/^(.*):(\d+)$/) : null; if (p) out[k] = `${p[1]}:${swap(Number(p[2]))}`; }
  // Title ownership is saved by place ("a0" = 100% the primary): those follow the people too.
  for (const [k, val] of Object.entries(out)) if (/^(prop|asset)\.list\.\d+\.title$/.test(k)) out[k] = val === 'a0' ? `a${slot}` : val === `a${slot}` ? 'a0' : val;
  // The old primary goes in the new primary's box. Their mobile and email are on their contact, so the box's are cleared.
  for (const k of Object.keys(out)) if (k === box.name || k.startsWith(box.name + '#') || k === box.mobile || k === box.email) delete out[k];
  if (slot === 1) delete out['app.p#off'];   // the spouse place is shown again (it holds the old primary now)
  Object.assign(out, { [box.name]: from.name, [box.name + '#ok']: from.name, [box.name + '#id']: from.id, [box.name + '#co']: recordId });
  return out;
}
