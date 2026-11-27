// Works out how a dropped spreadsheet file is laid out, so one file can hold
// several kinds of rows (Referrers, Leads, Settlements...) and be imported in
// one go. It only reads the file's shape: nothing is saved here.
//
// Three layouts are understood:
//   blocks  - several tables stacked down the file, each with its own headings
//             (and often a title row above, like "Leads")
//   column  - one table, with a column that says what each row is
//   single  - one table of one kind
import { parseCsv } from './csv.js';
import { normHead, type Field } from './importing.js';

export type ImportKind = {
  key: string;            // "leads"
  label: string;          // "Leads"
  to: string;             // which module imports it: /api/<to>/import
  order: number;          // import order: people first, then the pipeline from the start
  words: string[];        // how a title row or a type column names this kind
  fields: Field[];
  signature: string[];    // fields that mark this kind out from others with the same headings
};

const kinds: ImportKind[] = [];
export function registerImportKind(k: ImportKind) { if (!kinds.some((x) => x.key === k.key)) kinds.push(k); }
export const importKinds = () => [...kinds].sort((a, b) => a.order - b.order);

export type Part = { id: string; kind: string | null; title: string | null; firstLine: number; lastLine: number; rows: number; csv: string };

const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const blank = (r: string[]) => !r.some((c) => c.trim());

export function inspectFile(csv: string): { layout: 'blocks' | 'column' | 'single'; typeColumn: string | null; parts: Part[] } {
  const all = parseCsv(csv);
  const ks = importKinds();
  const word = new Map<string, string>();
  for (const k of ks) for (const w of [k.label, k.key, ...k.words]) word.set(normHead(w), k.key);
  const alias = new Map(ks.map((k) => {
    const m = new Map<string, string>();
    for (const f of k.fields.filter((x) => !x.manual)) for (const a of [f.label, ...f.aliases]) if (!m.has(normHead(a))) m.set(normHead(a), f.key);
    return [k.key, m];
  }));
  // Which fields a row of headings would feed, for one kind.
  const hits = (row: string[], kind: string) => new Set(row.map((c) => alias.get(kind)!.get(normHead(c))).filter(Boolean) as string[]);
  // A heading row: at least three cells are known headings, and they are most of the row.
  const isHeader = (row: string[]) => {
    const filled = row.filter((c) => c.trim()).length;
    return ks.some((k) => { const n = row.filter((c) => alias.get(k.key)!.has(normHead(c))).length; return n >= 3 && n * 2 >= filled; });
  };
  // Best guess at what a table holds, from its headings alone.
  const guess = (header: string[]): string | null => {
    let best: { key: string; score: number } | null = null;
    for (const k of ks) {
      const h = hits(header, k.key);
      const score = h.size + k.signature.filter((s) => h.has(s)).length * 3;
      if (h.size >= 2 && (!best || score > best.score)) best = { key: k.key, score };
    }
    return best?.key ?? null;
  };
  // A part's file: the original rows in their original places (so row numbers
  // in messages match the sheet), with everything that isn't this part blanked.
  const build = (header: number, members: number[], drop = -1) => {
    const keep = new Set([header, ...members]);
    const last = Math.max(header, ...members);
    const lines: string[] = [];
    for (let i = 0; i <= last; i++) lines.push(keep.has(i) ? all[i].map((c, col) => (col === drop ? '' : cell(c))).join(',') : '');
    return lines.join('\n');
  };

  const first = all.findIndex((r) => !blank(r));
  if (first < 0) throw Object.assign(new Error('empty_file'), { statusCode: 400 });
  const headers = all.map((r, i) => (isHeader(r) ? i : -1)).filter((i) => i >= 0);

  // Several tables, one after another.
  if (headers.length >= 2) {
    const parts: Part[] = [];
    headers.forEach((h, n) => {
      // A title sits just above its headings: a row with one filled cell.
      let title: string | null = null;
      for (let i = h - 1; i >= Math.max(0, h - 3) && i > (headers[n - 1] ?? -1); i--) {
        const filled = all[i].filter((c) => c.trim());
        if (filled.length === 1) { title = filled[0].trim(); break; }
        if (filled.length > 1) break;
      }
      const end = n + 1 < headers.length ? headers[n + 1] : all.length;
      let members: number[] = [];
      for (let i = h + 1; i < end; i++) if (!blank(all[i])) members.push(i);
      // The next table's title is not this table's last row.
      const tail = members[members.length - 1];
      if (n + 1 < headers.length && tail !== undefined && all[tail].filter((c) => c.trim()).length === 1 && word.has(normHead(all[tail].find((c) => c.trim())!))) members = members.slice(0, -1);
      if (!members.length) return;
      const named = title ? word.get(normHead(title)) ?? null : null;
      parts.push({ id: `p${h}`, kind: named ?? guess(all[h]), title, firstLine: members[0] + 1, lastLine: members[members.length - 1] + 1, rows: members.length, csv: build(h, members) });
    });
    if (parts.length) return { layout: 'blocks', typeColumn: null, parts };
  }

  // One table. Is there a column that says what each row is?
  const h = headers[0] ?? first;
  const data: number[] = [];
  for (let i = h + 1; i < all.length; i++) if (!blank(all[i])) data.push(i);
  let typeCol = -1;
  for (let c = 0; c < all[h].length && typeCol < 0; c++) {
    if (['status', 'dealstatus', 'leadstatus', 'stage'].includes(normHead(all[h][c]))) continue;   // a status column is not a type column
    const vals = data.map((i) => (all[i][c] ?? '').trim()).filter(Boolean);
    const known = vals.filter((v) => word.has(normHead(v)));
    if (vals.length >= 2 && vals.length * 2 >= data.length && known.length >= vals.length * 0.8) typeCol = c;
  }
  if (typeCol >= 0) {
    const groups = new Map<string, number[]>();
    for (const i of data) {
      const raw = (all[i][typeCol] ?? '').trim();
      const key = word.get(normHead(raw)) ?? `?${raw}`;
      groups.set(key, [...(groups.get(key) ?? []), i]);
    }
    const parts = [...groups].map(([key, members], n): Part => {
      const unknown = key.startsWith('?');
      return {
        id: `t${n}`, kind: unknown ? null : key, title: unknown ? (key.slice(1) ? `“${key.slice(1)}”` : 'No type given') : (all[members[0]][typeCol] ?? '').trim(),
        firstLine: members[0] + 1, lastLine: members[members.length - 1] + 1, rows: members.length, csv: build(h, members, typeCol),
      };
    });
    return { layout: 'column', typeColumn: all[h][typeCol].trim() || null, parts };
  }

  if (!data.length) throw Object.assign(new Error('empty_file'), { statusCode: 400 });
  return { layout: 'single', typeColumn: null, parts: [{ id: 'p0', kind: guess(all[h]), title: null, firstLine: data[0] + 1, lastLine: data[data.length - 1] + 1, rows: data.length, csv }] };
}
