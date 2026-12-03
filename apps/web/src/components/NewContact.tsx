import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type SearchHit } from '../api';
import { useDebounced } from './PersonPicker';
import { CreatePanel } from './CreatePanel';
import { AutoFill, filledMsg, useGlow } from './AutoFill';
import { DupeCheck, dupesFrom, fillInto, type Match } from './DupeCheck';
import { toast } from '../toast';
import { useRef, useState } from 'react';
import type { Found } from '../autofill';
import { useAutoSave, useDraft, looksLikeEmail } from '../draft';
import { openContact } from '../sheet';

// New contact (a person) or new company (a business with nobody named yet).
// Saves itself once there's a name; every change after that saves as you type.
const KINDS = ['Referrer', 'Service', 'Network'] as const;
type F = { firstName: string; lastName: string; business: string; category: string; mobile: string; email: string; badge: string; confirmNew?: boolean };
type Ids = { id: string; sent: F };
type Text = Exclude<keyof F, 'confirmNew'>;
const INIT: F = { firstName: '', lastName: '', business: '', category: '', mobile: '', email: '', badge: '' };

export function NewContact({ company, onClose }: { company: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const d = useDraft<F, Ids>(company ? 'company' : 'contact', INIT);
  const { f, ids } = d;
  const set = (k: Text) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => d.setF({ ...f, [k]: e.target.value });
  const name = (company ? f.business : f.firstName).trim();
  const nameQ = useDebounced((company ? f.business : `${f.firstName} ${f.lastName}`).trim());
  const same = useQuery({ queryKey: ['search', nameQ, ''], queryFn: () => api<SearchHit[]>(`/api/search?q=${encodeURIComponent(nameQ)}`), enabled: !ids && nameQ.length >= 3, staleTime: 10_000 });

  const saver = useAutoSave([f], async () => {
    if (!looksLikeEmail(f.email)) throw new ApiError(400, 'email');
    if (!ids) {
      if (!name) return 'draft';
      // The name alone waits (or Done), so a half-typed name can't be saved and turn out to be a duplicate.
      if (!finishing.current && !(company ? f.mobile.trim() || f.email.trim() || f.category.trim() : f.lastName.trim() || f.mobile.trim() || f.email.trim() || f.business.trim())) return 'draft';
      let r: { id: string };
      try {
        r = await api<{ id: string }>('/api/contacts', { method: 'POST', json: {
          firstName: name, lastName: company ? '' : f.lastName, business: f.business.trim() || undefined, category: f.category.trim() || undefined,
          mobile: f.mobile.trim() || undefined, email: f.email.trim() || undefined, badges: f.badge ? [f.badge] : [], ...(f.confirmNew ? { confirmNew: true } : {}) } });
      } catch (e) { const m = dupesFrom(e); if (m) { setDupes(m); return 'draft'; } throw e; }
      setDupes(null);
      made.current = r.id;
      d.setIds({ id: r.id, sent: { ...f } });
    } else {
      const was = ids.sent, patch: Record<string, string> = {};
      if (company ? f.business !== was.business && f.business.trim() : f.firstName !== was.firstName && f.firstName.trim()) patch.firstName = name;
      for (const k of (company ? ['business', 'category', 'mobile', 'email'] : ['lastName', 'business', 'category', 'mobile', 'email']) as Text[]) if (f[k] !== was[k]) patch[k] = f[k].trim();
      if (Object.keys(patch).length) await api(`/api/contacts/${ids.id}`, { method: 'PATCH', json: patch });
      if (f.badge !== was.badge) await api(`/api/contacts/${ids.id}/badges`, { method: 'POST', json: { add: f.badge ? [f.badge] : [], remove: was.badge ? [was.badge] : [] } });
      d.setIds({ id: ids.id, sent: { ...f } });
      // Saved early (on the first name), then the rest typed: check again for a match.
      if (Object.keys(patch).length && !f.confirmNew) { const m = await api<Match[]>(`/api/contacts/${ids.id}/duplicates`).catch(() => []); setDupes(m.length ? m : null); }
    }
    for (const k of ['contacts', 'search', 'contact']) qc.invalidateQueries({ queryKey: [k] });
    return 'saved';
  });

  // Auto-Fill: only empty fields are filled. A company takes the firm named in
  // the message; a person takes their name, mobile, email and company. If a
  // company is found, "They are a" is set to Referrer (unless already chosen).
  const { g, flash } = useGlow();
  const [dupes, setDupes] = useState<Match[] | null>(null);
  const autoFill = (x: Found) => {
    const next = { ...f }, got: string[] = [], keys: string[] = [];
    const fields: [Text, Exclude<keyof Found, 'guess'>, string][] = company
      ? [['business', 'company', 'company name'], ['mobile', 'phone', 'phone'], ['email', 'email', 'email']]
      : [['firstName', 'firstName', 'first name'], ['lastName', 'lastName', 'last name'], ['mobile', 'mobile', 'mobile'], ['email', 'email', 'email'], ['business', 'company', 'company']];
    for (const [k, from, label] of fields) if (x[from] && !f[k].trim()) { next[k] = x[from]; got.push(label); keys.push(k); }
    // A company in the message means this is almost always an agent or firm: mark them a Referrer.
    if (x.company && !f.badge) { next.badge = 'Referrer'; got.push('Referrer'); keys.push('badge'); }
    d.setF(next); flash(keys);
    return filledMsg(got);
  };

  // "Use them": anything already saved here is folded into the existing person, then they open.
  const useExisting = async (m: Match) => {
    try {
      await fillInto(m, company ? { firstName: f.business, mobile: f.mobile, email: f.email, business: f.business, category: f.category }
        : { firstName: f.firstName, lastName: f.lastName, mobile: f.mobile, email: f.email, business: f.business, category: f.category }, ids?.id);
      if (f.badge && !m.badges.includes(f.badge)) await api(`/api/contacts/${m.id}/badges`, { method: 'POST', json: { add: [f.badge], remove: [] } });
      toast(`Merged into ${m.why.includes('name') ? m.name : (company ? f.business : `${f.firstName} ${f.lastName}`).trim()}`);
    } catch { toast('Couldn’t merge. Try again.'); return; }
    for (const k of ['contacts', 'search', 'contact', 'dupe-ids']) qc.invalidateQueries({ queryKey: [k] });
    d.clear(); onClose(); openContact(m.id);
  };

  const finishing = useRef(false), made = useRef<string | null>(null), dupesNow = useRef<Match[] | null>(null);
  dupesNow.current = dupes;
  const done = async () => {
    if (!ids && name) { finishing.current = true; await saver.flush(); finishing.current = false; }
    const got = ids?.id ?? made.current;
    if (got) { d.clear(); onClose(); openContact(got); } else if (!dupesNow.current) onClose();
  };
  const discard = () => { d.clear(); d.setF(INIT); onClose(); };
  return (
    <CreatePanel empty={d.empty} title={company ? 'New Company' : 'New Contact'} status={saver.status} saved={!!ids}
      hint={d.empty ? (company ? 'Saves itself once there’s a name and a phone, email or category' : 'Saves itself once there’s a name and one more detail')
        : dupes ? 'Waiting for your decision before saving'
        : name ? `Draft · add ${company ? 'a phone, email or category' : 'a last name, mobile, email or company'} to save (or press Done)`
        : `Draft · add ${company ? 'the company name' : 'a first name'} to save`} onDone={() => void done()} onClose={() => (ids ? void done() : onClose())} onDiscard={discard} top={<AutoFill onFound={autoFill} />}>
      {company ? (
        <label className="field"><span>Company Name</span><input autoFocus className={g('business')} value={f.business} onChange={set('business')} maxLength={80} autoComplete="off" /></label>
      ) : (
        <div className="two">
          <label className="field"><span>First Name</span><input autoFocus className={g('firstName')} value={f.firstName} onChange={set('firstName')} maxLength={80} autoComplete="off" /></label>
          <label className="field"><span>Last Name</span><input className={g('lastName')} value={f.lastName} onChange={set('lastName')} maxLength={80} autoComplete="off" /></label>
        </div>
      )}
      {dupes && <DupeCheck matches={dupes} saved={!!ids} onDiscard={ids ? undefined : discard} onMerge={(m) => void useExisting(m)} onNew={() => { setDupes(null); d.setF({ ...f, confirmNew: true }); }} />}
      {!ids && !dupes && !f.confirmNew && !!same.data?.length && (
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
        <label className="field"><span>They Are A</span>
          <select className={g('badge')} value={f.badge} onChange={set('badge')}><option value="">Contact</option>{KINDS.map((k) => <option key={k} value={k}>{k}</option>)}</select>
        </label>
      </div>
      {!company && <label className="field"><span>Category</span><input value={f.category} onChange={set('category')} maxLength={80} placeholder="Sales agent, accountant, building & pest…" autoComplete="off" /></label>}
    </CreatePanel>
  );
}
