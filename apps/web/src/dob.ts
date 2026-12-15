// Dates of birth that can be a full date, a month and year, a year, or an age (kept with the month it was given,
// so it grows). Shared by the Fact Find and the contact page's DOB (moved out of FactFind.tsx 15 Dec 2026).

// Age from a date of birth, short, in years to one decimal (Sam, 12 Dec): "2yrs", "16.8yrs", "1.1yrs", "0.4yrs". With just a month and year it
// counts from the 1st; with just the year it's about right ("~5yrs", taking them as born mid-year).
// An age typed instead of a date ("12yrs", "12", "18 months"): kept with the month it was given (12y@2026-12),
// so it grows with time.
export const AGE = /^(\d{1,3})([ym])@(\d{4})-(\d{2})$/;
export function ageIn(text: string) {
  const m = text.trim().toLowerCase().match(/^(\d{1,2})\s*(y|yo|yr|yrs|year|years|m|mo|mos|mth|mths|month|months)?\.?$/);
  if (!m) return '';
  const d = new Date();
  return `${+m[1]}${m[2]?.startsWith('m') ? 'm' : 'y'}@${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
// How old, in months, from an age typed in (the months since it was given added on).
export function ageMonths(v: string) {
  const m = AGE.exec(v);
  if (!m) return -1;
  const now = new Date();
  return +m[1] * (m[2] === 'y' ? 12 : 1) + (now.getFullYear() - +m[3]) * 12 + now.getMonth() + 1 - +m[4];
}
// What a DOB box holds: a date (or year / month and year) or an age.
export const dobOf = (t: string) => ageIn(t) || dateOf(t);
// The other half of a DOB box, shown beside it: the age for a date, roughly when they were born for an age.
export function dobCalc(v: string) {
  return AGE.test(v) ? `Born ~${bornYear(v)}` : ageOf(v);
}
// Roughly the year born, from an age typed in.
export function bornYear(v: string) {
  const m = AGE.exec(v);
  return m ? new Date(+m[3], +m[4] - 1 - (+m[1] * (m[2] === 'y' ? 12 : 1))).getFullYear() : 0;
}
// For Copy for EFFI: "DOB 02/04/2019, 7yrs 8months", "DOB 2014, ~12yrs" or "12yrs, born ~2014".
export const dobBits = (v: string) => !v ? [] : AGE.test(v) ? [ageOf(v), dobCalc(v).toLowerCase()] : [`DOB ${DATE_SHOW(v)}`, ageOf(v)].filter(Boolean);
export function ageOf(dob: string) {
  const now = new Date();
  if (AGE.test(dob)) { const t = ageMonths(dob); return dob.includes('m@') && t < 24 ? yrs(t) : yrs(Math.floor(t / 12) * 12); }
  if (/^\d{4}$/.test(dob)) { const y = now.getFullYear() - +dob - (now.getMonth() < 6 ? 1 : 0); return y < 0 ? '' : y < 1 ? 'Under 1yr' : `~${y}yr${y === 1 ? '' : 's'}`; }
  if (/^\d{4}-\d{2}$/.test(dob)) dob += '-01';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return '';
  const b = new Date(dob + 'T00:00');
  let m = (now.getFullYear() - b.getFullYear()) * 12 + now.getMonth() - b.getMonth();
  if (now.getDate() < b.getDate()) m--;
  if (m < 0) return '';
  return yrs(m);
}
// Months as years to one decimal: 400 → "33.3yrs", 396 → "33yrs", 12 → "1yr".
export function yrs(months: number) {
  const t = (Math.floor((months / 12) * 10) / 10).toFixed(1).replace(/\.0$/, '');
  return `${t}yr${t === '1' ? '' : 's'}`;
}

// A date that can be just a year (2021) or a month and year (03/2021), as well as a full date. Typed as DD/MM/YYYY
// (or just the digits: 14062019, 032021, 2021), or picked from the calendar. Saved as yyyy, yyyy-mm or yyyy-mm-dd.
export const DATE_SHOW = (v: string) => { if (AGE.test(v)) return ageOf(v); const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec(v); return m ? [m[3], m[2], m[1]].filter(Boolean).join('/') : v; };
export function dateOf(text: string) {
  const t = text.trim(), now = new Date().getFullYear();
  const okY = (y: string) => +y >= 1900 && +y <= now + 1;
  const pad = (n: string) => n.padStart(2, '0');
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t) ?? /^(\d{2})(\d{2})(\d{4})$/.exec(t);
  if (m) {
    const d = new Date(+m[3], +m[2] - 1, +m[1]);
    return okY(m[3]) && d.getMonth() === +m[2] - 1 && d.getDate() === +m[1] ? `${m[3]}-${pad(m[2])}-${pad(m[1])}` : '';
  }
  m = /^(\d{1,2})\/(\d{4})$/.exec(t) ?? /^(\d{2})(\d{4})$/.exec(t);
  if (m) return okY(m[2]) && +m[1] >= 1 && +m[1] <= 12 ? `${m[2]}-${pad(m[1])}` : '';
  m = /^(?:\/*)(\d{4})$/.exec(t);
  return m && okY(m[1]) ? m[1] : '';
}

// The contact page's DOB, in whole years as it always was: "14 Jul 1988 · 38", "Jul 1988 · 38", "1988 · ~38", or for an
// age typed in "~1992 · 34" (it grows with time).
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function dobShow(v: string) {
  if (!v) return '';
  if (AGE.test(v)) return `~${bornYear(v)} · ${Math.floor(ageMonths(v) / 12)}`;
  const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec(v);
  if (!m) return v;
  const now = new Date(), mon = m[2] ? +m[2] - 1 : 6, dd = m[3] ? +m[3] : 1;
  const age = now.getFullYear() - +m[1] - (now < new Date(now.getFullYear(), mon, dd) ? 1 : 0);
  const when = [m[3] && String(+m[3]), m[2] && MON[+m[2] - 1], m[1]].filter(Boolean).join(' ');
  return age < 0 ? when : `${when} · ${m[2] ? '' : '~'}${age}`;
}
// What the DOB box holds while being changed: the date as typed (14/07/1988), or the age ("34yrs").
export const dobEdit = (v: string) => (v ? DATE_SHOW(v) : '');
