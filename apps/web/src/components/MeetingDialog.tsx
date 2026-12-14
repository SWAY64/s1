import { useEffect, useRef, useState } from 'react';

// Meeting: set the title, time and note here, then open it as a new event in Outlook (Microsoft 365) with the
// ticked applicants invited. Nothing is sent or saved until you send it in Outlook.
export type Invitee = { id: string; name: string; email: string | null };

const LENGTHS: [number, string][] = [[30, '30 min'], [45, '45 min'], [60, '1 hr'], [90, '1.5 hr'], [120, '2 hr']];
const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
// Tomorrow, skipping the weekend.
const nextWorkday = () => { const d = new Date(); do d.setDate(d.getDate() + 1); while (d.getDay() === 0 || d.getDay() === 6); return ymd(d); };

// "Lending Session | Belinda Condon", or first names for two or more: "Lending Session | Belinda & Mark".
// "Tuesday - 15/12/2026".
export const dayLabel = (d: string) => {
  const [y, m, dd] = d.split('-').map(Number);
  return `${new Date(y, m - 1, dd).toLocaleDateString('en-AU', { weekday: 'long' })} - ${pad(dd)}/${pad(m)}/${y}`;
};

export const meetingTitle = (names: string[]) =>
  'Lending Session | ' + (names.length === 1 ? names[0] : names.map((n) => n.split(' ')[0]).join(' & '));

export const outlookUrl = (o: { subject: string; start: Date; mins: number; body: string; to: string[] }) => {
  const end = new Date(o.start.getTime() + o.mins * 60_000);
  return 'https://outlook.office.com/calendar/0/deeplink/compose?' + new URLSearchParams({
    subject: o.subject, startdt: o.start.toISOString(), enddt: end.toISOString(),
    ...(o.body.trim() ? { body: o.body.trim() } : {}), ...(o.to.length ? { to: o.to.join(',') } : {}),
  }).toString();
};

export function MeetingDialog({ people, onClose }: { people: Invitee[]; onClose: () => void }) {
  const [title, setTitle] = useState(() => meetingTitle(people.map((p) => p.name)));
  const [date, setDate] = useState(nextWorkday);
  const [time, setTime] = useState('10:00');
  const [mins, setMins] = useState(30);
  const [note, setNote] = useState('Meeting Link below – Looking forward to it!');
  const [off, setOff] = useState<Set<string>>(new Set());
  const box = useRef<HTMLDivElement>(null);
  const pick = useRef<HTMLInputElement>(null);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('input')?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', key); return () => removeEventListener('keydown', key);
  }, [onClose]);
  const to = people.filter((p) => p.email && !off.has(p.id)).map((p) => p.email!);
  const ready = !!title.trim() && !!date && !!time;
  const open = () => {
    const start = new Date(`${date}T${time}`);
    window.open(outlookUrl({ subject: title.trim(), start, mins, body: note, to }), '_blank', 'noopener,noreferrer');
    onClose();
  };
  return (
    <div className="pf-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} className="pf-dialog mt" role="dialog" aria-modal="true" aria-labelledby="mt-h">
        <h2 id="mt-h">New meeting</h2>
        <label className="field"><span>Title</span><input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <div className="mt-when">
          <div className="field mt-day"><span>Date</span>
            {/* Shows the day ("Tuesday - 15/12/2026"); a click opens the calendar. */}
            <button type="button" className="mt-datebtn" onClick={() => { const p = pick.current; if (!p) return; p.value = date; try { p.showPicker(); } catch { p.focus(); } }}>
              {dayLabel(date)}
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2" /><path d="M4 10h16M9 3v4M15 3v4" /></svg>
            </button>
            <input ref={pick} type="date" className="ffm-calpick" tabIndex={-1} aria-hidden="true" onChange={(e) => { if (e.target.value) setDate(e.target.value); }} />
          </div>
          <label className="field"><span>Start</span><input type="time" step={900} value={time} onChange={(e) => setTime(e.target.value)} /></label>
          <label className="field"><span>Length</span>
            <select value={mins} onChange={(e) => setMins(Number(e.target.value))}>{LENGTHS.map(([m, l]) => <option key={m} value={m}>{l}</option>)}</select></label>
        </div>
        <div className="field"><span>Invite</span>
          <ul className="share-list mt-who">{people.map((p) => (
            <li key={p.id}><label className={p.email ? '' : 'off'}>
              <input type="checkbox" disabled={!p.email} checked={!!p.email && !off.has(p.id)}
                onChange={(e) => setOff((s) => { const n = new Set(s); if (e.target.checked) n.delete(p.id); else n.add(p.id); return n; })} />
              <span><b>{p.name}</b><span>{p.email ?? 'No email'}</span></span>
            </label></li>))}
          </ul>
        </div>
        <label className="field"><span>Note</span><textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <footer><button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn primary" disabled={!ready} onClick={open}>Open in Outlook</button></footer>
      </div>
    </div>
  );
}
