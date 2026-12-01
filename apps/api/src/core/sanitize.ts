import { z } from 'zod';

// Makes note text safe to store and show again. Notes are rich text typed (or
// pasted) into the Initial Call page, so they arrive as HTML. Only plain
// formatting is kept: paragraphs, bold, italic, underline, lists, headings
// and the yellow highlight. Every attribute is removed, so nothing that can
// run, load or link can survive: no scripts, handlers, images, frames or URLs.
const KEEP = new Set(['p', 'div', 'br', 'b', 'strong', 'i', 'em', 'u', 'ul', 'ol', 'li', 'h2', 'h3', 'h4']);
const HIGHLIGHT = /background(?:-color)?\s*:\s*(?:rgb\(\s*255\s*,\s*242\s*,\s*122\s*\)|#fff27a)/i;
export const HIGHLIGHT_OPEN = '<span style="background-color: rgb(255, 242, 122);">';
const text = (t: string) => t.replace(/</g, '&lt;');

export function sanitizeNotes(html: string): string {
  // Things whose contents must go too, not just their tags.
  let s = html.replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<(script|style|iframe|object|embed|template|svg|math|noscript|title|textarea|select|head|xmp|plaintext)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
  const out: string[] = [];
  const spans: boolean[] = [];   // for each open span/mark: was it kept as a highlight?
  let last = 0;
  for (const m of s.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g)) {
    out.push(text(s.slice(last, m.index)));
    last = m.index + m[0].length;
    const closing = m[1] === '/';
    const name = m[2].toLowerCase();
    if (name === 'span' || name === 'mark') {
      if (closing) { if (spans.pop()) out.push('</span>'); continue; }
      const style = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[0]);
      const keep = name === 'mark' || HIGHLIGHT.test(style?.[1] ?? style?.[2] ?? '');
      spans.push(keep);
      if (keep) out.push(HIGHLIGHT_OPEN);
    } else if (KEEP.has(name)) {
      if (name === 'br') { if (!closing) out.push('<br>'); } else out.push(closing ? `</${name}>` : `<${name}>`);
    }
  }
  out.push(text(s.slice(last)));
  while (spans.length) if (spans.pop()) out.push('</span>');
  return out.join('');
}

// A note in the activity timeline (on a person or an opportunity): rich text, cleaned on
// every save, and a type saying what it was (a note, a call, an SMS or an email).
export const NoteBody = z.object({
  body: z.string().trim().min(1).max(20000).transform(sanitizeNotes)
    .refine((b) => b.replace(/<[^>]*>|&nbsp;/g, '').trim().length > 0, 'empty'),
  type: z.enum(['note', 'call', 'sms', 'email']).optional(),
}).strict();
