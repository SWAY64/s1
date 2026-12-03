import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, type ContactDetail } from '../api';
import { AutoFill } from './AutoFill';
import type { Found } from '../autofill';
import { toast } from '../toast';

// Auto-Fill on someone who's already in S1: paste a screenshot or message and
// see what it would change (a new mobile, an email, their birthday…), each
// against what's there now. Tick what to apply. Blanks are ticked to fill;
// anything that would replace a detail starts unticked.
type Change = { key: string; label: string; now: string; next: string; show?: (v: string) => string };
const dateText = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });

export function AutoFillUpdate({ c, onClose }: { c: ContactDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const [changes, setChanges] = useState<Change[] | null>(null);
  const [on, setOn] = useState<Record<string, boolean>>({});
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('.autofill')?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', key); return () => removeEventListener('keydown', key);
  }, [onClose]);

  const found = (f: Found) => {
    const cur = (v: string | null) => (v ?? '').trim();
    const list: Change[] = [];
    const add = (key: string, label: string, now: string | null, next: string, show?: (v: string) => string) => {
      if (next && next.toLowerCase() !== cur(now).toLowerCase()) list.push({ key, label, now: cur(now), next, show });
    };
    add('firstName', 'First name', c.first_name, f.firstName);
    add('lastName', 'Last name', c.last_name, f.lastName);
    add('mobile', 'Mobile', c.mobile, f.mobile);
    if (f.phone && f.phone !== f.mobile) add('phone', 'Phone', c.phone, f.phone);
    add('email', 'Email', c.email, f.email);
    // A company record (just its name): the company itself, so the company line doesn't apply; its website does.
    const firm = !c.last_name.trim() && c.business?.trim().toLowerCase() === c.first_name.trim().toLowerCase();
    if (!firm) add('business', 'Company', c.business, f.company);
    if (firm) add('website', 'Website', c.website, f.website || f.guess.website);
    else add('position', 'Position', c.position, f.title.slice(0, 60));
    add('birthday', 'Birthday', c.birthday, f.birthday, dateText);
    setChanges(list);
    setOn(Object.fromEntries(list.map((x) => [x.key, !x.now])));
    setNote(f.note);
    return list.length ? `Found ${list.length} detail${list.length > 1 ? 's' : ''} to update. Tick what to apply.` : f.note ? 'No new details, but there’s a note you can add.' : 'Nothing new in that.';
  };

  const picked = (changes ?? []).filter((x) => on[x.key]);
  const apply = async () => {
    setBusy(true);
    try {
      if (picked.length) await api(`/api/contacts/${c.id}`, { method: 'PATCH', json: Object.fromEntries(picked.map((x) => [x.key, x.next])) });
      if (on.__note && note.trim()) await api(`/api/contacts/${c.id}/notes`, { method: 'POST', json: { body: note.trim().slice(0, 4000) } });
      for (const k of ['contact', 'contacts', 'search', 'dupes', 'dupe-ids', 'cnotes', 'pipeline']) qc.invalidateQueries({ queryKey: [k] });
      const n = picked.length;
      toast([n && `${n} detail${n > 1 ? 's' : ''} updated`, on.__note && note.trim() && 'note added'].filter(Boolean).join(', ').replace(/^./, (ch) => ch.toUpperCase()));
      onClose();
    } catch { toast('Couldn’t update. Check the details and try again.'); setBusy(false); }
  };

  const name = `${c.first_name} ${c.last_name}`.trim();
  return (
    <div className="pf-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} className="pf-dialog afu" role="dialog" aria-modal="true" aria-labelledby="afu-h">
        <h2 id="afu-h">Update {name} from a screenshot</h2>
        <AutoFill onFound={found} />
        {changes && (changes.length || note) ? (
          <div className="afu-list">
            {changes.map((x) => (
              <label key={x.key} className={'afu-row' + (on[x.key] ? ' on' : '')}>
                <input type="checkbox" checked={!!on[x.key]} onChange={(e) => setOn({ ...on, [x.key]: e.target.checked })} />
                <span className="afu-l">{x.label}</span>
                <span className="afu-v">
                  <b>{x.show ? x.show(x.next) : x.next}</b>
                  <small>{x.now ? `Replaces ${x.show ? x.show(x.now) : x.now}` : 'Currently blank'}</small>
                </span>
              </label>
            ))}
            {note && (
              <label className={'afu-row' + (on.__note ? ' on' : '')}>
                <input type="checkbox" checked={!!on.__note} onChange={(e) => setOn({ ...on, __note: e.target.checked })} />
                <span className="afu-l">Add a note</span>
                <span className="afu-v"><span className="afu-note">{note}</span></span>
              </label>
            )}
          </div>
        ) : null}
        <footer>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn primary" disabled={busy || (!picked.length && !(on.__note && note))} onClick={() => void apply()}>{busy ? 'Updating…' : 'Apply'}</button>
        </footer>
      </div>
    </div>
  );
}
