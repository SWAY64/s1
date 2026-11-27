// Reads Word documents (.docx) and .zip bundles of them, in the browser.
// This is how a batch of call notes downloaded from Google Drive gets into
// S1: Drive hands over a .zip of Word files, and each one becomes notes.
// Nothing here leaves the page; the result is cleaned like any other note.
import { cleanHtml } from './notes';

export type ZipEntry = { name: string; size: number; read: () => Promise<Uint8Array> };
const MAX_ENTRY = 25 * 1024 * 1024;   // no single unpacked file bigger than this is read

// A .zip is a list of files with an index at the end. This reads the index
// and unpacks a file only when asked for it.
export function readZip(buf: ArrayBuffer): ZipEntry[] {
  const v = new DataView(buf);
  const u8 = new Uint8Array(buf);
  let end = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('not_a_zip');
  const count = v.getUint16(end + 10, true);
  let off = v.getUint32(end + 16, true);
  const out: ZipEntry[] = [];
  for (let n = 0; n < count && off + 46 <= buf.byteLength; n++) {
    if (v.getUint32(off, true) !== 0x02014b50) break;
    const method = v.getUint16(off + 10, true), packed = v.getUint32(off + 20, true), size = v.getUint32(off + 24, true);
    const nameLen = v.getUint16(off + 28, true), extraLen = v.getUint16(off + 30, true), commentLen = v.getUint16(off + 32, true), local = v.getUint32(off + 42, true);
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

// One Word document -> clean note HTML, plus its first line (usually "Name – purpose – status").
export async function docxToHtml(buf: ArrayBuffer): Promise<{ html: string; firstLine: string; text: string }> {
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
          h: isOn(kid(pr, 'highlight')) && val(kid(pr, 'highlight')) !== 'white' || (!!shade && !/^(auto|ffffff)$/i.test(shade)),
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

  let html = '';
  const lines: string[] = [];
  const open: string[] = [];                         // list tags currently open, outermost first
  const closeTo = (depth: number) => { while (open.length > depth) html += `</li></${open.pop()}>`; };
  const paragraph = (p: Element) => {
    const segs = runsOf(p);
    const text = segs.map((s) => s.text).join('').trim();
    const pPr = kid(p, 'pPr');
    const num = kid(pPr, 'numPr');
    const numId = val(kid(num, 'numId'));
    if (num && numId && numId !== '0') {
      const level = Math.min(8, Number(val(kid(num, 'ilvl')) ?? 0) || 0);
      const tag = ordered.has(`${numId}:${level}`) ? 'ol' : 'ul';
      if (open.length > level + 1) closeTo(level + 1);
      if (open.length === level + 1) html += '</li>';
      while (open.length < level + 1) { open.push(tag); html += `<${tag}>`; }
      html += `<li>${paint(segs) || '<br>'}`;
      if (text) lines.push(text);
      return;
    }
    closeTo(0);
    if (!text) return;
    lines.push(text);
    const style = val(kid(pPr, 'pStyle')) ?? '';
    const visible = segs.filter((s) => s.text.trim());
    // A heading: styled as one, or (as in Sam's template) a whole line in bold and underlined.
    const heading = /^(heading|title)/i.test(style) || (visible.length > 0 && visible.every((s) => s.b && s.u));
    html += heading ? `<h4>${paint(segs, true)}</h4>` : `<p>${paint(segs)}</p>`;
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
  closeTo(0);
  return { html: cleanHtml(html), firstLine: lines[0] ?? '', text: lines.join('\n') };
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
      const bytes = await e.read();
      out.push({ name: base, data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer });
    }
  }
  return out;
}
