// Reads Word documents (.docx) and .zip bundles of them, in the browser.
// This is how a batch of call notes downloaded from Google Drive gets into
// S1: Drive hands over a .zip of Word files, and each one becomes notes.
// Nothing here leaves the page; the result is cleaned like any other note.
import { cleanHtml } from './notes';

export type ZipEntry = { name: string; size: number; read: () => Promise<Uint8Array> };
const MAX_ENTRY = 400 * 1024 * 1024;   // no single unpacked file bigger than this is read

// A .zip is a list of files with an index at the end. This reads the index
// and unpacks a file only when asked for it.
export function readZip(buf: ArrayBuffer): ZipEntry[] {
  const v = new DataView(buf);
  const u8 = new Uint8Array(buf);
  let end = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('not_a_zip');
  let count = v.getUint16(end + 10, true);
  let off = v.getUint32(end + 16, true);
  // Large archives keep the real numbers in a second index just before this one.
  if ((count === 0xffff || off === 0xffffffff) && end >= 20 && v.getUint32(end - 20, true) === 0x07064b50) {
    const z = Number(v.getBigUint64(end - 20 + 8, true));
    if (v.getUint32(z, true) === 0x06064b50) { count = Number(v.getBigUint64(z + 32, true)); off = Number(v.getBigUint64(z + 48, true)); }
  }
  const out: ZipEntry[] = [];
  for (let n = 0; n < count && off + 46 <= buf.byteLength; n++) {
    if (v.getUint32(off, true) !== 0x02014b50) break;
    const method = v.getUint16(off + 10, true);
    let packed = v.getUint32(off + 20, true), size = v.getUint32(off + 24, true), local = v.getUint32(off + 42, true);
    const nameLen = v.getUint16(off + 28, true), extraLen = v.getUint16(off + 30, true), commentLen = v.getUint16(off + 32, true);
    // Sizes too big for the normal fields are in an extra block (id 1), in this order.
    for (let x = off + 46 + nameLen, stop = x + extraLen; x + 4 <= stop;) {
      const id = v.getUint16(x, true), len = v.getUint16(x + 2, true);
      if (id === 1) {
        let q = x + 4;
        if (size === 0xffffffff) { size = Number(v.getBigUint64(q, true)); q += 8; }
        if (packed === 0xffffffff) { packed = Number(v.getBigUint64(q, true)); q += 8; }
        if (local === 0xffffffff) local = Number(v.getBigUint64(q, true));
      }
      x += 4 + len;
    }
    const name = new TextDecoder().decode(u8.subarray(off + 46, off + 46 + nameLen));
    out.push({
      name, size,
      read: async () => {
        if (size > MAX_ENTRY) throw new Error('too_big');
        const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
        const data = u8.subarray(start, start + packed);
        if (method === 0) return data;
        if (method !== 8) throw new Error('unsupported_zip');
        const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        return new Uint8Array(await new Response(stream).arrayBuffer());
      },
    });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const kids = (el: Element, name: string) => [...el.children].filter((c) => c.localName === name);
const kid = (el: Element | undefined | null, name: string) => (el ? kids(el, name)[0] : undefined);
const val = (el: Element | undefined) => el?.getAttributeNS(W, 'val') ?? el?.getAttribute('w:val') ?? null;
const isOn = (el: Element | undefined) => !!el && !['false', '0', 'none', 'off'].includes(val(el) ?? 'true');
const xml = (bytes: Uint8Array) => new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'application/xml');

type Seg = { b: boolean; i: boolean; u: boolean; h: boolean; text: string };
// One paragraph of a document: a heading, a plain line, or a list item at some depth.
export type Para = { kind: 'p' | 'h' | 'li'; level: number; tag: 'ul' | 'ol'; html: string; text: string; lead: string };

// One Word document -> its paragraphs, in order, with plain formatting only.
export async function readDocx(buf: ArrayBuffer): Promise<Para[]> {
  const entries = readZip(buf);
  const main = entries.find((e) => e.name === 'word/document.xml');
  if (!main) throw new Error('not_a_docx');
  const doc = xml(await main.read());
  if (doc.querySelector('parsererror')) throw new Error('not_a_docx');

  // Which lists are numbered (the rest are bullets).
  const ordered = new Set<string>();
  const numbering = entries.find((e) => e.name === 'word/numbering.xml');
  if (numbering) {
    const nx = xml(await numbering.read());
    const abstract = new Map<string, Set<string>>();   // abstract list id -> levels that are numbered
    for (const a of [...nx.getElementsByTagNameNS(W, 'abstractNum')]) {
      const levels = new Set<string>();
      for (const l of kids(a, 'lvl')) if (!['bullet', 'none'].includes(val(kid(l, 'numFmt')) ?? 'bullet')) levels.add(l.getAttributeNS(W, 'ilvl') ?? l.getAttribute('w:ilvl') ?? '0');
      abstract.set(a.getAttributeNS(W, 'abstractNumId') ?? a.getAttribute('w:abstractNumId') ?? '', levels);
    }
    for (const n of [...nx.getElementsByTagNameNS(W, 'num')]) {
      const id = n.getAttributeNS(W, 'numId') ?? n.getAttribute('w:numId') ?? '';
      for (const lvl of abstract.get(val(kid(n, 'abstractNumId')) ?? '') ?? []) ordered.add(`${id}:${lvl}`);
    }
  }

  const runsOf = (p: Element): Seg[] => {
    const segs: Seg[] = [];
    const walk = (el: Element) => {
      for (const c of [...el.children]) {
        if (c.localName === 'del' || c.localName === 'pPr') continue;      // deleted text (tracked changes) stays deleted
        if (c.localName !== 'r') { walk(c); continue; }
        const pr = kid(c, 'rPr');
        const shade = kid(pr, 'shd')?.getAttributeNS(W, 'fill') ?? kid(pr, 'shd')?.getAttribute('w:fill') ?? '';
        const f = {
          b: isOn(kid(pr, 'b')), i: isOn(kid(pr, 'i')), u: isOn(kid(pr, 'u')),
          // Yellow highlighter only. (Docs also shades things like status chips in grey: that isn't a highlight.)
          h: /^(yellow|darkYellow)$/.test(val(kid(pr, 'highlight')) ?? '') || /^(ffff00|fff27a|fff2cc|ffe599|ffd966|fce5cd)$/i.test(shade),
        };
        let text = '';
        for (const t of [...c.children]) {
          if (t.localName === 't') text += t.textContent ?? '';
          else if (t.localName === 'tab') text += ' ';
          else if (t.localName === 'br' || t.localName === 'cr') text += '\n';
          else if (t.localName === 'noBreakHyphen') text += '-';
        }
        if (!text) continue;
        const last = segs[segs.length - 1];
        if (last && last.b === f.b && last.i === f.i && last.u === f.u && last.h === f.h) last.text += text; else segs.push({ ...f, text });
      }
    };
    walk(p);
    return segs;
  };
  const paint = (segs: Seg[], plain = false) => segs.map((s) => {
    let h = esc(s.text).replace(/\n/g, '<br>');
    if (!plain) { if (s.u) h = `<u>${h}</u>`; if (s.i) h = `<i>${h}</i>`; if (s.b) h = `<b>${h}</b>`; }
    else if (s.i) h = `<i>${h}</i>`;
    return s.h ? `<span style="background-color: rgb(255, 242, 122);">${h}</span>` : h;
  }).join('');

  const out: Para[] = [];
  const paragraph = (p: Element) => {
    const segs = runsOf(p);
    const text = segs.map((s) => s.text).join('').replace(/\s+/g, ' ').trim();
    // The bold words a line opens with: on a client's title line, that is their name.
    let lead = '';
    for (const s of segs) { if (!s.text.trim()) { lead += s.text; continue; } if (!s.b) break; lead += s.text; }
    const pPr = kid(p, 'pPr');
    const num = kid(pPr, 'numPr');
    const numId = val(kid(num, 'numId'));
    if (num && numId && numId !== '0') {
      const level = Math.min(8, Number(val(kid(num, 'ilvl')) ?? 0) || 0);
      out.push({ kind: 'li', level, tag: ordered.has(`${numId}:${level}`) ? 'ol' : 'ul', html: paint(segs) || '<br>', text, lead: lead.trim() });
      return;
    }
    if (!text) return;
    const style = val(kid(pPr, 'pStyle')) ?? '';
    const visible = segs.filter((s) => s.text.trim());
    // A heading: styled as one, or (as in Sam's template) a line that opens in bold and underlined, like "Referred by:".
    const heading = /^(heading|title)/i.test(style) || (visible.length > 0 && visible[0].b && visible[0].u);
    out.push({ kind: heading ? 'h' : 'p', level: 0, tag: 'ul', html: heading ? paint(segs, true) : paint(segs), text, lead: lead.trim() });
  };
  const block = (el: Element) => {
    for (const c of [...el.children]) {
      if (c.localName === 'p') paragraph(c);
      else if (c.localName === 'tbl') for (const row of kids(c, 'tr')) for (const cell of kids(row, 'tc')) block(cell);
      else if (c.localName === 'sdt') { const content = kid(c, 'sdtContent'); if (content) block(content); }
    }
  };
  const body = doc.getElementsByTagNameNS(W, 'body')[0];
  if (!body) throw new Error('not_a_docx');
  block(body);
  return out;
}

// Paragraphs -> clean note HTML, with list items nested by their depth.
export function renderParas(paras: Para[]): string {
  let html = '';
  const open: string[] = [];                         // list tags currently open, outermost first
  const closeTo = (depth: number) => { while (open.length > depth) html += `</li></${open.pop()}>`; };
  for (const p of paras) {
    if (p.kind === 'li') {
      if (open.length > p.level + 1) closeTo(p.level + 1);
      if (open.length === p.level + 1) html += '</li>';
      while (open.length < p.level + 1) { open.push(p.tag); html += `<${p.tag}>`; }
      html += `<li>${p.html}`;
    } else {
      closeTo(0);
      html += p.kind === 'h' ? `<h4>${p.html}</h4>` : `<p>${p.html}</p>`;
    }
  }
  closeTo(0);
  return cleanHtml(html);
}

export type ClientSection = { title: string; name: string; paras: Para[] };
const dash = /\s[–—-]\s/;
const nameOf = (title: Para) => {
  const lead = title.lead.replace(/[\s–—:-]+$/, '').trim();
  return (lead.length >= 2 && lead.length <= 60 ? lead : title.text.split(dash)[0].trim()).slice(0, 80);
};

// One document can hold many clients' notes, one after another. Sam's notes
// follow his template, but each one differs a little, so a client's title
// line ("Name – OO Purchase – TBD") is recognised in any of three ways:
//   1. it sits just above the bullets that come before "Referred by:"
//   2. it is the first line after the previous client's closing reminder
//      ("*Confirm Meeting, and Doc Completion")
//   3. it opens with a bold name, then " – ", and is followed by a bullet
// A line that is one of the template's own headings is never a title.
const SECTION = /^(referred\s+by|additional\s+applicants?|deal\s+summary|call\s+notes?|property\s+assets?|income|other\s+income|current\s+banking|australian\s+citizens?|hold\s+a\s+dl|net\s+cash|desired\s+purchase|guarantor|debts?\b|\*)/i;
export function splitClients(paras: Para[]): ClientSection[] {
  const found = new Set<number>();
  const title = (i: number) => i >= 0 && i < paras.length && paras[i].kind !== 'li' && !SECTION.test(paras[i].text);
  paras.forEach((p, i) => {
    if (p.kind === 'li') return;
    if (/^referred\s+by\b/i.test(p.text)) {                               // 1
      let j = i - 1;
      while (j >= 0 && paras[j].kind === 'li') j--;
      if (title(j)) found.add(j);
    } else if (/^\*?\s*confirm\s+meeting/i.test(p.text)) {                // 2
      let j = i + 1;
      while (j < paras.length && paras[j].kind === 'li') j++;
      if (title(j)) found.add(j);
    } else if (title(i) && p.kind === 'p' && p.lead.length >= 2 && dash.test(p.text) && paras[i + 1]?.kind === 'li') found.add(i);   // 3
  });
  const starts = [...found].sort((a, b) => a - b);
  if (starts.length < 2) {
    const first = paras[starts[0] ?? 0];
    return first ? [{ title: first.text, name: nameOf(first), paras }] : [];
  }
  // Anything before the first client's title (a cover note, say) travels with the first client.
  return starts.map((s, n) => ({ title: paras[s].text, name: nameOf(paras[s]), paras: paras.slice(n === 0 ? 0 : s, starts[n + 1] ?? paras.length) }));
}

// One Word document -> clean note HTML, plus its first line. (Kept for a document that is a single client's notes.)
export async function docxToHtml(buf: ArrayBuffer): Promise<{ html: string; firstLine: string }> {
  const paras = await readDocx(buf);
  return { html: renderParas(paras), firstLine: paras[0]?.text ?? '' };
}

// Every Word document in what was dropped: loose .docx files, and .docx files inside .zip bundles.
export async function collectDocs(files: File[]): Promise<{ name: string; data: ArrayBuffer }[]> {
  const out: { name: string; data: ArrayBuffer }[] = [];
  for (const f of files) {
    const buf = await f.arrayBuffer();
    if (/\.docx$/i.test(f.name)) { out.push({ name: f.name, data: buf }); continue; }
    if (!/\.zip$/i.test(f.name)) continue;
    for (const e of readZip(buf)) {
      const base = e.name.split('/').pop() ?? '';
      if (!/\.docx$/i.test(base) || base.startsWith('~$') || base.startsWith('._') || e.name.startsWith('__MACOSX/')) continue;
      // A file inside the bundle that can't be unpacked is still listed, so the checker can say so.
      const bytes = await e.read().catch(() => new Uint8Array(0));
      out.push({ name: base, data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer });
    }
  }
  return out;
}
