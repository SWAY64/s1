import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type SearchHit } from '../api';
import { useDebounced } from './PersonPicker';
import { CreatePanel } from './CreatePanel';
import { AutoFill, filledMsg, useGlow } from './AutoFill';
import type { Found } from '../autofill';
import { useAutoSave, useDraft, looksLikeEmail } from '../draft';
import { openContact } from '../sheet';

// New contact (a person) or new company (a business with nobody named yet).
// Saves itself once there's a name; every change after that saves as you type.
const KINDS = ['Referrer', 'Service', 'Network'] as const;
type F = { firstName: string; lastName: string; business: string; category: string; mobile: string; email: string; badge: string };
type Ids = { id: string; sent: F };
const INIT: F = { firstName: '', lastName: '', business: '', category: '', mobile: '', email: '', badge: '' };

export function NewContact({ company, onClose }: { company: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const d = useDraft<F, Ids>(company ? 'company' : 'contact', INIT);
  const { f, ids } = d;
  const set = (k: keyof F) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => d.setF({ ...f, [k]: e.target.value });
  const name = (company ? f.business : f.firstName).trim();
  const nameQ = useDebounced((company ? f.business : `${f.firstName} ${f.lastName}`).trim());
  const same = useQuery({ queryKey: ['search', nameQ, ''], queryFn: () => api<SearchHit[]>(`/api/search?q=${encodeURIComponent(nameQ)}`), enabled: !ids && nameQ.length >= 3, staleTime: 10_000 });

  const saver = useAutoSave([f], async () => {
    if (!looksLikeEmail(f.email)) throw new ApiError(400, 'email');
    if (!ids) {
      if (!name) return 'draft';
      const r = await api<{ id: string }>('/api/contacts', { method: 'POST', json: {
        firstName: name, lastName: company ? '' : f.lastName, business: f.business.trim() || undefined, category: f.category.trim() || undefined,
        mobile: f.mobile.trim() || undefined, email: f.email.trim() || undefined, badges: f.badge ? [f.badge] : [] } });
      d.setIds({ id: r.id, sent: { ...f } });
    } else {
      const was = ids.sent, patch: Record<string, string> = {};
      if (company ? f.business !== was.business && f.business.trim() : f.firstName !== was.firstName && f.firstName.trim()) patch.firstName = name;
      for (const k of (company ? ['business', 'category', 'mobile', 'email'] : ['lastName', 'business', 'category', 'mobile', 'email']) as (keyof F)[]) if (f[k] !== was[k]) patch[k] = f[k].trim();
      if (Object.keys(patch).length) await api(`/api/contacts/${ids.id}`, { method: 'PATCH', json: patch });
      if (f.badge !== was.badge) await api(`/api/contacts/${ids.id}/badges`, { method: 'POST', json: { add: f.badge ? [f.badge] : [], remove: was.badge ? [was.badge] : [] } });
      d.setIds({ id: ids.id, sent: { ...f } });
    }
    for (const k of ['contacts', 'search', 'contact']) qc.invalidateQueries({ queryKey: [k] });
    return 'saved';
  });

  // Auto-Fill: only empty fields are filled. A company takes the firm named in
  // the message; a person takes their name, mobile, email and company.
  const { g, flash } = useGlow();
  const autoFill = (x: Found) => {
    const next = { ...f }, got: string[] = [], keys: string[] = [];
    const fields: [keyof F, keyof Found, string][] = company
      ? [['business', 'company', 'company name'], ['mobile', 'phone', 'phone'], ['email', 'email', 'email']]
      : [['firstName', 'firstName', 'first name'], ['lastName', 'lastName', 'last name'], ['mobile', 'mobile', 'mobile'], ['email', 'email', 'email'], ['business', 'company', 'company']];
    for (const [k, from, label] of fields) if (x[from] && !f[k].trim()) { next[k] = x[from]; got.push(label); keys.push(k); }
    d.setF(next); flash(keys);
    return filledMsg(got);
  };

  const done = () => { if (ids) { d.clear(); onClose(); openContact(ids.id); } else onClose(); };
  const discard = () => { d.clear(); d.setF(INIT); onClose(); };
  return (
    <CreatePanel empty={d.empty} title={company ? 'New company' : 'New contact'} status={saver.status} saved={!!ids}
      hint={d.empty ? `Saves itself once there’s ${company ? 'a company name' : 'a first name'}` : `Draft · add ${company ? 'the company name' : 'a first name'} to save`} onDone={done} onDiscard={discard} top={<AutoFill onFound={autoFill} />}>
      {company ? (
        <label className="field"><span>Company name</span><input autoFocus className={g('business')} value={f.business} onChange={set('business')} maxLength={80} autoComplete="off" /></label>
      ) : (
        <div className="two">
          <label className="field"><span>First name</span><input autoFocus className={g('firstName')} value={f.firstName} onChange={set('firstName')} maxLength={80} autoComplete="off" /></label>
          <label className="field"><span>Last name</span><input className={g('lastName')} value={f.lastName} onChange={set('lastName')} maxLength={80} autoComplete="off" /></label>
        </div>
      )}
      {!ids && !!same.data?.length && (
        <div className="already"><span className="label">Already in S1?</span>
          {same.data.slice(0, 3).map((p) => <button key={p.id} type="button" onClick={() => { d.clear(); onClose(); openContact(p.id); }}><b>{p.name}</b><span>{[...p.badges, p.business].filter(Boolean).join(' · ')}</span><em>Open</em></button>)}
        </div>
      )}
      <div className="two">
        <label className="field"><span>{company ? 'Phone' : 'Mobile'}</span><input type="tel" className={g('mobile')} value={f.mobile} onChange={set('mobile')} maxLength={30} autoComplete="off" /></label>
        <label className="field"><span>Email</span><input inputMode="email" className={g('email')} value={f.email} onChange={set('email')} maxLength={200} autoComplete="off" /></label>
      </div>
      <div className="two">
        {company ? <label className="field"><span>Category</span><input value={f.category} onChange={set('category')} maxLength={80} placeholder="Sales agent, conveyancer…" autoComplete="off" /></label>
          : <label className="field"><span>Company</span><input className={g('business')} value={f.business} onChange={set('business')} maxLength={120} autoComplete="off" /></label>}
        <label className="field"><span>They are a</span>
          <select value={f.badge} onChange={set('badge')}><option value="">Just a contact</option>{KINDS.map((k) => <option key={k} value={k}>{k}</option>)}</select>
        </label>
      </div>
      {!company && <label className="field"><span>Category</span><input value={f.category} onChange={set('category')} maxLength={80} placeholder="Sales agent, accountant, building & pest…" autoComplete="off" /></label>}
    </CreatePanel>
  );
}
