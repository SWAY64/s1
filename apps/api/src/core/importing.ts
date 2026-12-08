// Shared helpers for importing a spreadsheet tab. Each module imports into
// its own tables; this file only knows how to read a sheet and make sense of
// what people type into cells (dates, dollar amounts, yes/no, names).
import { z } from 'zod';
import { parseCsv } from './csv.js';

// manual: never matched to a column automatically; it has to be chosen.
export type Field = { key: string; label: string; aliases: string[]; manual?: boolean };

// What the Import page sends. The same shape for every kind of import.
export const ImportBody = z.object({
  kind: z.string().max(20),
  csv: z.string().min(1).max(4_000_000),
  mapping: z.array(z.string().max(40).nullable()).max(200).optional(),   // one entry per sheet column: a field key, or null to skip
  statusMap: z.record(z.string().max(200), z.string().max(120)).optional(), // sheet status -> "group|status"
  defaultStatus: z.string().max(120).optional(),
  dayFirst: z.boolean().default(true),
  dryRun: z.boolean().default(true),
}).strict();
export type ImportBody = z.infer<typeof ImportBody>;

export type ImportResult = {
  dryRun: boolean;
  batch: string | null;
  headings: string[];
  samples: string[];
  headerLine: number;
  fields: { key: string; label: string }[];
  mapping: (string | null)[];
  statusValues?: { value: string; n: number; to: string; matched: boolean }[];   // matched: S1 recognised it (or Sam chose)
  defaultStatus?: string;
  problem?: string;                                   // something to fix before importing
  totals: { label: string; n: number; tone: 'good' | 'plain' | 'warn'; tag?: string }[];
  warnings: { line: number; text: string; tag?: string }[];
  warningsTotal: number;
  rows: { line: number; name: string; action: string; detail: string }[];
};

export const MAX_ROWS = 5000;
export const normHead = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
export const cut = (s: string | undefined | null, max: number) => { const v = (s ?? '').trim(); return v ? v.slice(0, max) : null; };

export type SheetRow = { line: number; v: Record<string, string> };

// Finds the heading row, matches columns to fields, and returns the data rows.
export function readSheet(csv: string, fields: Field[], mapping?: (string | null)[]) {
  const all = parseCsv(csv);
  const alias = new Map<string, string>();
  for (const f of fields.filter((x) => !x.manual)) for (const a of [f.label, ...f.aliases]) if (!alias.has(normHead(a))) alias.set(normHead(a), f.key);

  // The heading row is the one (in the first 10) that looks most like headings.
  let h = all.findIndex((r) => r.some((c) => c.trim()));
  if (h < 0) throw Object.assign(new Error('empty_file'), { statusCode: 400 });
  let best = 0;
  for (let i = h; i < Math.min(all.length, h + 10); i++) {
    const hits = new Set(all[i].map((c) => alias.get(normHead(c))).filter(Boolean)).size;
    if (hits > best) { best = hits; h = i; }
  }
  const headings = all[h].map((c) => c.trim());
  while (headings.length && !headings[headings.length - 1]) headings.pop();

  const keys = new Set(fields.map((f) => f.key));
  const chosen = mapping && mapping.length === headings.length ? mapping.map((m) => (m && keys.has(m) ? m : null)) : headings.map((c) => alias.get(normHead(c)) ?? null);
  // A field can be fed by one column only: the first one wins.
  const seen = new Set<string>();
  const map = chosen.map((m) => { if (!m || seen.has(m)) return null; seen.add(m); return m; });

  const rows: SheetRow[] = [];
  const samples = headings.map(() => '');
  for (let i = h + 1; i < all.length; i++) {
    const cells = all[i];
    if (!cells.some((c) => c.trim())) continue;
    const v: Record<string, string> = {};
    map.forEach((key, col) => {
      const cell = (cells[col] ?? '').trim();
      if (cell && !samples[col]) samples[col] = cell.slice(0, 60);
      if (key && cell) v[key] = cell;
    });
    rows.push({ line: i + 1, v });
  }
  if (rows.length > MAX_ROWS) throw Object.assign(new Error('too_many_rows'), { statusCode: 400 });
  return { headings, mapping: map, rows, samples, headerLine: h + 1 };
}

// ── Making sense of cells ───────────────────────────────────────────────────

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const monthOf = (s: string) => { const i = MONTHS.indexOf(s.slice(0, 3).toLowerCase()); return i < 0 ? null : i + 1; };
const pad = (n: number) => String(n).padStart(2, '0');
const realDate = (y: number, m: number, d: number) => {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
};
const fullYear = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));

// A date as typed in a sheet -> yyyy-mm-dd, or null if it can't be read.
// Australian order (day first) unless told otherwise. A date with no year
// ("12 Nov") gets the most recent year that doesn't put it in the future.
export function parseDate(raw: string, dayFirst = true, today = new Date()): { iso: string | null; assumedYear: boolean } {
  let s = raw.trim().replace(/^[A-Za-z]{3,9},\s*/, '').replace(/[T\s]+\d{1,2}:\d{2}.*$/, '').trim();
  const none = { iso: null, assumedYear: false };
  if (!s) return none;
  const withYear = (y: number, m: number, d: number) => ({ iso: realDate(y, m, d), assumedYear: false });
  const noYear = (m: number, d: number) => {
    const ty = today.getFullYear();
    const thisYear = realDate(ty, m, d);
    const todayIso = `${ty}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
    const iso = thisYear && thisYear <= todayIso ? thisYear : realDate(ty - 1, m, d);
    return { iso, assumedYear: iso !== null };
  };
  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s))) return withYear(Number(m[1]), Number(m[2]), Number(m[3]));
  if ((m = /^(\d{1,2})[-/.](\d{1,2})(?:[-/.](\d{4}|\d{2}))?$/.exec(s))) {
    let d = Number(dayFirst ? m[1] : m[2]);
    let mo = Number(dayFirst ? m[2] : m[1]);
    if (mo > 12 && d <= 12) [d, mo] = [mo, d];   // the other order is the only one that makes sense
    return m[3] ? withYear(fullYear(m[3]), mo, d) : noYear(mo, d);
  }
  if ((m = /^(\d{1,2})(?:st|nd|rd|th)?[\s\-/.]+([A-Za-z]{3,9})\.?(?:[\s\-/.,]+(\d{4}|\d{2}))?$/.exec(s))) {
    const mo = monthOf(m[2]);
    if (!mo) return none;
    return m[3] ? withYear(fullYear(m[3]), mo, Number(m[1])) : noYear(mo, Number(m[1]));
  }
  if ((m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}|\d{2}))?$/.exec(s))) {
    const mo = monthOf(m[1]);
    if (!mo) return none;
    return m[3] ? withYear(fullYear(m[3]), mo, Number(m[2])) : noYear(mo, Number(m[2]));
  }
  // A bare number is how a spreadsheet stores a date (days since 30 Dec 1899).
  if (/^\d{5}$/.test(s) && Number(s) > 32000 && Number(s) < 75000) {
    const t = new Date(Date.UTC(1899, 11, 30) + Number(s) * 86400000);
    return withYear(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
  }
  return none;
}

// "$1,060,000", "1.06M", "850k" -> a number of dollars, or null.
export function parseMoney(raw: string): number | null {
  const s = raw.trim().toLowerCase().replace(/aud|\$|,|\s/g, '');
  const m = /^(\d+(?:\.\d+)?|\.\d+)(k|m|mil|million)?$/.exec(s);
  if (!m) return null;
  const n = Number(m[1]) * (m[2] === 'k' ? 1e3 : m[2] ? 1e6 : 1);
  return Number.isFinite(n) && n < 1e10 ? Math.round(n * 100) / 100 : null;
}

// Tick boxes and yes/no columns.
export function parseBool(raw: string): boolean | null {
  const s = raw.trim().toLowerCase();
  if (['yes', 'y', 'true', '1', 'x', '✓', '✔', 'done', 'confirmed', 'tick'].includes(s)) return true;
  if (['', 'no', 'n', 'false', '0', '-', '–', 'tbc', 'n/a', 'na'].includes(s)) return false;
  return null;
}

// Credit Analyst / Loan Processor names: a sheet's role marker after the name ("Sarina Das (CA)", "(LP)") is dropped.
export const dropRoleTag = (s: string) => s.replace(/\s*\((?:CA|LP)\)\s*/gi, ' ').replace(/\s+/g, ' ').trim();

// "John Smith" -> John / Smith. "John & Mary Smith" -> John & Mary / Smith.
// "Smith, John" -> John / Smith. One word -> first name only.
export function splitName(full: string): { first: string; last: string } {
  const s = full.replace(/\s+/g, ' ').trim();
  const comma = /^([^,]+),\s*(.+)$/.exec(s);
  if (comma) return { first: comma[2].trim(), last: comma[1].trim() };
  const i = s.lastIndexOf(' ');
  return i < 0 ? { first: s, last: '' } : { first: s.slice(0, i), last: s.slice(i + 1) };
}

// Keys used to spot the same person twice. Never shown, never stored.
export const nameKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9&]+/g, ' ').trim();
export const emailKey = (s: string) => s.trim().toLowerCase();
export function mobileKey(raw: string): string | null {
  let d = raw.replace(/\D/g, '');
  if (d.startsWith('61') && d.length === 11) d = '0' + d.slice(2);
  if (d.length === 9 && /^[2-478]/.test(d)) d = '0' + d;   // a sheet drops the leading zero from a number
  return d.length >= 8 ? d : null;
}
// Puts back the leading zero a sheet dropped, and leaves everything else as typed.
export const tidyPhone = (raw: string) => (/^\d{9}$/.test(raw.trim()) && /^[2-478]/.test(raw.trim()) ? '0' + raw.trim() : raw.trim());
export const looksLikeEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

// Collects notes about rows, keeping the first 60 to show and counting the rest.
export class Warnings {
  list: { line: number; text: string; tag?: string }[] = [];
  total = 0;
  add(line: number, text: string, tag?: string) { this.total++; if (this.list.length < 60) this.list.push({ line, text, ...(tag ? { tag } : {}) }); }
}
