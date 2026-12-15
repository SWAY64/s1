import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { withTags } from '../notes';
import { toast } from '../toast';
import { PersonPicker } from './PersonPicker';
import { TimePick } from './TimePick';
import { HOME, LENGTHS, USUAL, ZONES, clockIn, dayLabel, esc, lenLabel, meetingTitle, nextWorkday, noteDay, outlookUrl, startIn, timeLabel, zoneOf } from '../meeting';

// Meeting: set the title, time and note here, then open it as a new event in Outlook (Microsoft 365) with the
// ticked applicants invited. Nothing is sent until you send it in Outlook. Back in S1 the pop-up asks if it was
// booked: yes adds a Meeting note on the person (tagging the other applicants invited, so it shows on their pages too).
export type Invitee = { id: string; name: string; email: string | null; role?: string };   // role: Guarantor, Wife… (people suggested, not on the deal)

// Opened from a Fact Find (its Schedule Meeting button): that opportunity, when the meeting is, and its applicants, those
// not linked to a contact too (id "ff:…": invited like anyone, but there's no contact to tag).
export type FromFactFind = { rec: string; date: string; time: string; people: Invitee[] };

// The deal's applicants start ticked. Under them, guarantors and their connections, unticked (one tick adds them),
// and a search to add anyone else.
export function MeetingDialog({ id, people, extra = [], state, when, onClose }: { when?: { date: string; time: string }; id: string; people: Invitee[]; extra?: Invitee[]; state?: string | null; onClose: () => void }) {
  const [zone, setZone] = useState(() => zoneOf(state));
  const qc = useQueryClient();
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState(() => meetingTitle(people.map((p) => p.name)));
  const [date, setDate] = useState(() => when?.date || nextWorkday());
  const [time, setTime] = useState(when?.time || USUAL);
  const [mins, setMins] = useState(30);
  const [note, setNote] = useState('Meeting Link below – Looking forward to it!');
  const [on, setOn] = useState<Set<string>>(() => new Set(people.filter((p) => p.email).map((p) => p.id)));
  const [found, setFound] = useState<Invitee[]>([]);   // added by search
  const all = [...people, ...extra.filter((x) => !people.some((p) => p.id === x.id)), ...found];
  const tick = (pid: string, yes: boolean) => setOn((s) => { const n = new Set(s); if (yes) n.add(pid); else n.delete(pid); return n; });
  const addFound = async (p: { id: string; name: string }, email: string | null) => {
    if (all.some((x) => x.id === p.id)) return tick(p.id, true);
    let mail = email;
    if (!mail) { try { mail = (await api<{ email: string | null }>(`/api/contacts/${p.id}`)).email; } catch { /* shown as No email */ } }
    setFound((f) => [...f, { id: p.id, name: p.name, email: mail?.trim() || null }]);
    if (mail?.trim()) tick(p.id, true);
  };
  const box = useRef<HTMLDivElement>(null);
  const pick = useRef<HTMLInputElement>(null);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('input')?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', key); return () => removeEventListener('keydown', key);
  }, [onClose]);
  const invited = all.filter((p) => p.email && on.has(p.id));
  const to = [...new Set(invited.map((p) => p.email!))];
  const ready = !!title.trim() && !!date && !!time;
  // The time back home (Brisbane), when the client is in another state and their clock differs.
  const home = ready && zone !== HOME && clockIn(startIn(date, time, zone), HOME) !== timeLabel(time) ? clockIn(startIn(date, time, zone), HOME) : '';
  const open = () => {
    const start = startIn(date, time, zone);
    window.open(outlookUrl({ subject: title.trim(), start, mins, body: note, to }), '_blank', 'noopener,noreferrer');
    setSent(true);
  };
  const book = async () => {
    setBusy(true);
    const others = invited.filter((p) => p.id !== id && !p.id.startsWith('ff:')).map((p) => ({ kind: 'c' as const, id: p.id, label: p.name }));
    // The header reads "Meeting Booked" (its note type). Then the title in bold, the day and time, and who was invited,
    // a blank line between each: "Tuesday - 15 Dec 26 @ 10am (30mins)".
    const when = `${noteDay(date)} @ ${timeLabel(time)}${zone !== HOME ? ` ${zone}` + (home ? ` (${home} ${HOME})` : '') : ''} (${lenLabel(mins)})`;
    const body = withTags(others, [`<p><b>${esc(title.trim())}</b></p>`, `<p>${when}</p>`,
      ...(invited.length ? [`<p><b>Invited:</b> ${esc(invited.map((p) => p.name).join(', '))}</p>`] : [])].join('<p><br></p>'));
    try {
      const n = await api<{ id: string }>(`/api/contacts/${id}/notes`, { method: 'POST', json: { body, type: 'booked' } });
      const refresh = () => { for (const k of [['cnotes'], ['activity']]) void qc.invalidateQueries({ queryKey: k }); };
      refresh();
      toast('Meeting Booked note added', async () => { await api(`/api/contacts/${id}/notes/${n.id}`, { method: 'DELETE' }); refresh(); });
      onClose();
    } catch { toast('Couldn’t add the note. Try again.'); setBusy(false); }
  };
  if (sent) return (
    <div className="pf-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} className="pf-dialog mt-ask" role="dialog" aria-modal="true" aria-labelledby="mt-h">
        <h2 id="mt-h">Meeting Booked?</h2>
        <footer>
          <button type="button" className="btn mt-thumb" aria-label="Not sent" title="Not sent" onClick={onClose}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M17 14V2" /><path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z" /></svg>
          </button>
          <button type="button" className="btn primary mt-thumb" aria-label="Yes, booked" title="Yes, booked" disabled={busy} onClick={() => void book()}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7 10v12" /><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" /></svg>
          </button>
        </footer>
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
          <div className="field mt-start"><span>Start</span><TimePick value={time} label="Start" onChange={setTime} /></div>
          <label className="field"><span>Length</span>
            <select value={mins} onChange={(e) => setMins(Number(e.target.value))}>{LENGTHS.map(([m, l]) => <option key={m} value={m}>{l}</option>)}</select></label>
          <label className="field"><span>Time zone</span>
            <select value={zone} onChange={(e) => setZone(e.target.value)}>{ZONES.map(([k]) => <option key={k} value={k}>{k}</option>)}</select></label>
          {home && <div className="mt-home">{home} in {HOME}</div>}
        </div>
        <div className="field"><span>Invite</span>
          <ul className="share-list mt-who">{all.map((p) => (
            <li key={p.id}><label className={p.email ? '' : 'off'}>
              <input type="checkbox" disabled={!p.email} checked={!!p.email && on.has(p.id)} onChange={(e) => tick(p.id, e.target.checked)} />
              <span><b>{p.name}</b><span>{[p.role, p.email ?? 'No email'].filter(Boolean).join(' · ')}</span></span>
            </label></li>))}
          </ul>
          <div className="mt-find">
            {/* Person + icon and "Add Participants" until you type; both go as the search starts. */}
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0M19 8v6M16 11h6" /></svg>
            <PersonPicker value={null} create={false} placeholder="Add Participants" onClear={() => {}}
            onPick={(p, hit) => void addFound(p, hit.email)} /></div>
        </div>
        <label className="field"><span>Note</span><textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <footer><button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn primary" disabled={!ready} onClick={open}>Open in Outlook</button></footer>
      </div>
    </div>
  );
}
