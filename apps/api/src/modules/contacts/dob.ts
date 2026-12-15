// A contact's DOB, as the contact page and Fact Find save it (Sam, 15 Dec 2026): a full date (1988-07-14), a month
// and year (1988-07), a year (1988), or an age with the month it was given (34y@2026-12, 18m@2026-12). No future dates.
export function okDob(v: string): boolean {
  const now = new Date(), today = now.toISOString().slice(0, 10), y = now.getUTCFullYear();
  const age = /^(\d{1,3})[ym]@(\d{4})-(\d{2})$/.exec(v);
  if (age) return +age[1] <= 130 && +age[2] >= 2000 && +age[2] <= y && +age[3] >= 1 && +age[3] <= 12;
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(v);
  if (!m || +m[1] < 1900 || +m[1] > y) return false;
  if (m[2] && (+m[2] < 1 || +m[2] > 12)) return false;
  if (m[3]) { const d = new Date(v + 'T00:00:00Z'); return d.getUTCDate() === +m[3] && v <= today; }
  return true;
}
