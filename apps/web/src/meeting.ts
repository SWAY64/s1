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

export const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const timeLabel = (t: string) => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${pad(m)} ${h < 12 ? 'am' : 'pm'}`; };
export const lenLabel = (m: number) => LENGTHS.find(([x]) => x === m)?.[1] ?? `${m} min`;
