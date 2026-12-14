import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { withTags } from '../notes';
import { toast } from '../toast';
import { HOME, LENGTHS, ZONES, clockIn, dayLabel, esc, lenLabel, meetingTitle, nextWorkday, outlookUrl, startIn, timeLabel, zoneOf } from '../meeting';

// Meeting: set the title, time and note here, then open it as a new event in Outlook (Microsoft 365) with the
// ticked applicants invited. Nothing is sent until you send it in Outlook. Back in S1 the pop-up asks if it was
// booked: yes adds a Meeting note on the person (tagging the other applicants invited, so it shows on their pages too).
export type Invitee = { id: string; name: string; email: string | null };

export function MeetingDialog({ id, people, state, onClose }: { id: string; people: Invitee[]; state?: string | null; onClose: () => void }) {
  const [zone, setZone] = useState(() => zoneOf(state));
  const qc = useQueryClient();
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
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
  // The time back home (Brisbane), when the client is in another state and their clock differs.
  const home = ready && zone !== HOME && clockIn(startIn(date, time, zone), HOME) !== timeLabel(time) ? clockIn(startIn(date, time, zone), HOME) : '';
  const open = () => {
    const start = startIn(date, time, zone);
    window.open(outlookUrl({ subject: title.trim(), start, mins, body: note, to }), '_blank', 'noopener,noreferrer');
    setSent(true);
  };
  const invited = people.filter((p) => p.email && !off.has(p.id));
  const book = async () => {
    setBusy(true);
    const others = invited.filter((p) => p.id !== id).map((p) => ({ kind: 'c' as const, id: p.id, label: p.name }));
    const body = withTags(others, `<p><b>Meeting Booked</b></p><p>${esc(title.trim())}</p><p>${dayLabel(date)}, ${timeLabel(time)}${zone !== HOME ? ` ${zone}` + (home ? ` (${home} ${HOME})` : '') : ''} (${lenLabel(mins)})</p>`
      + (invited.length ? `<p>Invited: ${esc(invited.map((p) => p.name).join(', '))}</p>` : ''));
    try {
      const n = await api<{ id: string }>(`/api/contacts/${id}/notes`, { method: 'POST', json: { body, type: 'meeting' } });
      const refresh = () => { for (const k of [['cnotes'], ['activity']]) void qc.invalidateQueries({ queryKey: k }); };
      refresh();
      toast('Meeting Booked note added', async () => { await api(`/api/contacts/${id}/notes/${n.id}`, { method: 'DELETE' }); refresh(); });
      onClose();
    } catch { toast('Couldn’t add the note. Try again.'); setBusy(false); }
  };
  if (sent) return (
    <div className="pf-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} className="pf-dialog" role="dialog" aria-modal="true" aria-labelledby="mt-h">
        <h2 id="mt-h">Meeting booked?</h2>
        <p>If you sent the invite in Outlook, a Meeting Booked note goes on their activity.</p>
        <footer><button type="button" className="btn" onClick={onClose}>Not sent</button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void book()}>{busy ? 'Adding…' : 'Yes, booked'}</button></footer>
      </div>
    </div>
  );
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
          <label className="field"><span>Time zone</span>
            <select value={zone} onChange={(e) => setZone(e.target.value)}>{ZONES.map(([k]) => <option key={k} value={k}>{k}</option>)}</select></label>
          {home && <div className="mt-home">{home} in {HOME}</div>}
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
