import { useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type Contact, type SearchHit } from '../api';
import { useDebounced } from './PersonPicker';
import { CreatePanel } from './CreatePanel';
import { AutoFill, filledMsg, useGlow } from './AutoFill';
import { DupeCheck, dupesFrom, fillInto, type Match } from './DupeCheck';
import { toast } from '../toast';
import type { Found } from '../autofill';
import { useAutoSave, useDraft, looksLikeEmail } from '../draft';
import { openContact } from '../sheet';
import { badgeName, PARTNER, PROPERTY_INDUSTRIES } from '../badges';
import { ContactTypeChips } from './ContactTypeChips';
import { FieldNotes } from './FieldNotes';
import { hasNotes, joinNotes } from '../notes';

// New contact (a person) or new company. Saves itself once there's a name and one more detail;
// every change after that saves as you type.
//  - People: Position. What they do comes from their company: on Done, the company they work at is
//    made (or found) and they're linked to it, unless that's unticked (then it stays text on them).
//  - Companies: Industry → What They Do, Website, City.
//  - Both: They Are A (the partner ladder: Business Contact → Target Partner → Referral Partner → JV),
//    and the tags Network and Service. As a client, their opportunities move them along (Lead, Deal, Client).
export const INDUSTRIES: Record<string, string[]> = {
  'Real Estate': ['Sales Agency', 'Buyers Agency', 'Property Management', 'Commercial Agency'],
  Property: ['Building & Pest', 'Valuation', 'Development', 'Strata Management'],
  Finance: ['Mortgage Broking', 'Financial Planning', 'Lender'],
  Legal: ['Law Firm', 'Conveyancing'],
  Accounting: ['Accounting Firm', 'Bookkeeping'],
  Insurance: ['Insurance Broking'],
  'Building & Trades': ['Builder', 'Trades'],
  Other: [],
};
// Position is typed ("Associate Director", "Sales Agent"); these are only suggestions in its list.
const POSITIONS = ['Director', 'Associate Director', 'Principal', 'Employee', 'Contractor'];

type F = { firstName: string; lastName: string; business: string; mobile: string; email: string; position: string; industry: string; role: string; roleOther: boolean;
  website: string; city: string; note?: string; types?: string[]; stage: string; network: boolean; service: boolean; linkCo: boolean; coGuess: string; coSite: string; confirmNew?: boolean };
type Ids = { id: string; sent: F };
const INIT: F = { firstName: '', lastName: '', business: '', mobile: '', email: '', position: '', industry: '', role: '', roleOther: false, website: '', city: '', stage: '',
  network: false, service: false, linkCo: true, coGuess: '', coSite: '' };
// Contact Type chips (types); stage / network / service only from a draft made before them.
const badgesOf = (f: F) => [...new Set([...(f.types ?? []), f.stage, f.network && 'Network', f.service && 'Service'].filter(Boolean) as string[])];
const isP = (b: string) => (PARTNER as readonly string[]).includes(b);
// A company record: a contact that's only a company name.
const isFirm = (c: Contact) => !c.last_name.trim() && c.business?.trim().toLowerCase() === c.first_name.trim().toLowerCase();

export function NewContact({ company, onClose }: { company: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const d = useDraft<F, Ids>(company ? 'company2' : 'contact2', INIT);
  const { f, ids } = d;
  const setF = (fn: (o: F) => F) => d.setF(fn(f));
  const set = <K extends keyof F>(k: K, val: F[K]) => d.setF({ ...f, [k]: val });
  const text = (k: keyof F) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => set(k, e.target.value as never);
  const name = (company ? f.business : f.firstName).trim();
  const nameQ = useDebounced((company ? f.business : `${f.firstName} ${f.lastName}`).trim());
  const same = useQuery({ queryKey: ['search', nameQ, ''], queryFn: () => api<SearchHit[]>(`/api/search?q=${encodeURIComponent(nameQ)}`), enabled: !ids && nameQ.length >= 3, staleTime: 10_000 });
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<{ name?: string }>('/api/auth/me'), staleTime: 300_000 });
  const everyone = useQuery({ queryKey: ['contacts', null], queryFn: () => api<Contact[]>('/api/contacts'), staleTime: 60_000, enabled: !company });
  const firms = useMemo(() => (everyone.data ?? []).filter(isFirm), [everyone.data]);
  const co = f.business.trim(), existing = company ? undefined : firms.find((x) => x.first_name.trim().toLowerCase() === co.toLowerCase());
  const first = f.firstName.trim() || 'them';
  const roles = INDUSTRIES[f.industry] ?? [];

  const saver = useAutoSave([f], async () => {
    if (!looksLikeEmail(f.email)) throw new ApiError(400, 'email');
    if (!ids) {
      if (!name) return 'draft';
      // The name alone waits (or Done), so a half-typed name can't be saved and turn out to be a duplicate.
      if (!finishing.current && !(company ? f.mobile.trim() || f.email.trim() || f.industry : f.lastName.trim() || f.mobile.trim() || f.email.trim() || f.business.trim())) return 'draft';
      const opt = (v: string) => v.trim() || undefined;
      let r: { id: string };
      try {
        r = await api<{ id: string }>('/api/contacts', { method: 'POST', json: {
          firstName: name, lastName: company ? '' : f.lastName, business: opt(f.business), mobile: opt(f.mobile), email: opt(f.email),
          ...(company ? { industry: opt(f.industry), businessType: opt(f.role), website: opt(f.website), city: opt(f.city) } : { position: opt(f.position) }),
          badges: badgesOf(f), ...(f.confirmNew ? { confirmNew: true } : {}) } });
      } catch (e) { const m = dupesFrom(e); if (m) { setDupes(m); return 'draft'; } throw e; }
      setDupes(null);
      if (hasNotes(f.note ?? '')) await api(`/api/contacts/${r.id}`, { method: 'PATCH', json: { notes: joinNotes('', f.note ?? '') } });
      made.current = r.id;
      d.setIds({ id: r.id, sent: { ...f } });
    } else {
      const was = ids.sent, patch: Record<string, string> = {};
      if (company ? f.business !== was.business && f.business.trim() : f.firstName !== was.firstName && f.firstName.trim()) patch.firstName = name;
      const keys: [keyof F, string][] = company
        ? [['business', 'business'], ['mobile', 'mobile'], ['email', 'email'], ['industry', 'industry'], ['role', 'businessType'], ['website', 'website'], ['city', 'city']]
        : [['lastName', 'lastName'], ['business', 'business'], ['mobile', 'mobile'], ['email', 'email'], ['position', 'position']];
      for (const [k, to] of keys) if (f[k] !== was[k]) patch[to] = String(f[k]).trim();
      const notesNow = (f.note ?? '') !== (was.note ?? '');
      if (notesNow) await api(`/api/contacts/${ids.id}`, { method: 'PATCH', json: { notes: joinNotes('', f.note ?? '') || null } });
      if (Object.keys(patch).length) await api(`/api/contacts/${ids.id}`, { method: 'PATCH', json: patch });
      const now = badgesOf(f), before = badgesOf(was);
      const add = now.filter((b) => !before.includes(b)), remove = before.filter((b) => !now.includes(b));
      if (add.length || remove.length) await api(`/api/contacts/${ids.id}/badges`, { method: 'POST', json: { add, remove } });
      d.setIds({ id: ids.id, sent: { ...f } });
      // Saved early (on the first name), then the rest typed: check again for a match.
      if (Object.keys(patch).length && !f.confirmNew) { const m = await api<Match[]>(`/api/contacts/${ids.id}/duplicates`).catch(() => []); setDupes(m.length ? m : null); }
    }
    for (const k of ['contacts', 'search', 'contact']) qc.invalidateQueries({ queryKey: [k] });
    return 'saved';
  });

  // Auto-Fill: empty boxes only. A company and website are guessed from a work email when none is written;
  // the job title fills Position (and, for the company made with them, its industry and what it does).
  // Someone with a job title or company is a Business Contact (you pick Target Partner when you want to target them).
  const { g, flash } = useGlow();
  const [dupes, setDupes] = useState<Match[] | null>(null);
  const autoFill = (x: Found) => {
    const next = { ...f }, got: string[] = [], keys: string[] = [];
    const put = (k: keyof F, val: string, label: string) => { if (val && !String(f[k]).trim()) { (next[k] as string) = val; got.push(label); keys.push(k); } };
    if (company) {
      put('business', x.company || x.guess.company, 'company name'); put('mobile', x.phone, 'phone'); put('email', x.email, 'email'); put('website', x.website || x.guess.website, 'website');
    } else {
      put('firstName', x.firstName, 'first name'); put('lastName', x.lastName, 'last name'); put('mobile', x.mobile, 'mobile'); put('email', x.email, 'email');
      put('position', (x.title || x.guess.position).slice(0, 60), 'position');   // their job title as written ("Managing Director")
      if (!f.business.trim() && (x.company || x.guess.company)) { next.business = x.company || x.guess.company; next.coGuess = x.company ? '' : x.guess.website; got.push(x.company ? 'company' : 'company (a guess)'); keys.push('business'); }
      if (x.website || x.guess.website) next.coSite = x.website || x.guess.website;
    }
    put('industry', x.guess.industry, company ? 'industry' : 'company industry'); put('role', x.guess.role, company ? 'what they do' : 'what the company does');
    // In property or finance: Industry is ticked for them.
    if (PROPERTY_INDUSTRIES.has(next.industry) && !badgesOf(f).includes('Business')) { next.types = [...badgesOf(f), 'Business']; got.push('Industry'); keys.push('types'); }
    d.setF(next); flash(keys);
    return filledMsg(got);
  };

  // "Use them": anything already saved here is folded into the existing person, then they open.
  const useExisting = async (m: Match) => {
    try {
      await fillInto(m, company ? { firstName: f.business, mobile: f.mobile, email: f.email, business: f.business }
        : { firstName: f.firstName, lastName: f.lastName, mobile: f.mobile, email: f.email, business: f.business }, ids?.id);
      const add = badgesOf(f).filter((b) => !m.badges.includes(b));
      if (hasNotes(f.note ?? '') && !ids) {
        const base = (await api<{ notes: string | null }>(`/api/contacts/${m.id}`).catch(() => null))?.notes ?? '';
        await api(`/api/contacts/${m.id}`, { method: 'PATCH', json: { notes: joinNotes(base, f.note ?? '') } });
      }
      if (add.length) await api(`/api/contacts/${m.id}/badges`, { method: 'POST', json: { add, remove: [] } });
      toast(`Merged into ${m.why.includes('name') ? m.name : (company ? f.business : `${f.firstName} ${f.lastName}`).trim()}`);
    } catch { toast('Couldn’t merge. Try again.'); return; }
    for (const k of ['contacts', 'search', 'contact', 'dupe-ids']) qc.invalidateQueries({ queryKey: [k] });
    d.clear(); onClose(); openContact(m.id);
  };

  // Done, for a person with a company: link them to it, making the company first if it isn't in S1.
  const linkCompany = async (personId: string) => {
    if (company || !co || !f.linkCo) return;
    try {
      if (existing) {
        if (existing.first_name !== f.business) await api(`/api/contacts/${personId}`, { method: 'PATCH', json: { business: existing.first_name } });
        return;
      }
      const opt = (v: string) => v.trim() || undefined;
      await api('/api/contacts', { method: 'POST', json: { firstName: co, lastName: '', business: co, industry: opt(f.industry), businessType: opt(f.role), website: opt(f.coSite) } });
      toast(`${co} added as a company`);
    } catch (e) {
      // Already in S1 under that name (or close to it): they stay linked by the company name.
      if (!dupesFrom(e)) toast(`Couldn’t add ${co} as a company. Add it from their page.`);
    }
  };

  const finishing = useRef(false), made = useRef<string | null>(null), dupesNow = useRef<Match[] | null>(null);
  dupesNow.current = dupes;
  const done = async () => {
    if (!ids && name) { finishing.current = true; await saver.flush(); finishing.current = false; }
    const got = ids?.id ?? made.current;
    if (got) {
      await linkCompany(got);
      for (const k of ['contacts', 'search', 'contact']) qc.invalidateQueries({ queryKey: [k] });
      d.clear(); onClose(); openContact(got);
    } else if (!dupesNow.current) onClose();
  };
  const discard = () => { d.clear(); d.setF(INIT); onClose(); };
  return (
    <CreatePanel empty={d.empty} title={company ? 'New Company' : 'New Contact'} status={saver.status} saved={!!ids}
      hint={d.empty ? (company ? 'Saves itself once there’s a name and a phone, email or industry' : 'Saves itself once there’s a name and one more detail')
        : dupes ? 'Waiting for your decision before saving'
        : name ? `Draft · add ${company ? 'a phone, email or industry' : 'a last name, mobile, email or company'} to save (or press Done)`
        : `Draft · add ${company ? 'the company name' : 'a first name'} to save`} onDone={() => void done()} onClose={() => (ids ? void done() : onClose())} onDiscard={discard} top={<AutoFill onFound={autoFill} />}>
      {company ? (
        <label className="field"><span>Company Name</span><input autoFocus className={g('business')} value={f.business} onChange={text('business')} maxLength={80} autoComplete="off" /></label>
      ) : (
        <div className="two">
          <label className="field"><span>First Name</span><input autoFocus className={g('firstName')} value={f.firstName} onChange={text('firstName')} maxLength={80} autoComplete="off" /></label>
          <label className="field"><span>Last Name</span><input className={g('lastName')} value={f.lastName} onChange={text('lastName')} maxLength={80} autoComplete="off" /></label>
        </div>
      )}
      {dupes && <DupeCheck matches={dupes} saved={!!ids} onDiscard={ids ? undefined : discard} onMerge={(m) => void useExisting(m)} onNew={() => { setDupes(null); d.setF({ ...f, confirmNew: true }); }} />}
      {!ids && !dupes && !f.confirmNew && !!same.data?.length && (
        <div className="already"><span className="label">Already in S1?</span>
          {same.data.slice(0, 3).map((p) => <button key={p.id} type="button" onClick={() => { d.clear(); onClose(); openContact(p.id); }}><b>{p.name}</b><span>{[...p.badges.map(badgeName), p.business].filter(Boolean).join(' · ')}</span><em>Open</em></button>)}
        </div>
      )}
      <div className="two">
        <label className="field"><span>{company ? 'Phone' : 'Mobile'}</span><input type="tel" className={g('mobile')} value={f.mobile} onChange={text('mobile')} maxLength={30} autoComplete="off" /></label>
        <label className="field"><span>Email</span><input inputMode="email" className={g('email')} value={f.email} onChange={text('email')} maxLength={200} autoComplete="off" /></label>
      </div>

      {!company && (<>
        <label className="field"><span>Company</span><input className={g('business')} value={f.business} onChange={(e) => setF((o) => ({ ...o, business: e.target.value, coGuess: '' }))} maxLength={120} list="nc-firms" placeholder="Where they work" autoComplete="off" /></label>
        <datalist id="nc-firms">{firms.map((x) => <option key={x.id} value={x.first_name} />)}</datalist>
        {co && (
          <div className="ncm-co">
            {f.coGuess && <p className="ncm-guess">A guess from their email ({f.coGuess}). Check it’s right.</p>}
            <label className="ncm-tick"><input type="checkbox" checked={f.linkCo} onChange={(e) => set('linkCo', e.target.checked)} />
              <span>{existing ? <>Link {first} to <b>{existing.first_name}</b> (already in S1)</> : <>Create <b>{co}</b> as a company and link {first} to it</>}</span></label>
            {f.linkCo && !existing && (f.industry || f.role) && <p className="ncm-guess">{co}: {[f.industry, f.role].filter(Boolean).join(' · ')}{f.role ? ' (from their title)' : ''}</p>}
            {!f.linkCo && <p className="ncm-guess">Kept as text on {first} only. No company is made.</p>}
          </div>
        )}
        <label className="field"><span>Job Title</span>
          <input className={g('position')} value={f.position} onChange={text('position')} maxLength={60} list="nc-positions" placeholder="e.g. Associate Director" autoComplete="off" /></label>
        <datalist id="nc-positions">{POSITIONS.map((x) => <option key={x} value={x} />)}</datalist>
      </>)}

      {company && (<>
        <div className="two">
          <label className="field"><span>Industry</span>
            <select className={g('industry')} value={f.industry} onChange={(e) => setF((o) => ({ ...o, industry: e.target.value, role: INDUSTRIES[e.target.value]?.includes(o.role) ? o.role : '', roleOther: false }))}>
              <option value="">Pick one</option>{Object.keys(INDUSTRIES).map((x) => <option key={x}>{x}</option>)}</select></label>
          <label className="field"><span>What They Do</span>
            {roles.length
              ? <select className={g('role')} value={f.roleOther ? 'Other' : f.role} disabled={!f.industry}
                  onChange={(e) => setF((o) => ({ ...o, role: e.target.value === 'Other' ? '' : e.target.value, roleOther: e.target.value === 'Other' }))}>
                  <option value="">Pick one</option>{roles.map((x) => <option key={x}>{x}</option>)}<option>Other</option></select>
              : <input className={g('role')} value={f.role} onChange={text('role')} maxLength={60} placeholder={f.industry ? 'Type it' : 'Pick an industry first'} disabled={!f.industry} />}
          </label>
        </div>
        {roles.length > 0 && f.roleOther && (
          <label className="field"><span>What They Do (Other)</span><input autoFocus={!f.role} className={g('role')} value={f.role} onChange={text('role')} maxLength={60} placeholder="Type it" /></label>
        )}
        <div className="two">
          <label className="field"><span>Website</span><input className={g('website')} value={f.website} onChange={text('website')} maxLength={200} placeholder="Their home page" autoComplete="off" /></label>
          <label className="field"><span>City</span><input value={f.city} onChange={text('city')} maxLength={60} placeholder="e.g. Brisbane" autoComplete="off" /></label>
        </div>
      </>)}

      <div className={'field ' + g('types')}><span>Contact Type</span>
        <ContactTypeChips badges={badgesOf(f)} company={company}
          onToggle={(b, on) => d.setF({ ...f, stage: '', network: false, service: false, types: on ? [...badgesOf(f).filter((x) => !(isP(b) && isP(x))), b] : badgesOf(f).filter((x) => x !== b) })} /></div>
      <FieldNotes value={f.note ?? ''} onChange={(h) => d.setF({ ...f, note: h })} placeholder={company ? 'Anything worth remembering about them' : 'Anything worth remembering from the first contact'} />
      <label className="field"><span>Owner</span>
        <select value="me" onChange={() => {}}><option value="me">{me.data?.name ?? 'You'}</option></select></label>
    </CreatePanel>
  );
}
