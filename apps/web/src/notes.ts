// Initial Call notes: the starting template, cleaning pasted or loaded text,
// and turning the notes into clean plain text for EFFI.
//
// Notes are rich text. Only plain formatting is allowed: paragraphs, bold,
// italic, underline, strikethrough, lists, headings, highlights and pen colours, @ tags, S1's own
// pictures, web links (https, http or email only; they open in a new tab) and tables (with cell colours and sizes).
// Nothing in a note can run or load. (The server cleans every save again; this copy is for what is shown.)

const HL = 'background-color: rgb(255, 242, 122);';
// The colours a note may carry (the server keeps exactly these too: sanitize.ts). Highlighters are pale, like a
// highlighter pen; pens are the usual ink colours.
export const HIGHLIGHTS: [string, string][] = [['Yellow', 'rgb(255, 242, 122)'], ['Orange', 'rgb(255, 213, 153)'], ['Blue', 'rgb(189, 222, 255)'], ['Green', 'rgb(196, 238, 186)']];
export const PENS: [string, string][] = [['Dark green', 'rgb(22, 101, 52)'], ['Wine', 'rgb(127, 29, 53)'], ['Blue', 'rgb(29, 78, 216)'], ['Black', 'rgb(17, 17, 17)'], ['Grey', 'rgb(107, 114, 128)']];
const sameColour = (a: string, b: string) => a.replace(/\s+/g, '').toLowerCase() === b.replace(/\s+/g, '').toLowerCase();
export const highlightOf = (c: string) => HIGHLIGHTS.find(([, v]) => sameColour(v, c))?.[1];
export const penOf = (c: string) => PENS.find(([, v]) => sameColour(v, c))?.[1];
const hl = (inner: string) => `<span style="${HL}">${inner}</span>`;

export function template(today: Date): string {
  const d = `${String(today.getDate()).padStart(2, '0')}.${String(today.getMonth() + 1).padStart(2, '0')}.${String(today.getFullYear()).slice(2)}`;
  const li = (label: string, rest = ': ') => `<li><b>${label}</b>${rest}</li>`;
  return [
    '<h4>Deal Summary – <i>Goals &amp; Objectives - Notes for CA / LP’s</i></h4>',
    '<ul><li><br></li></ul>',
    `<h4>Call Notes: ${d}</h4>`,
    '<ul><li><br></li></ul>',
    '<h4>Property Assets</h4>',
    `<ul><li><b>(1) PPR</b><ul><li>Address</li>${li('(Val) Client Estimate', ':')}${li('Lender', ':')}${li('Loan Balance', ': $')}${li('Rental Income', ': $ p.w.')}${li('Title Ownership', ':')}</ul></li></ul>`,
    '<h4>Income/Employment</h4>',
    '<ul><li><b>Name</b>: Occupation<ul><li>$ + Super</li></ul></li></ul>',
    '<p><i>*Anything interesting about your payslip? Deductions.. etc</i><br><i>Sole Traders: Tax Returns &amp; NOA</i><br><i>Company: ITR, CTR, Financials? Any Trust Structures? Liabilities?</i></p>',
    '<p><b>Other income</b>: <br><i>Payments, Tax Benefits, Significant Assets, Recreational Vehicles, Shares, Managed Funds, Additional Super Contributions.</i></p>',
    '<p><b>Current Banking</b>: <br><b>Australian Citizens</b>: <br><b>Hold a DL &amp; Passport</b>: <br><b>Net Cash Position</b>: $<br><b>Desired Purchase Price</b>: $<br><b>Guarantor</b>: Gov / Family</p>',
    '<h4>Debts &amp; Liabilities</h4>',
    `<ul>${li('Vehicle Loans', ': $ (Monthly Repayment: )')}${li('Credit Card', ': $ Limit (Balance: )')}${li('Study Debt/HECS')}${li('Tax Debt')}${li('Child Support')}${li('School Fees')}${li('Private Health Care')}<li><b>Dependants</b>:<ul><li>X (DOB: )</li></ul></li></ul>`,
    `<p>${hl('<i>*Confirm Meeting, and Doc Completion</i>')}</p>`,
  ].join('');
}

const KEEP = new Set(['P', 'DIV', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'UL', 'OL', 'LI', 'H2', 'H3', 'H4']);
const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'TEMPLATE', 'SVG', 'MATH', 'NOSCRIPT', 'TITLE', 'TEXTAREA', 'SELECT', 'HEAD', 'META', 'LINK', 'BASE', 'IMG', 'VIDEO', 'AUDIO', 'CANVAS', 'INPUT', 'BUTTON', 'COL', 'COLGROUP']);
// Tables (pasted from Excel, Sheets, Numbers, Word, Docs or a web page) keep their rows and cells. Each cell keeps
// its fill, text colour, text size and alignment, and words in it keep bold, italic, underline, strikethrough,
// colour and size. (The server keeps exactly these too: sanitize.ts.)
const TABLE_TAG: Record<string, string> = { TABLE: 'table', THEAD: 'thead', TBODY: 'tbody', TFOOT: 'tbody', TR: 'tr', TD: 'td', TH: 'th' };
let paint: CanvasRenderingContext2D | null | undefined;
// Any colour as "rgb(r, g, b)", or null (see-through, or not a colour). Named colours ("yellow") are looked up.
export function rgbOf(c: string | null | undefined): string | null {
  let t = (c ?? '').trim().toLowerCase();
  if (!t || t === 'transparent' || t === 'inherit' || t === 'initial') return null;
  if (/^[a-z]+$/.test(t)) {
    if (paint === undefined) paint = document.createElement('canvas').getContext('2d');
    if (!paint) return null;
    paint.fillStyle = '#010203'; paint.fillStyle = t;
    if (paint.fillStyle === '#010203') return null;
    t = String(paint.fillStyle);
  }
  let m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(t);
  if (m) { const h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1]; return `rgb(${parseInt(h.slice(0, 2), 16)}, ${parseInt(h.slice(2, 4), 16)}, ${parseInt(h.slice(4, 6), 16)})`; }
  m = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([\d.]+%?)\s*)?\)$/.exec(t);
  if (!m || [m[1], m[2], m[3]].some((v) => Number(v) > 255) || (m[4] !== undefined && parseFloat(m[4]) === 0)) return null;
  return `rgb(${Number(m[1])}, ${Number(m[2])}, ${Number(m[3])})`;
}
// A text size in whole pixels (8 to 48), or null when it's about the note's own size (13 to 15px).
function sizeOf(fs: string): number | null {
  const m = /^([\d.]+)(px|pt)$/.exec(fs.trim().toLowerCase());
  if (!m) return null;
  const px = Math.round(Math.min(48, Math.max(8, parseFloat(m[1]) * (m[2] === 'pt' ? 4 / 3 : 1))));
  return px >= 13 && px <= 15 ? null : px;
}
// The style a table cell (cell) or words in a table keep, always written the same way. Plain black text and a
// white fill are the note's own, so they're left out.
function tableStyle(el: HTMLElement, cell: boolean): string {
  const s = el.style;
  const bg = rgbOf(s.backgroundColor || el.getAttribute('bgcolor')), fg = rgbOf(s.color || (el.tagName === 'FONT' ? el.getAttribute('color') : ''));
  const fs = sizeOf(s.fontSize), al = cell ? (s.textAlign || el.getAttribute('align') || '').toLowerCase() : '';
  return [
    bg && bg !== 'rgb(255, 255, 255)' && `background-color: ${bg};`,
    fg && fg !== 'rgb(0, 0, 0)' && `color: ${fg};`,
    fs && `font-size: ${fs}px;`,
    /^(center|right|justify)$/.test(al) && `text-align: ${al};`,
  ].filter(Boolean).join(' ');
}
// Excel (and some web pages) style table cells by class, in a <style> block that's thrown away: those styles are
// copied onto the cells (and the words in them) first, so they aren't lost.
const CLASS_PROPS = ['background-color', 'color', 'font-size', 'font-weight', 'font-style', 'text-align', 'text-decoration-line'];
function inlineTableStyles(src: Document) {
  if (!src.querySelector('table') || typeof CSSStyleSheet === 'undefined') return;
  src.querySelectorAll('style').forEach((st) => {
    const sheet = new CSSStyleSheet();
    try { sheet.replaceSync(st.textContent ?? ''); } catch { return; }
    for (const r of Array.from(sheet.cssRules)) {
      if (!(r instanceof CSSStyleRule)) continue;
      let els: NodeListOf<HTMLElement>;
      try { els = src.body.querySelectorAll<HTMLElement>(r.selectorText); } catch { continue; }
      els.forEach((e) => {
        if (!e.closest('table')) return;
        for (const p of CLASS_PROPS) { const v = r.style.getPropertyValue(p); if (v && !e.style.getPropertyValue(p)) e.style.setProperty(p, v); }
      });
    }
  });
}
const HEADING: Record<string, string> = { H1: 'h2', H5: 'h4', H6: 'h4' };
const yellow = (c: string) => /rgb\(\s*255,\s*(242|255),\s*(122|0)\s*\)|#fff27a|#ffff00|^yellow$/i.test(c);

// @ tags: a contact (c:) or an opportunity (o:) by id. Only a tag (nobody is told): it puts the note in that
// contact's activity, or with that opportunity (on all its applicants' pages). Shown as a small badge that's
// deleted as a whole. A note's first @ opportunity tag is the opportunity it's saved to; with none, it's on the person.
const AT_RE = /^([co]):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
export type AtOpt = { kind: 'c' | 'o'; id: string; label: string; sub?: string };
export const atChipNode = (doc: Document, kind: string, id: string, label: string) => {
  const sp = doc.createElement('span');
  sp.setAttribute('data-s1-at', `${kind}:${id}`.toLowerCase()); sp.className = 'at'; sp.contentEditable = 'false';
  sp.textContent = label.startsWith('@') ? label : '@' + label;
  return sp;
};
export const atChip = (o: AtOpt) => atChipNode(document, o.kind, o.id, o.label).outerHTML;
// Links: what's typed or pasted becomes a web address S1 will open, or null. "www.x.com" and "x.com.au/page" get
// https:// in front; an email address becomes a mailto link. Only https, http and mailto ever pass.
export function linkHref(raw: string): string | null {
  let t = raw.trim().replace(/&amp;/g, '&');
  if (!t || /\s/.test(t) || t.length > 2000) return null;
  if (/^[^@/:]+@[^@/:]+\.[a-z]{2,}$/i.test(t)) t = 'mailto:' + t;
  else if (!/^[a-z][a-z0-9+.-]*:/i.test(t)) { if (!/^(www\.|[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,})([/:?#]|$)/i.test(t)) return null; t = 'https://' + t; }
  try {
    const u = new URL(t);
    if (!/^(https?|mailto):$/.test(u.protocol) || (u.protocol !== 'mailto:' && !u.hostname.includes('.'))) return null;
    return u.href;
  } catch { return null; }
}
// Web addresses written in plain text (starting http(s):// or www.), for turning into links. A full stop or
// bracket right after one is left out of it.
export const URL_IN_TEXT = /\b(?:https?:\/\/|www\.)[^\s<>"]*[^\s<>".,;:!?)\]'’]/gi;
// A link as S1 shows it: opens in a new tab, and the site it opens isn't told where it was opened from.
export const linkNode = (doc: Document, href: string) => {
  const a = doc.createElement('a');
  a.setAttribute('href', href); a.className = 's1-link'; a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener noreferrer');
  return a;
};
export const recOf = (html: string) => /data-s1-at="o:([0-9a-f-]{36})"/i.exec(html)?.[1]?.toLowerCase() ?? null;
// A note's @ tags sit in its header, not in its words. They're still stored in the note (a first line of tag
// badges), so where it's saved and who sees it work as before. splitTags takes them out (each once, in order;
// a line left empty by that goes too); withTags puts them back as that first line.
export type NoteTag = { kind: 'c' | 'o'; id: string; label: string };
export function splitTags(html: string): { tags: NoteTag[]; rest: string } {
  if (!html.includes('data-s1-at')) return { tags: [], rest: html };
  const b = new DOMParser().parseFromString(`<!doctype html><body>${html}`, 'text/html').body;   // inert: nothing runs
  const tags: NoteTag[] = [], seen = new Set<string>();
  b.querySelectorAll('[data-s1-at]').forEach((sp) => {
    const m = AT_RE.exec(sp.getAttribute('data-s1-at') ?? '');
    if (m && !seen.has(m[1] + m[2].toLowerCase())) { seen.add(m[1] + m[2].toLowerCase()); tags.push({ kind: m[1] as 'c' | 'o', id: m[2].toLowerCase(), label: (sp.textContent ?? '').replace(/^@/, '') }); }
    const line = sp.parentElement;
    if (sp.nextSibling?.nodeType === Node.TEXT_NODE) sp.nextSibling.nodeValue = sp.nextSibling.nodeValue!.replace(/^[\s\u00a0]+/, '');
    sp.remove();
    if (line && line !== b && /^(P|DIV)$/.test(line.tagName) && !line.textContent?.replace(/\u00a0/g, ' ').trim() && !line.querySelector('img, table, li')) line.remove();
  });
  return { tags, rest: b.innerHTML };
}
export const withTags = (tags: NoteTag[], rest: string) =>
  tags.length ? `<p>${tags.map((t) => atChipNode(document, t.kind, t.id, t.label).outerHTML).join('&nbsp;')}</p>` + rest : rest;

// Rebuilds the text from scratch out of allowed pieces only. The input is
// parsed into an inert document: nothing in it runs or loads while we read it.
export function cleanHtml(html: string): string {
  if (!html) return '';
  const src = new DOMParser().parseFromString(`<!doctype html><body>${html}`, 'text/html');
  const doc = src.implementation.createHTMLDocument('');
  inlineTableStyles(src);
  const copy = (from: Node, to: Node) => {
    from.childNodes.forEach((n) => {
      if (n.nodeType === Node.TEXT_NODE) {
        // Spaces and line breaks between a table's rows and cells aren't text (left in, they'd show as gaps).
        if (/^(TABLE|THEAD|TBODY|TR)$/.test((to as Element).tagName ?? '') && !n.nodeValue?.trim()) return;
        // A web address in plain text becomes a link (not inside a link already).
        const t = n.nodeValue ?? '', inLink = !!(to as Element).closest?.('a');
        let last = 0;
        if (!inLink) for (const m of t.matchAll(URL_IN_TEXT)) {
          const href = linkHref(m[0]);
          if (!href) continue;
          to.appendChild(doc.createTextNode(t.slice(last, m.index)));
          const a = linkNode(doc, href); a.textContent = m[0]; to.appendChild(a);
          last = m.index! + m[0].length;
        }
        to.appendChild(doc.createTextNode(t.slice(last)));
        return;
      }
      if (n.nodeType !== Node.ELEMENT_NODE) return;
      const el = n as HTMLElement;
      const tag = el.tagName;
      // A link: kept only with a web or email address (never javascript: or the like), and never inside another.
      if (tag === 'A') {
        const href = linkHref(el.getAttribute('href') ?? '');
        if (href && !(to as Element).closest?.('a')) { const a = linkNode(doc, href); to.appendChild(a); copy(el, a); } else copy(el, to);
        return;
      }
      // A pasted image: kept only when it's one of S1's own stored images (by id), shown from S1 itself.
      if (tag === 'IMG') {
        const id = el.getAttribute('data-s1-img') ?? '';
        if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
          const img = doc.createElement('img');
          img.setAttribute('data-s1-img', id.toLowerCase()); img.setAttribute('src', `/api/contacts/images/${id.toLowerCase()}`); img.setAttribute('alt', 'Pasted image');
          const w = Number(el.getAttribute('width')); if (w >= 40 && w <= 1600) img.setAttribute('width', String(Math.round(w)));   // resized in the note
          to.appendChild(img);
        }
        return;
      }
      if (DROP.has(tag)) return;
      let into: Node = to;
      const wrap = (name: string) => { const w = doc.createElement(name); into.appendChild(w); into = w; };
      // Bold, italic, underline and strikethrough set as a style (on a cell, or pasted words).
      const styled = (s: CSSStyleDeclaration, bold = true) => {
        if (bold && /^(bold|[6-9]00)$/.test(s.fontWeight)) wrap('b');
        if (s.fontStyle === 'italic') wrap('i');
        if (/underline/.test(s.textDecoration + s.textDecorationLine)) wrap('u');
        if (/line-through/.test(s.textDecoration + s.textDecorationLine)) wrap('s');
      };
      if (TABLE_TAG[tag]) {
        const t = doc.createElement(TABLE_TAG[tag]);
        to.appendChild(t); into = t;
        if (tag === 'TD' || tag === 'TH') {
          const st = tableStyle(el, true);
          if (st) t.setAttribute('style', st);
          for (const a of ['colspan', 'rowspan']) { const k = Math.round(Number(el.getAttribute(a))); if (k > 1 && k <= 50) t.setAttribute(a, String(k)); }
          styled(el.style, tag === 'TD');   // a heading cell is bold already
        }
        copy(el, into);
        return;
      }
      const inTable = !!(to as Element).closest?.('td, th');
      const at = tag === 'SPAN' ? AT_RE.exec(el.getAttribute('data-s1-at') ?? '') : null;
      if (at) { to.appendChild(atChipNode(doc, at[1], at[2], el.textContent ?? '')); return; }
      if (tag === 'SPAN' || tag === 'MARK' || tag === 'FONT') {
        // Pasted text (from Google Docs, say) carries its formatting as styles: keep bold, italic, underline and highlight.
        const s = el.style;
        // An allowed highlight and/or pen colour (pasted yellow counts as the yellow highlighter).
        // In a table, words keep any colour and their size (as pasted); elsewhere only the highlighters and pens.
        const st = inTable ? (tag === 'MARK' ? `background-color: ${HIGHLIGHTS[0][1]};` : tableStyle(el, false)) : (() => {
          const bg = tag === 'MARK' || yellow(s.backgroundColor) ? HIGHLIGHTS[0][1] : highlightOf(s.backgroundColor);
          const fg = penOf(s.color);
          return [bg && `background-color: ${bg};`, fg && `color: ${fg};`].filter(Boolean).join(' ');
        })();
        if (st) { const w = doc.createElement('span'); w.setAttribute('style', st); into.appendChild(w); into = w; }
        styled(s);
      } else if ((tag === 'B' || tag === 'STRONG') && /^(normal|[1-4]00)$/.test(el.style.fontWeight)) {
        // Google Docs wraps a whole paste in a "bold" tag that isn't bold.
      } else if (tag === 'STRIKE' || tag === 'DEL') wrap('s');   // strikethrough, however it arrives
      else if (KEEP.has(tag)) wrap(tag.toLowerCase());
      else if (HEADING[tag]) wrap(HEADING[tag]);
      else if (tag === 'BLOCKQUOTE' || tag === 'PRE' || tag === 'SECTION' || tag === 'ARTICLE' || tag === 'CAPTION') wrap('div');
      copy(el, into);
    });
  };
  copy(src.body, doc.body);
  return doc.body.innerHTML;
}

// Clean plain text: headings on their own lines, bullets as dashes, nested
// bullets indented. This is what "Copy for EFFI" puts on the clipboard, so
// the formatting can't break when pasted.
export function toPlainText(root: Node): string {
  const lines: string[] = [];
  let line = '';
  let prefix = '';
  const flush = () => { if (line.trim() || prefix) lines.push((prefix + line.replace(/\s+/g, ' ').trim()).trimEnd()); line = ''; prefix = ''; };
  const walk = (node: Node, depth: number, counter: { n: number } | null) => {
    node.childNodes.forEach((n) => {
      if (n.nodeType === Node.TEXT_NODE) { line += n.nodeValue ?? ''; return; }
      if (n.nodeType !== Node.ELEMENT_NODE) return;
      const tag = (n as Element).tagName;
      if (tag === 'BR') { flush(); return; }
      if (tag === 'UL' || tag === 'OL') { flush(); walk(n, depth + 1, tag === 'OL' ? { n: 0 } : null); flush(); return; }
      if (tag === 'LI') {
        flush();
        prefix = '  '.repeat(Math.max(0, depth - 1)) + (counter ? `${++counter.n}. ` : '- ');
        walk(n, depth, null);
        flush();
        return;
      }
      if (/^H[1-6]$/.test(tag)) { flush(); lines.push(''); walk(n, depth, null); flush(); return; }
      if (tag === 'P' || tag === 'DIV') { flush(); walk(n, depth, null); flush(); return; }
      // A table row: one line, its cells split by " | ".
      if (tag === 'TR') {
        flush();
        line = [...(n as Element).children].filter((c) => c.tagName === 'TD' || c.tagName === 'TH').map((c) => toPlainText(c).replace(/\s+/g, ' ')).join(' | ');
        flush();
        return;
      }
      walk(n, depth, counter);
    });
  };
  walk(root, 0, null);
  flush();
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ---- Pasting into any rich text box (notes, the Fact Find, Workshop) ----
// Text copied from Google Docs, Word, Notes or an email arrives with structure
// the editor trips over later: paragraphs inside each bullet, sub-bullets as a
// list directly inside a list, stray line breaks inside lists, and bullets that
// are just "•" or "·" characters. Left in, Enter, Backspace and Tab then split,
// merge or duplicate lines. So every paste is tidied into plain, valid lists first.
const MARK = /^[\s ]*(?:[•·◦▪‣●○■□–—*]|-(?=[\s ])|o(?=[\s ]{2,})|§(?=[\s ]))[\s ]*/;
const BLOCK = /^(P|DIV|H2|H3|H4)$/;
const LIST = /^(UL|OL)$/;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Valid, simple lists: nothing but bullets directly in a list, no paragraphs inside a bullet,
// sub-lists inside the bullet above them, no empty bullets (unless keepEmpty: a template's blank bullet to type on).
// Works on any element, in place.
export function tidyLists(root: HTMLElement, keepEmpty = false) {
  const doc = root.ownerDocument;
  // A bullet straight inside another bullet (what the browser's own outdent leaves): it goes after it.
  for (let li = root.querySelector('li > li'); li; li = root.querySelector('li > li')) li.parentElement!.after(li);
  // A sub-list sitting straight inside a list belongs to the bullet before it.
  root.querySelectorAll('ul > ul, ul > ol, ol > ul, ol > ol').forEach((sub) => {
    const prev = sub.previousElementSibling;
    if (prev?.tagName === 'LI') prev.appendChild(sub);
    else { const li = doc.createElement('li'); sub.replaceWith(li); li.appendChild(sub); }
  });
  // Anything else straight inside a list (a line break, stray text) is dropped or becomes a bullet.
  root.querySelectorAll('ul, ol').forEach((list) => {
    [...list.childNodes].forEach((n) => {
      if (n.nodeType === Node.ELEMENT_NODE && (n as Element).tagName === 'LI') return;
      if (n.nodeType === Node.TEXT_NODE && !n.nodeValue?.trim()) { n.remove(); return; }
      if (n.nodeType === Node.ELEMENT_NODE && (n as Element).tagName === 'BR') { n.remove(); return; }
      const li = doc.createElement('li'); list.replaceChild(li, n); li.appendChild(n);
    });
  });
  // Paragraphs inside a bullet: just their words, one line each.
  root.querySelectorAll('li').forEach((li) => {
    [...li.children].filter((c) => BLOCK.test(c.tagName)).forEach((b) => {
      const next = b.nextSibling;
      const needBreak = next && !(next.nodeType === Node.ELEMENT_NODE && LIST.test((next as Element).tagName));
      b.replaceWith(...b.childNodes, ...(needBreak ? [doc.createElement('br')] : []));
    });
    while (li.lastChild?.nodeName === 'BR' && li.childNodes.length > 1) li.lastChild.remove();
  });
  // Bullets with nothing in them (and no sub-list) go; so do lists left empty.
  if (!keepEmpty) root.querySelectorAll('li').forEach((li) => { if (!li.textContent?.trim() && !li.querySelector('ul, ol')) li.remove(); });
  root.querySelectorAll('ul, ol').forEach((l) => { if (!l.children.length) l.remove(); });
}

// Lines that start with a bullet character ("• ", "· ", "- ", Word's "o  ") become real bullets.
function bulletLines(root: HTMLElement) {
  const doc = root.ownerDocument;
  let list: HTMLElement | null = null;
  [...root.childNodes].forEach((n) => {
    const el = n.nodeType === Node.ELEMENT_NODE ? (n as HTMLElement) : null;
    const marked = el && BLOCK.test(el.tagName) && MARK.test(el.textContent ?? '');
    if (!marked) { if (!(n.nodeType === Node.TEXT_NODE && !n.nodeValue?.trim())) list = null; return; }
    // Take the bullet character off the start of the line.
    const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!t.nodeValue?.replace(/[\s ]/g, '')) { t.nodeValue = ''; continue; }
      t.nodeValue = t.nodeValue.replace(MARK, ''); break;
    }
    if (!list) { list = doc.createElement('ul'); el.before(list); }
    const li = doc.createElement('li');
    li.append(...el.childNodes); el.remove(); list.appendChild(li);
  });
}

// The pasted HTML, cleaned and tidied, ready to insert.
export function tidyPaste(html: string): string {
  const doc = document.implementation.createHTMLDocument('');
  const box = doc.createElement('div');
  box.innerHTML = cleanHtml(html);   // cleanHtml rebuilds from allowed tags only; this document is inert
  bulletLines(box);
  tidyLists(box);
  // Join lists that ended up side by side, and trim empty lines from both ends.
  box.querySelectorAll('ul + ul, ol + ol').forEach((l) => { const prev = l.previousElementSibling!; prev.append(...l.childNodes); l.remove(); });
  const blank = (n: ChildNode | null) => !!n && (n.nodeName === 'BR' || (n.nodeType === Node.TEXT_NODE && !n.nodeValue?.trim()) || (n.nodeType === Node.ELEMENT_NODE && BLOCK.test(n.nodeName) && !n.textContent?.trim()));
  while (blank(box.firstChild)) box.firstChild!.remove();
  while (blank(box.lastChild)) box.lastChild!.remove();
  return box.innerHTML;
}

// Plain text: lines starting with a bullet character become bullets; otherwise null (paste as typed).
export function plainPaste(text: string): string | null {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (!lines.some((l) => MARK.test(l) && l.replace(MARK, '').trim())) return null;
  const out: string[] = [];
  let open = false;
  for (const l of lines) {
    if (MARK.test(l) && l.replace(MARK, '').trim()) { if (!open) { out.push('<ul>'); open = true; } out.push(`<li>${esc(l.replace(MARK, ''))}</li>`); }
    else { if (open) { out.push('</ul>'); open = false; } if (l.trim()) out.push(`<div>${esc(l)}</div>`); }
  }
  if (open) out.push('</ul>');
  return out.join('');
}

// The one paste handler every rich text box uses. Returns after the editor has the text.
export function pasteRich(e: { preventDefault: () => void; clipboardData: DataTransfer; currentTarget: EventTarget }) {
  e.preventDefault();
  const box = e.currentTarget as HTMLElement;
  const html = e.clipboardData.getData('text/html');
  const out = html ? tidyPaste(html) : plainPaste(e.clipboardData.getData('text/plain'));
  if (out !== null) document.execCommand('insertHTML', false, out);
  else document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
  // The browser can still leave a list inside a list where the paste landed: straighten it out.
  if (box.querySelector('ul > ul, ul > ol, ol > ul, ol > ol, ul > br, ol > br, li > p, li > div')) tidyLists(box);
}

// ---- Bullets in and out (Tab, ⇧Tab, Backspace at a bullet's start) ----
// The browser's own indent and outdent put a bullet inside another bullet when
// lists are nested, which then splits and duplicates lines. So S1 moves bullets
// itself: in = under the bullet above it; out = back to the level above, taking
// the bullets after it along as its own sub-bullets (so the order stays the same).
const SUBLIST = /^(UL|OL)$/;
function caretLi(box: HTMLElement): HTMLLIElement | null {
  const n = getSelection()?.anchorNode;
  const el = n?.nodeType === Node.ELEMENT_NODE ? (n as Element) : n?.parentElement;
  const li = el?.closest('li');
  return li && box.contains(li) ? (li as HTMLLIElement) : null;
}
function keepCaret(move: () => void) {
  const s = getSelection();
  const c = s && s.rangeCount ? [s.anchorNode!, s.anchorOffset, s.focusNode!, s.focusOffset] as const : null;
  move();
  if (c) try { s!.setBaseAndExtent(c[0], c[1], c[2], c[3]); } catch { /* caret stays where the browser put it */ }
}
const lastSub = (li: Element) => (li.lastElementChild && SUBLIST.test(li.lastElementChild.tagName) ? li.lastElementChild : null);

// true when the caret was in a bullet (handled, even if it can't go further in).
export function indentItem(box: HTMLElement): boolean {
  const li = caretLi(box);
  if (!li) return false;
  const prev = li.previousElementSibling;
  if (prev?.tagName !== 'LI') return true;   // the first bullet has nothing to go under
  keepCaret(() => {
    let sub = lastSub(prev);
    if (!sub) { sub = document.createElement(li.parentElement!.tagName.toLowerCase()); prev.appendChild(sub); }
    sub.appendChild(li);
  });
  return true;
}
// true when it moved a sub-bullet out; false for a top-level bullet (the caller turns that into a line).
export function outdentItem(box: HTMLElement): boolean {
  const li = caretLi(box);
  const list = li?.parentElement, parentLi = list?.parentElement;
  if (!li || !list || parentLi?.tagName !== 'LI' || !box.contains(parentLi)) return false;
  keepCaret(() => {
    const after: Element[] = [];
    for (let n = li.nextElementSibling; n; n = n.nextElementSibling) after.push(n);
    if (after.length) {
      let sub = lastSub(li);
      if (!sub) { sub = document.createElement(list.tagName.toLowerCase()); li.appendChild(sub); }
      sub.append(...after);
    }
    parentLi.after(li);
    if (!list.children.length) list.remove();
  });
  return true;
}

// The contact's Notes box holds plain text (older notes) or rich text. Plain text is shown as paragraphs.
export const RICH = /<[a-z!/]/i;
const escText = (t: string) => t.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
export const asRichNotes = (t: string) => (RICH.test(t) ? t : t.split('\n').map((l) => `<p>${escText(l) || '<br>'}</p>`).join(''));
// Notes as words only (for a short preview).
export const notesText = (t: string) => (RICH.test(t) ? toPlainText(new DOMParser().parseFromString(t, 'text/html').body).trim() : t);
export const hasNotes = (t: string) => !!notesText(t).trim();
// A note from a New Lead / Contact / Company panel, added under what's already in their Notes box (as a new paragraph).
export const joinNotes = (base: string, note: string) => {
  const b = base.trim();
  if (!hasNotes(note)) return b;
  const n = asRichNotes(note.trim());
  return b ? asRichNotes(b) + n : n;
};

// ---- Notes on the activity: editing where you clicked, and copying with formatting.
// Characters before a point on screen, inside a note (line breaks not counted, so the same place can be found in the
// edit box, whose lines are built a little differently).
// A click in the blank space to the right of a line: the end of that line. (Browsers can put the cursor at the line's
// start instead, notably on a bullet that has sub-bullets under it.) null when the click isn't beside a line's end:
// on the words, left of them, on an empty line, or in a table cell other than the line's own.
export function lineEndAt(root: HTMLElement, x: number, y: number): Range | null {
  const hit = document.elementFromPoint(x, y);
  if (!hit || !root.contains(hit)) return null;
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let best: { node: Text; rect: DOMRect } | null = null, node: Text | null;
  const r = document.createRange();
  while ((node = walk.nextNode() as Text | null)) {
    if (!node.data.trim()) continue;
    r.selectNodeContents(node);
    for (const rect of r.getClientRects()) {
      if (y < rect.top || y > rect.bottom) continue;
      if (x >= rect.left && x <= rect.right) return null;                       // on the words: the browser gets it right
      if (rect.right < x && (!best || rect.right > best.rect.right)) best = { node, rect };
    }
  }
  if (!best || !hit.contains(best.node)) return null;
  // The last character of that node on that row (a long line wraps; only this row counts).
  const mid = (best.rect.top + best.rect.bottom) / 2, c = document.createRange();
  for (let i = best.node.data.length; i > 0; i--) {
    c.setStart(best.node, i - 1); c.setEnd(best.node, i);
    const cr = c.getBoundingClientRect();
    if (cr.height && mid >= cr.top && mid <= cr.bottom) {
      const end = document.createRange(); end.setStart(best.node, best.node.data[i - 1] === ' ' && i < best.node.data.length ? i - 1 : i); end.collapse(true);
      return end;
    }
  }
  return null;
}

export function offsetAt(root: HTMLElement, x: number, y: number): number | null {
  const d = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null; caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
  let r = lineEndAt(root, x, y) ?? d.caretRangeFromPoint?.(x, y) ?? null;
  if (!r && d.caretPositionFromPoint) { const p = d.caretPositionFromPoint(x, y); if (p) { r = document.createRange(); r.setStart(p.offsetNode, p.offset); } }
  if (!r || !root.contains(r.startContainer)) return null;
  const before = document.createRange(); before.selectNodeContents(root); before.setEnd(r.startContainer, r.startOffset);
  return before.toString().replace(/\n/g, '').length;
}
// Put the cursor that many characters in (line breaks not counted); past the end, at the end.
export function placeCaret(root: HTMLElement, n: number) {
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let left = n, node: Text | null, last: Text | null = null;
  while ((node = walk.nextNode() as Text | null)) {
    last = node;
    const len = node.data.replace(/\n/g, '').length;
    if (left <= len) {
      let i = 0, c = 0;
      while (c < left && i < node.data.length) { if (node.data[i] !== '\n') c++; i++; }
      const r = document.createRange(); r.setStart(node, i); r.collapse(true);
      const sel = getSelection(); sel?.removeAllRanges(); sel?.addRange(r);
      return;
    }
    left -= len;
  }
  const r = document.createRange();
  if (last) r.setStart(last, last.data.length); else { r.selectNodeContents(root); r.collapse(false); }
  r.collapse(true);
  const sel = getSelection(); sel?.removeAllRanges(); sel?.addRange(r);
}
// Copy a note with its formatting (bullets, bold, italic, underline, highlights, pen colours, line breaks) but no
// font or size, so wherever it's pasted uses its own; plain text too, for boxes that don't take formatting.
export async function copyNote(body: string): Promise<boolean> {
  const rich = RICH.test(body) ? cleanHtml(body) : asRichNotes(body);
  const plain = toPlainText(new DOMParser().parseFromString(rich, 'text/html').body);
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([rich], { type: 'text/html' }), 'text/plain': new Blob([plain], { type: 'text/plain' }) })]);
    return true;
  } catch {
    try { await navigator.clipboard.writeText(plain); return true; } catch { return false; }
  }
}
