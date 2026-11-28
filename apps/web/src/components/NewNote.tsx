import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type RecDetail, type SearchHit } from '../api';
import { PersonPicker, type Picked } from './PersonPicker';
import { toast } from '../toast';

// Call / Note: jot something against a client from anywhere. If you're on a
// client's page it's already pointed at them.
type Rec = { id: string; where: string };

export function NewNote({ recordId, onClose }: { recordId?: string; onClose: () => void }) {
  const qc = useQueryClient();
  const here = useQuery({ queryKey: ['record', recordId], queryFn: () => api<RecDetail>(`/api/pipeline/${recordId}`), enabled: !!recordId });
  const [person, setPerson] = useState<Picked | null>(null);
  const [recs, setRecs] = useState<Rec[]>([]);
  const [rec, setRec] = useState('');
  const [body, setBody] = useState('');
  const [attempt, setAttempt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [onClose]);
  // On a client's page: start pointed at them.
  useEffect(() => {
    if (here.data && !person) { setPerson({ id: here.data.contact_id, name: here.data.name }); setRecs([{ id: here.data.id, where: here.data.status }]); setRec(here.data.id); }
  }, [here.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (p: Picked, hit: SearchHit) => {
    const r = hit.records.map((x) => ({ id: x.id, where: `${x.grpLabel} · ${x.status}` }));
    setPerson(p); setRecs(r); setRec(r[0]?.id ?? ''); setError('');
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!rec) return setError(person ? `${person.name} isn’t in the Pipeline yet, so there’s nowhere to keep the note. Add a lead for them first.` : 'Choose who it’s about.');
    if (!body.trim() && !attempt) return setError('Write the note, or tick the call attempt.');
    setBusy(true); setError('');
    try {
      if (body.trim()) await api(`/api/pipeline/${rec}/activity`, { method: 'POST', json: { body: body.trim() } });
      if (attempt) await api(`/api/pipeline/${rec}/call-attempt`, { method: 'POST' });
      for (const k of [['activity', rec], ['record', rec], ['pipeline'], ['groups']]) qc.invalidateQueries({ queryKey: k });
      onClose();
      toast(`${attempt && !body.trim() ? 'Call attempt logged for' : 'Note added to'} ${person?.name ?? 'the client'}`);
    } catch { setError('Couldn’t save that. Check your connection and try again.'); } finally { setBusy(false); }
  };

  return (
    <div className="modal-wrap">
      <div className="sheet-scrim" onClick={onClose} />
      <form className="modal" role="dialog" aria-modal="true" aria-label="Call or note" onSubmit={submit}>
        <header className="sheet-h"><b>Call / Note</b><span className="spacer" /><button type="button" className="iconbtn" aria-label="Close" onClick={onClose}>×</button></header>
        <div className="modal-b">
          <div className="two">
            <div className="field"><span id="nn-who">Client</span>
              <PersonPicker value={person} onPick={pick} onClear={() => { setPerson(null); setRecs([]); setRec(''); }} labelledBy="nn-who" placeholder="Type a client’s name" />
            </div>
            {recs.length > 1 && (
              <label className="field"><span>Which loan</span>
                <select value={rec} onChange={(e) => setRec(e.target.value)}>{recs.map((r) => <option key={r.id} value={r.id}>{r.where}</option>)}</select>
              </label>
            )}
          </div>
          <label className="field"><span>Note</span><textarea rows={4} autoFocus={!!recordId} value={body} onChange={(e) => setBody(e.target.value)} maxLength={4000} placeholder="What was said, what’s next" /></label>
          <label className="checkline"><input type="checkbox" checked={attempt} onChange={(e) => setAttempt(e.target.checked)} /> Count this as a call attempt</label>
          {error && <p className="imp-problem" role="alert" style={{ margin: 0 }}>{error}</p>}
        </div>
        <footer className="modal-f">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </footer>
      </form>
    </div>
  );
}
