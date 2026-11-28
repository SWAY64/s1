import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type SearchHit } from '../api';
import { useDebounced } from './PersonPicker';
import { openContact } from '../sheet';
import { toast } from '../toast';

// New contact (a person) or new company (a business with nobody named yet).
// If they're already in S1 it offers to open them instead of adding a second copy.
const KINDS = ['Referrer', 'Service', 'Network'];

export function NewContact({ company, onClose }: { company: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ firstName: '', lastName: '', business: '', category: '', mobile: '', email: '', badge: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const nameQ = useDebounced((company ? f.business : `${f.firstName} ${f.lastName}`).trim());
  const same = useQuery({ queryKey: ['search', nameQ, ''], queryFn: () => api<SearchHit[]>(`/api/search?q=${encodeURIComponent(nameQ)}`), enabled: nameQ.length >= 3, staleTime: 10_000 });

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [onClose]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const name = company ? f.business.trim() : f.firstName.trim();
    if (!name) return setError(company ? 'Add the business name.' : 'Add a first name.');
    setBusy(true); setError('');
    try {
      const r = await api<{ id: string }>('/api/contacts', { method: 'POST', json: {
        firstName: name, lastName: company ? '' : f.lastName, business: (company ? f.business : f.business).trim() || undefined, category: f.category.trim() || undefined,
        mobile: f.mobile.trim() || undefined, email: f.email.trim() || undefined, badges: f.badge ? [f.badge] : [],
      } });
      for (const k of ['contacts', 'search']) qc.invalidateQueries({ queryKey: [k] });
      onClose();
      openContact(r.id);
      toast(`${company ? name : `${name} ${f.lastName}`.trim()} added to Contacts`);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 400 ? 'Check the email address: it doesn’t look right.' : 'Couldn’t add them. Check your connection and try again.');
    } finally { setBusy(false); }
  };

  return (
    <div className="modal-wrap">
      <div className="sheet-scrim" onClick={onClose} />
      <form className="modal" role="dialog" aria-modal="true" aria-label={company ? 'New company' : 'New contact'} onSubmit={submit}>
        <header className="sheet-h"><b>{company ? 'New company' : 'New contact'}</b><span className="spacer" /><button type="button" className="iconbtn" aria-label="Close" onClick={onClose}>×</button></header>
        <div className="modal-b">
          {company ? (
            <label className="field"><span>Business name</span><input autoFocus value={f.business} onChange={set('business')} maxLength={80} autoComplete="off" /></label>
          ) : (
            <div className="two">
              <label className="field"><span>First name</span><input autoFocus value={f.firstName} onChange={set('firstName')} maxLength={80} autoComplete="off" /></label>
              <label className="field"><span>Last name</span><input value={f.lastName} onChange={set('lastName')} maxLength={80} autoComplete="off" /></label>
            </div>
          )}
          {!!same.data?.length && (
            <div className="already"><span className="label">Already in S1?</span>
              {same.data.slice(0, 3).map((p) => <button key={p.id} type="button" onClick={() => { onClose(); openContact(p.id); }}><b>{p.name}</b><span>{[...p.badges, p.business].filter(Boolean).join(' · ')}</span><em>Open</em></button>)}
            </div>
          )}
          <div className="two">
            <label className="field"><span>{company ? 'Phone' : 'Mobile'}</span><input type="tel" value={f.mobile} onChange={set('mobile')} maxLength={30} autoComplete="off" /></label>
            <label className="field"><span>Email</span><input inputMode="email" value={f.email} onChange={set('email')} maxLength={200} autoComplete="off" /></label>
          </div>
          <div className="two">
            {company ? <label className="field"><span>Category</span><input value={f.category} onChange={set('category')} maxLength={80} placeholder="Sales agent, conveyancer…" autoComplete="off" /></label>
              : <label className="field"><span>Business</span><input value={f.business} onChange={set('business')} maxLength={120} autoComplete="off" /></label>}
            <label className="field"><span>They are a</span>
              <select value={f.badge} onChange={set('badge')}><option value="">Just a contact</option>{KINDS.map((k) => <option key={k} value={k}>{k}</option>)}</select>
            </label>
          </div>
          {!company && <label className="field"><span>Category</span><input value={f.category} onChange={set('category')} maxLength={80} placeholder="Sales agent, accountant, building & pest…" autoComplete="off" /></label>}
          {error && <p className="imp-problem" role="alert" style={{ margin: 0 }}>{error}</p>}
        </div>
        <footer className="modal-f">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Adding…' : company ? 'Add company' : 'Add contact'}</button>
        </footer>
      </form>
    </div>
  );
}
