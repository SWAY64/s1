// The Fact Find's answers as plain data (key → value), and the pure changes made to them.
// Kept apart from the page so they can be tested on their own (factfindVals.test.ts).
export type Vals = Record<string, string>;

// The applicant places in a Fact Find: 0 is them, 1 their spouse (when shown), 2+ more applicants.
export const colSlots = (o: Vals) => [0, ...((!!o['app.p_name']?.trim() || o['app.p#on'] === '1') && o['app.p#off'] !== '1' ? [1] : []),
  ...Array.from({ length: Number(o['app.more#'] ?? '0') }, (_, i) => 2 + i)];
// First home buyers: their full names (older Fact Finds saved first names only, still read).
export const isFhb = (o: Vals, n: string) => { const l = (o['app.fhb'] ?? '').split('|'); return !!n && (l.includes(n) || l.includes(n.split(' ')[0])); };
// One applicant place taken out: later places move up with their answers.
export const withoutCol = (o: Vals, slot: number): Vals => {
  // Where each place goes: this one away (-1); place 1 is its own, so only places after a removed 2+ move up.
  const move = (n: number) => (n === slot ? -1 : slot === 1 || n < slot ? n : n - 1);
  const next: Vals = {};
  for (const [k, val] of Object.entries(o)) {
    let m: RegExpMatchArray | null;
    if (slot === 1 && /^app\.p[_#]/.test(k)) continue;
    if ((m = k.match(/^app\.more\.(\d+)\.(.*)$/)) && slot >= 2) { const j = Number(m[1]); if (j !== slot - 2) next[`app.more.${j > slot - 2 ? j - 1 : j}.${m[2]}`] = val; continue; }
    if (/^app\.kids\.\d+\.of$/.test(k)) { const at = move(Number(val)); next[k] = String(at < 0 ? -1 : at); continue; }   // theirs: marked (-1), taken out below
    if ((m = k.match(/^emp\.(\d+)\.(.*)$/))) { const at = move(Number(m[1])); if (at >= 0) next[`emp.${at}.${m[2]}`] = val; continue; }
    if ((m = k.match(/^(debt|asset)\.(\d+)\.(.*)$/))) { const at = move(Number(m[2])); if (at >= 0) next[`${m[1]}.${at}.${m[3]}`] = val; continue; }   // their own debts and assets
    if ((m = k.match(/^app\.(rs|hh|pn|pnopen|dp|cit|citopen|living|livingopen)\.(\d+)$/))) {   // pn: their note; cit: citizenship; pnopen / citopen / dp: added from +
      const at = move(Number(m[2])); if (at >= 0) next[`app.${m[1]}.${at}`] = val; continue; }
    next[k] = val;
  }
  // Anyone married to them is now married to someone not applying.
  for (const [k, val] of Object.entries(next)) {
    const m = k.startsWith('app.rs.') ? val.match(/^(Married|De facto):(\d+)$/) : null;
    if (m) { const at = move(Number(m[2])); next[k] = at < 0 ? `${m[1]}:out` : `${m[1]}:${at}`; }
  }
  if (slot >= 2) next['app.more#'] = String(Math.max(0, Number(o['app.more#'] ?? '1') - 1));
  // Older dependants kept by household only: one nobody's left in goes to the primary's.
  const lived = new Set(colSlots(o).filter((n) => n !== slot).map((n) => next[`app.hh.${move(n)}`] || '1'));
  for (let i = 0; i < Number(next['app.kids#'] ?? '0'); i++) if (!lived.has(next[`app.kids.${i}.hh`] || '1')) next[`app.kids.${i}.hh`] = next['app.hh.0'] || '1';
  // Their own dependants (marked -1 above) go with them, never onto the primary (Sam, 12 Dec); Undo brings both back.
  let out = next;
  for (let i = Number(next['app.kids#'] ?? '0') - 1; i >= 0; i--) if (out[`app.kids.${i}.of`] === '-1') out = withoutRow(out, 'app.kids', i);
  return out;
};
// One row of a list (dependant, guarantor…) taken out: the ones after it move up.
export const withoutRow = (o: Vals, key: string, i: number): Vals => {
  const next: Vals = {};
  for (const [k, val] of Object.entries(o)) {
    if (!k.startsWith(key + '.')) { next[k] = val; continue; }
    const [idx, ...rest] = k.slice(key.length + 1).split('.');
    const j = Number(idx);
    if (j === i) continue;
    next[`${key}.${j > i ? j - 1 : j}.${rest.join('.')}`] = val;
  }
  next[`${key}#`] = String(Math.max(0, Number(o[`${key}#`] ?? '1') - 1));
  return next;
};

// The ticked Tax Return pills as words, one line per job ("Chris, tax return done: FY25, FY24"), for the notes.
export const taxReturnsText = (o: Vals, nameOf: (slot: number) => string): string[] => {
  const jobs = new Map<string, string[]>();
  for (const k of Object.keys(o).sort()) {   // taxable before taxable2: this year, then the one before
    const m = k.match(/^(emp\.\d+(?:\.src\.\d+)?)\.(taxable2?)#tr$/);
    if (!m || !o[k]) continue;
    const fy = (o[`${m[1]}.${m[2]}#fy`] ?? '').trim();
    jobs.set(m[1], [...(jobs.get(m[1]) ?? []), fy && fy !== 'FY' ? fy : m[2] === 'taxable' ? 'latest year' : 'previous year']);
  }
  return [...jobs].map(([job, years]) => `${nameOf(Number(job.split('.')[1]))}, tax return done: ${years.join(', ')}`);
};

// A property's details became free text, each in a box with its label (Sam, 12 Dec). Older answers are written out
// once ('#proptext'): Loan as lender | balance, Title from the picked split, Income from its lines
// (Notes stay as they are: a note box, as before). nameOf(place) gives an applicant's first name for "100% Chris".
export const propsAsText = (o: Vals, nameOf: (slot: number) => string): Vals => {
  if (o['#proptext']) return o;
  const next: Vals = { ...o, '#proptext': '1' };
  const dollars = (t: string) => (/^\d+(\.\d+)?$/.test(t.trim()) ? Number(t).toLocaleString('en-AU') : t.trim().replace(/^\$\s*/, ''));   // the box shows the $
  for (let i = 0; i < Number(o['asset.list#'] ?? '0'); i++) {
    const p = `asset.list.${i}.`, gv = (k: string) => (o[p + k] ?? '').trim(), put = (k: string, t: string) => { if (t) next[p + k] = t; else delete next[p + k]; };
    if (gv('value')) put('value', dollars(gv('value')));   // 750000 → 750,000
    // Loan: lender | balance; "Has a loan" / "Unencumbered" were picks, any other words go in as the lender.
    const was = /^(has a loan|unencumbered)$/i.test(gv('loan')) ? '' : gv('loan');
    put('lender', gv('lender') || was); put('owing', gv('owing') && dollars(gv('owing'))); delete next[p + 'loan'];
    const t = gv('title'), a = t.match(/^a(\d+)$/);
    put('title', t === 'split' ? '50/50' : a ? `100% ${nameOf(Number(a[1]))}` : t === 'other' ? gv('titlex') : t);
    delete next[p + 'titlex'];
    const n = Number(o[p + 'inc#'] ?? '0'), lines: string[] = [];
    for (let j = 0; j < n; j++) {
      const r = (k: string) => (o[`${p}inc.${j}.${k}`] ?? '').trim();
      const what = r('kind') === 'Other' ? r('kindx') : r('kind') || 'Rent';
      if (r('amt') || r('note')) lines.push([what, r('amt') && '$' + dollars(r('amt')) + (r('per') || '/week'), r('note') && `(${r('note')})`].filter(Boolean).join(' '));
    }
    for (const k of Object.keys(next)) if (k === p + 'inc#' || k.startsWith(p + 'inc.')) delete next[k];
    if (lines.length) put('inc', lines.join('; '));
  }
  return next;
};

// An amount typed as free text: "$750,000", "750k", "1.2m" (anything else isn't one: null).
export const amountOf = (t: string): number | null => {
  const m = t.replace(/[$,\s]/g, '').match(/^(\d+(?:\.\d+)?)(k|m)?$/i);
  return m ? Number(m[1]) * (m[2] ? (m[2].toLowerCase() === 'k' ? 1e3 : 1e6) : 1) : null;
};
// Usable equity in a property: 80% of its value, less what's owing on it (Sam, 12 Dec). Null until both are amounts.
export const usableEquity = (value: string, owing: string): number | null => {
  const v = amountOf(value), o = amountOf(owing);
  return v === null || o === null ? null : Math.round(v * 0.8 - o);
};

// Gross rental yield (Sam, 15 Dec): the rent a year over the property's value, as a %. The rent is typed freely:
// "650/w", "$650/wk rent", "650 pw", "2,800/m", "$2.8k pcm", "33,800 pa", "650 per week"; with no period it's a week's
// rent, unless it's $5,000 or more (then a year's). Null until both are amounts.
export const rentPerYear = (inc: string): number | null => {
  const t = inc.toLowerCase();
  const m = /(\d[\d,]*(?:\.\d+)?)\s*(k\b)?/.exec(t);
  if (!m) return null;
  const amt = Number(m[1].replace(/,/g, '')) * (m[2] ? 1e3 : 1);
  const rest = ' ' + t.slice(m.index + m[0].length).replace(/[/.]/g, ' ');
  const has = (words: string) => new RegExp(`\\s(?:${words})\\b`).test(rest);
  const f = has('fn|fortnight|fortnightly|pf|p f') ? 26 : has('w|wk|wks|week|weekly|pw|p w') ? 52
    : has('m|mth|mo|month|monthly|pm|pcm|cm|p m') ? 12 : has('y|yr|year|yearly|pa|p a|annum|annual|annually|a') ? 1 : amt >= 5000 ? 1 : 52;
  return amt * f;
};
export const rentalYield = (value: string, inc: string): number | null => {
  const v = amountOf(value), r = rentPerYear(inc);
  return v && r !== null ? Math.round((r / v) * 10000) / 100 : null;
};

// An amount typed with how often it's paid: "591.17 /f", "600pw", "2,000 per term" (a plain "5k" or "1.2m" isn't).
export const hasPeriod = (t: string) => /\/|(?<![a-z])(?:p\.?[wfma]|pcm|per|w|f|y|fn|wks?|mths?|yrs?|week(?:ly)?|fortnight(?:ly)?|month(?:ly)?|quarter(?:ly)?|term|year(?:ly)?|annum|annual(?:ly)?)(?![a-z])/i.test(t);

// When a role started, from what was typed in Tenure (Sam, 12 Dec): "15/03/2024", "15/3/24", "3/2024", "11/26",
// "Nov 26", "November 2026", "2024". Two-digit years are 2000s. null when it isn't a date.
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const yearOf = (y: string) => (y.length === 2 ? 2000 + +y : +y);
const startOf = (t: string): Date | null => {
  const s = t.trim().toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ');
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(s);
  if (m) { const d = new Date(yearOf(m[3]), +m[2] - 1, +m[1]); return d.getMonth() === +m[2] - 1 ? d : null; }
  if ((m = /^(\d{1,2})\/(\d{2}|\d{4})$/.exec(s)) && +m[1] >= 1 && +m[1] <= 12) return new Date(yearOf(m[2]), +m[1] - 1, 1);
  if ((m = /^([a-z]{3})[a-z]* '?(\d{2}|\d{4})$/.exec(s)) && MONTHS.includes(m[1])) return new Date(yearOf(m[2]), MONTHS.indexOf(m[1]), 1);
  if ((m = /^(\d{4})$/.exec(s)) && +m[1] > 1900) return new Date(+m[1], 0, 1);
  return null;
};
// How long in a role, in months, from what was typed in Tenure: a start date (above) or a length ("2yrs", "6 months",
// "1.5 years", "18m", "2y 3m"). null when it can't tell. A date in the future is null too.
export const tenureMonths = (t: string, now = new Date()): number | null => {
  const s = t.trim().toLowerCase();
  if (!s) return null;
  const d = startOf(s);
  if (d) {
    let n = (now.getFullYear() - d.getFullYear()) * 12 + now.getMonth() - d.getMonth();
    if (now.getDate() < d.getDate()) n--;
    return n < 0 ? null : n;
  }
  const y = /(\d+(?:\.\d+)?)\s*(?:y|yr|yrs|year|years)\b/.exec(s), mo = /(\d+(?:\.\d+)?)\s*(?:m|mo|mos|mth|mths|month|months)\b/.exec(s);
  if (!y && !mo) return /^\d+(?:\.\d+)?$/.test(s) ? Math.round(+s * 12) : null;   // a bare number: years
  return Math.round((y ? +y[1] * 12 : 0) + (mo ? +mo[1] : 0));
};
// Is that a start date (so the time since is shown beside it)?
export const isStartDate = (t: string) => !!startOf(t);

// Email spelling hint (Sam, 12 Dec): the address as it was probably meant, or null. Fixes a misspelt common provider
// ("gmial.com", "oitlook.com") and a name in it that's one letter off the applicant's ("sarah.gren" for Sarah Green).
// Short names, down to two letters ("Way", "Wu"; Sam, 13 Dec): a letter changed, missing, added or swapped too, but only
// where it sits beside their other name or at an end ("samwad", "samwy" for Sam Way), and never down to a lone letter
// (an initial, as in "samw", is left alone). Short names turn up by chance otherwise.
// Only a hint: nothing is looked up or sent anywhere.
const MAIL_DOMAINS = ['gmail.com', 'outlook.com', 'outlook.com.au', 'hotmail.com', 'hotmail.com.au', 'live.com', 'live.com.au',
  'yahoo.com', 'yahoo.com.au', 'icloud.com', 'me.com', 'bigpond.com', 'bigpond.net.au', 'optusnet.com.au', 'protonmail.com'];
// Letters added, dropped, changed or swapped ("grene" → "green" is one).
const editDist = (a: string, b: string) => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i ? (j ? 0 : i) : j)));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
};
export const emailHint = (email: string, name = ''): string | null => {
  const m = /^([^@\s]+)@([^@\s]+\.[^@\s]+)$/.exec(email.trim().toLowerCase());
  if (!m) return null;
  let [, local, domain] = m;
  if (!MAIL_DOMAINS.includes(domain)) {
    const near = MAIL_DOMAINS.map((d) => [d, editDist(domain, d)] as const).filter(([, n]) => n <= 2).sort((a, b) => a[1] - b[1])[0];
    if (near) domain = near[0];
  }
  const parts = name.toLowerCase().split(/[^a-z]+/).filter((p) => p.length >= 2);
  for (const part of parts) {
    if (local.includes(part)) continue;
    const short = part.length <= 3;
    // a short one: right after or before another of their names in the address, or at its start or end
    const placed = (i: number, len: number) => !short || i === 0 || i + len === local.length
      || parts.some((o) => o !== part && (local.slice(0, i).endsWith(o) || local.slice(i + len).startsWith(o)));
    let done = false;
    for (const len of [part.length, part.length - 1, part.length + 1].filter((n) => n >= 2))
      for (let i = 0; i + len <= local.length && !done; i++)
        if (/^[a-z]+$/.test(local.slice(i, i + len)) && editDist(local.slice(i, i + len), part) === 1 && placed(i, len)) { local = local.slice(0, i) + part + local.slice(i + len); done = true; }
  }
  const out = `${local}@${domain}`;
  return out === email.trim().toLowerCase() ? null : out;
};
