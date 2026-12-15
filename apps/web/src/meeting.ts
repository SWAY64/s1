// The Meeting pop-up's plain helpers (no page code, so they can be tested on their own).
export const LENGTHS: [number, string][] = [[30, '30 min'], [45, '45 min'], [60, '1 hr'], [90, '1.5 hr'], [120, '2 hr']];
export const pad = (n: number) => String(n).padStart(2, '0');
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
// Tomorrow, skipping the weekend.
export const nextWorkday = () => { const d = new Date(); do d.setDate(d.getDate() + 1); while (d.getDay() === 0 || d.getDay() === 6); return ymd(d); };

// "Tuesday - 15/12/2026".
export const dayLabel = (d: string) => {
  const [y, m, dd] = d.split('-').map(Number);
  return `${new Date(y, m - 1, dd).toLocaleDateString('en-AU', { weekday: 'long' })} - ${pad(dd)}/${pad(m)}/${y}`;
};

// "Lending Session | Belinda Condon", or first names for two or more: "Lending Session | Belinda & Mark".
export const meetingTitle = (names: string[]) =>
  'Lending Session | ' + (names.length === 1 ? names[0] : names.map((n) => n.split(' ')[0]).join(' & '));

export const outlookUrl = (o: { subject: string; start: Date; mins: number; body: string; to: string[] }) => {
  const end = new Date(o.start.getTime() + o.mins * 60_000);
  return 'https://outlook.office.com/calendar/0/deeplink/compose?' + new URLSearchParams({
    subject: o.subject, startdt: o.start.toISOString(), enddt: end.toISOString(),
    ...(o.body.trim() ? { body: o.body.trim() } : {}), ...(o.to.length ? { to: o.to.join(',') } : {}),
  }).toString();
};

// Australian time zones by state. The meeting time is typed in the client's state; Sam is in Brisbane (no daylight
// saving), so when they differ the pop-up shows the Brisbane time too.
export const ZONES: [string, string][] = [['QLD', 'Australia/Brisbane'], ['NSW', 'Australia/Sydney'], ['ACT', 'Australia/Sydney'], ['VIC', 'Australia/Melbourne'],
  ['TAS', 'Australia/Hobart'], ['SA', 'Australia/Adelaide'], ['NT', 'Australia/Darwin'], ['WA', 'Australia/Perth']];
export const HOME = 'QLD';
export const zoneOf = (state?: string | null) => ZONES.find(([k]) => k === state?.trim().toUpperCase())?.[0] ?? HOME;
const tzName = (st: string) => ZONES.find(([k]) => k === st)?.[1] ?? 'Australia/Brisbane';
// Minutes a zone is ahead of UTC at a moment.
const aheadBy = (at: number, tz: string) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
    .formatToParts(new Date(at)).map((x) => [x.type, x.value]));
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - Math.floor(at / 60_000) * 60_000) / 60_000;
};
// The moment a date and time in a state happen ("2026-12-15", "10:00", "NSW").
export const startIn = (date: string, time: string, st: string) => {
  const [y, m, d] = date.split('-').map(Number), [h, mi] = time.split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, h, mi), tz = tzName(st);
  let at = wall - aheadBy(wall, tz) * 60_000;
  at = wall - aheadBy(at, tz) * 60_000;   // again, in case daylight saving starts or ends in between
  return new Date(at);
};
// "9:00 am": a moment as the clock reads in a state.
export const clockIn = (at: Date, st: string) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tzName(st), hourCycle: 'h23', hour: 'numeric', minute: 'numeric' }).formatToParts(at).map((x) => [x.type, x.value]));
  return timeLabel(`${p.hour}:${p.minute}`);
};

export const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// "10am", "10:30am": minutes only when there are some.
export const timeLabel = (t: string) => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}${m ? ':' + pad(m) : ''}${h < 12 ? 'am' : 'pm'}`; };
// For the note: "30mins", "1hr", "1.5hrs".
export const lenLabel = (m: number) => (m < 60 ? `${m}mins` : m === 60 ? '1hr' : `${m / 60}hrs`);
// For the note: "<b>Tuesday</b> - 15 Dec 26".
export const noteDay = (d: string) => {
  const [y, m, dd] = d.split('-').map(Number), at = new Date(y, m - 1, dd);
  return `<b>${at.toLocaleDateString('en-AU', { weekday: 'long' })}</b> - ${dd} ${at.toLocaleDateString('en-AU', { month: 'short' }).slice(0, 3)} ${String(y).slice(2)}`;
};
// The Fact Find's Meeting Booked row: "Tue 15/12/26", with ", 10am" once there's a time.
export const shortWhen = (d: string, t = '') => {
  const [y, m, dd] = d.split('-').map(Number);
  return `${new Date(y, m - 1, dd).toLocaleDateString('en-AU', { weekday: 'short' }).slice(0, 3)} ${pad(dd)}/${pad(m)}/${pad(y % 100)}${t ? ', ' + timeLabel(t) : ''}`;
};
// Docs are back 48 hours before the meeting: two days earlier, the same time on the clock.
export const docsBackBy = (d: string) => { const [y, m, dd] = d.split('-').map(Number); return ymd(new Date(y, m - 1, dd - 2)); };
// The time dropdown: every quarter hour on a 12-hour clock, from 7:00 round to 6:45 (the working day first).
export const CLOCKS = Array.from({ length: 48 }, (_, i) => `${((Math.floor(i / 4) + 6) % 12) + 1}:${pad((i % 4) * 15)}`);
// "14:30" as the dropdown shows it: 2:30 and pm.
export const clock12 = (t: string) => { const [h, m] = t.split(':').map(Number); return { clock: `${h % 12 || 12}:${pad(m)}`, pm: h >= 12 }; };
// And back. pm left out (first pick): the likely half of the day, 7:00 to 11:45 am, 12:00 to 6:45 pm.
export const clock24 = (clock: string, pm?: boolean) => {
  const [h, m] = clock.split(':').map(Number);
  return `${pad((h % 12) + ((pm ?? (h === 12 || h < 7)) ? 12 : 0))}:${pad(m)}`;
};
// A new time picked over an old one: am or pm stays only if it was changed from the likely one (7:00 pm to 7:30 stays pm;
// 10:30 am to 2:15 becomes pm).
export const repick = (was: string, clock: string) => { const o = was ? clock12(was) : null; return clock24(clock, o && clock24(o.clock) !== was ? o.pm : undefined); };
