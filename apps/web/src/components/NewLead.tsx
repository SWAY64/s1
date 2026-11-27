import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type SearchHit } from '../api';
import { go } from '../router';
import { toast } from '../toast';

// New lead: the person and their lead in one short form. If the person is
// already in S1 it offers to use them, so nobody ends up in twice.
type Picked = { id: string; name: string };
const useDebounced = (v: string, ms = 180) => { const [d, setD] = useState(v); useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]); return d; };

export function NewLead({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ firstName: '', lastName: '', mobile: '', email: '', source: '', note: '' });
  const [existing, setExisting] = useState<Picked | null>(null);
  const [referrer, setReferrer] = useState<Picked | null>(null);
  const [refQ, setRefQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  const nameQ = useDebounced(`${f.firstName} ${f.lastName}`.trim());
  const same = useQuery({ queryKey: ['search', nameQ], queryFn: () => api<SearchHit[]>(`/api/search?q=${encodeURIComponent(nameQ)}`), enabled: !existing && nameQ.length >= 3, staleTime: 10_000 });
  const refDq = useDebounced(refQ.trim());
  const refs = useQuery({ queryKey: ['search', refDq, 'Referrer'], queryFn: () => api<SearchHit[]>(`/api/search?q=${encodeURIComponent(refDq)}&badge=Referrer`), enabled: !referrer && refDq.length >= 2, staleTime: 10_000 });

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [onClose]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!existing && !f.firstName.trim()) return setError('Add a first name.');
    setBusy(true); setError('');
    try {
      const who = existing ? { contactId: existing.id } : { firstName: f.firstName, lastName: f.lastName, mobile: f.mobile, email: f.email.trim() };
      const r = await api<{ id: string }>('/api/pipeline/leads', { method: 'POST', json: {
        ...who, source: f.source.trim() || (referrer ? 'Referral' : ''), ...(referrer ? { referrerId: referrer.id } : {}), note: f.note } });
      for (const k of ['pipeline', 'groups', 'contacts', 'search']) qc.invalidateQueries({ queryKey: [k] });
      onClose();
      go('record/' + r.id);
      toast(`${existing?.name ?? `${f.firstName} ${f.lastName}`.trim()} added to Leads`);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 400 ? 'Check the email address: it doesn’t look right.' : 'Couldn’t add the lead. Check your connection and try again.');
    } finally { setBusy(false); }
  };

  return (
    <div className="modal-wrap">
      <div className="sheet-scrim" onClick={onClose} />
      <form className="modal" role="dialog" aria-modal="true" aria-label="New lead" onSubmit={submit}>
        <header className="sheet-h"><b>New lead</b><span className="spacer" /><button type="button" className="iconbtn" aria-label="Close" onClick={onClose}>×</button></header>
        <div className="modal-b">
          {existing ? (
            <p className="picked">A new lead for <b>{existing.name}</b>, who is already in S1. <button type="button" className="linkbtn dark" onClick={() => setExisting(null)}>Someone else</button></p>
          ) : (
            <>
              <div className="two">
                <label className="field"><span>First name</span><input autoFocus value={f.firstName} onChange={set('firstName')} maxLength={80} autoComplete="off" /></label>
                <label className="field"><span>Last name</span><input value={f.lastName} onChange={set('lastName')} maxLength={80} autoComplete="off" /></label>
              </div>
              {!!same.data?.length && (
                <div className="already">
                  <span className="label">Already in S1?</span>
                  {same.data.slice(0, 3).map((p) => (
                    <button key={p.id} type="button" onClick={() => setExisting({ id: p.id, name: p.name })}>
                      <b>{p.name}</b><span>{[...p.badges, p.business].filter(Boolean).join(' · ')}</span><em>Use</em>
                    </button>
                  ))}
                </div>
              )}
              <div className="two">
                <label className="field"><span>Mobile</span><input type="tel" value={f.mobile} onChange={set('mobile')} maxLength={30} autoComplete="off" /></label>
                <label className="field"><span>Email</span><input type="text" inputMode="email" value={f.email} onChange={set('email')} maxLength={200} autoComplete="off" /></label>
              </div>
            </>
          )}
          <div className="two">
            <div className="field">
              <span id="nl-ref">Referrer</span>
              {referrer ? (
                <div className="pickedchip">{referrer.name}<button type="button" aria-label={`Remove ${referrer.name}`} onClick={() => { setReferrer(null); setRefQ(''); }}>×</button></div>
              ) : (
                <div className="typeahead">
                  <input aria-labelledby="nl-ref" placeholder="Type a name" value={refQ} onChange={(e) => setRefQ(e.target.value)} autoComplete="off"
                    onKeyDown={(e) => { if (e.key === 'Enter' && refs.data?.[0] && refDq.length >= 2) { e.preventDefault(); setReferrer({ id: refs.data[0].id, name: refs.data[0].name }); } }} />
                  {refDq.length >= 2 && refs.data && (
                    <ul className="results small">
                      {refs.data.slice(0, 5).map((p) => <li key={p.id} onMouseDown={(e) => e.preventDefault()} onClick={() => setReferrer({ id: p.id, name: p.name })}><b>{p.name}</b><span>{p.business ?? ''}</span></li>)}
                      {!refs.data.length && <li className="none">No referrer by that name.</li>}
                    </ul>
                  )}
                </div>
              )}
            </div>
            <label className="field"><span>Source</span><input value={f.source} onChange={set('source')} maxLength={80} placeholder={referrer ? 'Referral' : ''} autoComplete="off" /></label>
          </div>
          <label className="field"><span>Note</span><textarea rows={2} value={f.note} onChange={set('note')} maxLength={4000} placeholder="Anything worth remembering from the first contact" /></label>
          {error && <p className="imp-problem" role="alert" style={{ margin: 0 }}>{error}</p>}
        </div>
        <footer className="modal-f">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Adding…' : 'Add lead'}</button>
        </footer>
      </form>
    </div>
  );
}
