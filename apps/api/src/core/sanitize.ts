import { z } from 'zod';

// Makes note text safe to store and show again. Notes are rich text typed (or
// pasted) into the Initial Call page, so they arrive as HTML. Only plain
// formatting is kept: paragraphs, bold, italic, underline, strikethrough, lists, headings, tables
// and the yellow highlight, plus @ tags, S1's own pictures (by id) and links. Every other attribute is removed,
// so nothing that can run or load survives: no scripts, handlers, outside images or frames. A link keeps only
// its address, and only an https, http or mailto one (written out again by the URL parser, quotes encoded).
const KEEP = new Set(['p', 'div', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'ul', 'ol', 'li', 'h2', 'h3', 'h4']);
// Strikethrough arrives as <s>, <strike> or <del> (the browser's own ⌘⇧X writes <strike>); it's kept as <s>.
const STRIKE = new Set(['strike', 'del']);
export const HIGHLIGHT_OPEN = '<span style="background-color: rgb(255, 242, 122);">';
// The colours a note may carry: four highlighters (yellow, orange, blue, green) and five pens (dark green, wine,
// blue, black, grey). Anything else is dropped. Kept in step with HIGHLIGHTS and PENS in the web app's notes.ts.
export const HIGHLIGHTS = ['rgb(255, 242, 122)', 'rgb(255, 213, 153)', 'rgb(189, 222, 255)', 'rgb(196, 238, 186)'];
export const PENS = ['rgb(22, 101, 52)', 'rgb(127, 29, 53)', 'rgb(29, 78, 216)', 'rgb(17, 17, 17)', 'rgb(107, 114, 128)'];
const norm = (c: string) => c.trim().toLowerCase().replace(/\s+/g, '').replace(/^#fff27a$/, 'rgb(255,242,122)');
const pick = (list: string[], c: string | undefined) => (c ? list.find((x) => norm(x) === norm(c)) : undefined);
// A span's style, kept only as an allowed highlight and/or pen colour (always written the same way).
const colours = (style: string) => {
  const bg = pick(HIGHLIGHTS, /background(?:-color)?\s*:\s*([^;]+)/i.exec(style)?.[1]);
  const fg = pick(PENS, /(?:^|;)\s*color\s*:\s*([^;]+)/i.exec(style)?.[1]);
  return [bg && `background-color: ${bg};`, fg && `color: ${fg};`].filter(Boolean).join(' ');
};
const text = (t: string) => t.replace(/</g, '&lt;');
// Tables keep their rows and cells. A cell keeps its fill, text colour, text size (8 to 48px) and alignment, plus
// how many columns or rows it spans; words in a table keep any colour and size. Nothing else in a style survives,
// and every value is checked and written out again (kept in step with tableStyle in the web app's notes.ts).
const TABLE: Record<string, string> = { table: 'table', thead: 'thead', tbody: 'tbody', tfoot: 'tbody', tr: 'tr', td: 'td', th: 'th' };
const rgb = (v: string | undefined) => {
  const m = /^\s*rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)\s*$/i.exec(v ?? '');
  return m && [m[1], m[2], m[3]].every((x) => Number(x) <= 255) ? `rgb(${Number(m[1])}, ${Number(m[2])}, ${Number(m[3])})` : null;
};
export function tableStyle(style: string, cell: boolean) {
  const d: Record<string, string> = {};
  for (const part of style.split(';')) { const i = part.indexOf(':'); if (i > 0) d[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim().toLowerCase(); }
  const bg = rgb(d['background-color'] ?? d.background), fg = rgb(d.color);
  const px = /^(\d{1,2})px$/.exec(d['font-size'] ?? '')?.[1], fs = px && Number(px) >= 8 && Number(px) <= 48 ? Number(px) : null;
  const al = cell && /^(center|right|justify)$/.test(d['text-align'] ?? '') ? d['text-align'] : null;
  return [bg && `background-color: ${bg};`, fg && `color: ${fg};`, fs && `font-size: ${fs}px;`, al && `text-align: ${al};`].filter(Boolean).join(' ');
}
const STYLE = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i;
const styleOf = (tag: string) => { const m = STYLE.exec(tag); return m?.[1] ?? m?.[2] ?? ''; };
const spanAttr = (tag: string, a: 'colspan' | 'rowspan') => {
  const n = Number(new RegExp(`\\b${a}\\s*=\\s*["']?(\\d{1,3})`, 'i').exec(tag)?.[1]);
  return n > 1 && n <= 50 ? ` ${a}="${n}"` : '';
};
// A pasted image is kept only as a reference to one of S1's own stored images (its id), never a web address:
// <img data-s1-img="…id…">. The page fills in where to load it from.
const IMG_ID = /\bdata-s1-img\s*=\s*["']?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})["'\s>/]/i;
export const imageIds = (html: string) => [...html.matchAll(/<img data-s1-img="([0-9a-f-]{36})"/g)].map((m) => m[1]);
// A picture resized in the note keeps its width (whole pixels, 40 to 1600); it's never wider than the note.
const IMG_W = /\bwidth\s*=\s*["']?(\d{2,4})\b/i;
const widthOf = (tag: string) => { const w = Number(IMG_W.exec(tag)?.[1]); return w >= 40 && w <= 1600 ? ` width="${w}"` : ''; };
// An @ tag: a contact (c:) or an opportunity (o:) by id, written <span data-s1-at="c:…id…">@Name</span>. Only a tag:
// it puts the note in that contact's (or that opportunity's people's) activity. Nobody is told.
const AT_ID = /\bdata-s1-at\s*=\s*["']?([co]):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})["'\s>/]/i;
export const mentionsIn = (html: string) => {
  const all = [...html.matchAll(/<span data-s1-at="([co]):([0-9a-f-]{36})">/g)];
  return { contacts: [...new Set(all.filter((m) => m[1] === 'c').map((m) => m[2]))], records: [...new Set(all.filter((m) => m[1] === 'o').map((m) => m[2]))] };
};

// A link's address, or null: https, http or mailto only (kept in step with linkHref in the web app's notes.ts).
const HREF = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
export function safeHref(tag: string): string | null {
  const m = HREF.exec(tag);
  const raw = (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim().replace(/&amp;/g, '&');
  if (!raw || raw.length > 2000) return null;
  try {
    const u = new URL(raw);
    if (!/^(https?|mailto):$/.test(u.protocol)) return null;
    return u.href.replace(/&/g, '&amp;').replace(/"/g, '%22').replace(/</g, '%3C').replace(/>/g, '%3E');
  } catch { return null; }
}

export function sanitizeNotes(html: string): string {
  // Things whose contents must go too, not just their tags.
  let s = html.replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<(script|style|iframe|object|embed|template|svg|math|noscript|title|textarea|select|head|xmp|plaintext)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
  const out: string[] = [];
  const spans: boolean[] = [];   // for each open span/mark: was it kept as a highlight?
  const links: boolean[] = [];   // for each open link: was it kept?
  let tables = 0;                // how many tables we're inside (words in a table keep any colour and size)
  let last = 0;
  for (const m of s.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g)) {
    out.push(text(s.slice(last, m.index)));
    last = m.index + m[0].length;
    const closing = m[1] === '/';
    const name = m[2].toLowerCase();
    if (name === 'span' || name === 'mark') {
      if (closing) { if (spans.pop()) out.push('</span>'); continue; }
      const at = name === 'span' ? AT_ID.exec(m[0] + ' ') : null;
      if (at) { spans.push(true); out.push(`<span data-s1-at="${at[1].toLowerCase()}:${at[2].toLowerCase()}">`); continue; }
      const kept = name === 'mark' ? `background-color: ${HIGHLIGHTS[0]};` : tables > 0 ? tableStyle(styleOf(m[0]), false) : colours(styleOf(m[0]));
      spans.push(!!kept);
      if (kept) out.push(`<span style="${kept}">`);
    } else if (name === 'a') {
      if (closing) { if (links.pop()) out.push('</a>'); continue; }
      const href = links.includes(true) ? null : safeHref(m[0]);   // never a link inside a link
      links.push(!!href);
      if (href) out.push(`<a href="${href}">`);
    } else if (name === 'img') {
      const ref = IMG_ID.exec(m[0] + ' ');
      if (!closing && ref) out.push(`<img data-s1-img="${ref[1].toLowerCase()}"${widthOf(m[0])}>`);
    } else if (TABLE[name]) {
      const t = TABLE[name];
      if (t === 'table') tables = Math.max(0, tables + (closing ? -1 : 1));
      if (closing) out.push(`</${t}>`);
      else if (t === 'td' || t === 'th') { const st = tableStyle(styleOf(m[0]), true); out.push(`<${t}${st ? ` style="${st}"` : ''}${spanAttr(m[0], 'colspan')}${spanAttr(m[0], 'rowspan')}>`); }
      else out.push(`<${t}>`);
    } else if (STRIKE.has(name)) {
      out.push(closing ? '</s>' : '<s>');
    } else if (KEEP.has(name)) {
      if (name === 'br') { if (!closing) out.push('<br>'); } else out.push(closing ? `</${name}>` : `<${name}>`);
    }
  }
  out.push(text(s.slice(last)));
  while (spans.length) if (spans.pop()) out.push('</span>');
  while (links.length) if (links.pop()) out.push('</a>');
  return out.join('');
}

// A draft edit of a note: the edited text (cleaned the same way), or null to throw the draft away.
export const DraftBody = z.object({ draft: z.string().trim().max(100000).transform(sanitizeNotes).nullable() }).strict();

// A note in the activity timeline (on a person or an opportunity): rich text, cleaned on
// every save, and a type saying what it was (a note, a call, an SMS or an email).
const NoteFields = {
  body: z.string().trim().min(1).max(100000).transform(sanitizeNotes)
    .refine((b) => b.replace(/<[^>]*>|&nbsp;/g, '').trim().length > 0 || imageIds(b).length > 0, 'empty'),   // words, or a pasted image
  type: z.enum(['note', 'call', 'meeting', 'booked', 'sms', 'email']).optional(),
};
// Just a note's type (re-categorising it from its label).
export const NoteType = z.object({ type: NoteFields.type.unwrap() }).strict();
// A new note. at: only when a note moves (its @ opportunity tag changed), so it keeps its place in the activity.
// (A timestamp as S1 hands it out, ISO or Postgres style; never later than now, which the insert also holds to.)
const STAMP = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)$/;
// Editing: editedAt only when Undo puts a note back where it was (its earlier edit time, or null for none).
export const NoteBody = z.object({ ...NoteFields, editedAt: z.string().regex(STAMP).nullable().optional() }).strict();
export const NewNoteBody = z.object({ ...NoteFields, at: z.string().regex(STAMP).refine((t) => !(Date.parse(t.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00')) > Date.now() + 60_000), 'future').optional() }).strict();

// The contact's Notes box: plain text (older notes) or rich text (formatting, lists). Rich text is cleaned
// like any other note; plain text is kept as typed. Two Notes joined (merging contacts, a new lead's note)
// stay plain when both are, and become rich text when either is.
export const RICH = /<[a-z!/]/i;
const escText = (t: string) => t.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
export const asRichNotes = (t: string) => (RICH.test(t) ? t : t.split('\n').map((l) => `<p>${escText(l) || '<br>'}</p>`).join(''));
export const cleanContactNotes = (t: string) => (RICH.test(t) ? sanitizeNotes(t) : t);
export const joinContactNotes = (a: string | null, b: string | null) => {
  const x = (a ?? '').trim(), y = (b ?? '').trim();
  if (!x || !y) return x || y || null;
  return RICH.test(x) || RICH.test(y) ? sanitizeNotes(asRichNotes(x) + asRichNotes(y)) : `${x}\n\n${y}`;
};
