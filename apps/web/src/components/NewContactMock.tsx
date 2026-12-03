import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type Contact } from '../api';
import { CreatePanel } from './CreatePanel';
import { AutoFill, filledMsg, useGlow } from './AutoFill';
import type { Found } from '../autofill';

// MOCK (preview only, nothing is saved): the new New Contact and New Company forms.
//  - People: Position (Director / Principal, Employee, Contractor). What they do comes from their company.
//  - Companies: Industry → What They Do (picked, or typed under Other).
//    "Buyers Agent & Director" makes her Director / Principal, and her company a Real Estate · Buyers Agency.
//  - Two tracks, so one person can be both: as a client (Contact → Lead → Deal → Active Client, set by their
//    opportunities, not here) and as a partner (Target Partner → Referral Partner → JV Referral Partner, set here).
//  - Tags beside them: Network (good business people outside the industry: a recruiter, a chef), Service
//    (someone clients are sent to).
//  - Their company: created and linked when the form is done (untick to keep it as text only), guessed from a
//    work email when none is written.
//  - Website and City on companies only, Owner on both. Field names in Title Case.
// Companies only: the industry, then what the business does (a Buyers Agency, not a buyers agent).
// People take theirs from the company they're linked to.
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
const POSITIONS = ['Director / Principal', 'Employee', 'Contractor'];
// The partner track (blank = not a partner). JV is a company's: its people show it through the company.
const STAGES = ['', 'Target Partner', 'Referral Partner'];
const STAGE_HELP: Record<string, string> = {
  '': 'Not a partner. As a client they’re a Contact until an opportunity makes them a Lead, then a Deal, then an Active Client.',
  'Target Partner': 'A business person we’d like to refer to us (the goal: a Joint Venture)',
  'Referral Partner': 'Refers to us (S1 would set this the first time they’re “Referred by” on an opportunity)',
  'JV Referral Partner': 'A Joint Venture partnership with the company; its people show it through the company',
};
const stageName = (x: string) => x || 'Not a Partner';

type F = { firstName: string; lastName: string; business: string; mobile: string; email: string; position: string; industry: string; role: string; roleOther: boolean;
  website: string; city: string; stage: string; network: boolean; service: boolean; linkCo: boolean; coGuess: string; coSite: string };
const INIT: F = { firstName: '', lastName: '', business: '', mobile: '', email: '', position: '', industry: '', role: '', roleOther: false, website: '', city: '', stage: '',
  network: false, service: false, linkCo: true, coGuess: '', coSite: '' };

export function NewContactMock({ company, onClose }: { company: boolean; onClose: () => void }) {
  const [f, setF] = useState<F>(INIT);
  const set = <K extends keyof F>(k: K, val: F[K]) => setF((o) => ({ ...o, [k]: val }));
  const text = (k: keyof F) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => set(k, e.target.value as never);
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<{ name?: string }>('/api/auth/me'), staleTime: 300_000 });
  const everyone = useQuery({ queryKey: ['contacts', null], queryFn: () => api<Contact[]>('/api/contacts'), staleTime: 60_000 });
  // Company records already in S1 (a contact that is only a company name).
  const firms = useMemo(() => (everyone.data ?? []).filter((c) => !c.last_name.trim() && c.business?.trim().toLowerCase() === c.first_name.trim().toLowerCase()), [everyone.data]);
  const co = f.business.trim(), existing = firms.find((x) => x.first_name.trim().toLowerCase() === co.toLowerCase());
  const first = f.firstName.trim() || 'them';
  const { g, flash } = useGlow();
  const roles = INDUSTRIES[f.industry] ?? [];

  // Auto-Fill: empty boxes only. The company and website are guessed from a work email when not written;
  // the job title fills Position, Industry and Role when it says (Director, Buyers Agent…).
  const autoFill = (x: Found) => {
    const next = { ...f }, got: string[] = [], keys: string[] = [];
    const put = (k: keyof F, val: string, label: string) => { if (val && !String(f[k]).trim()) { (next[k] as string) = val; got.push(label); keys.push(k); } };
    if (company) {
      put('business', x.company || x.guess.company, 'company name'); put('mobile', x.phone, 'phone'); put('email', x.email, 'email'); put('website', x.guess.website, 'website');
    } else {
      put('firstName', x.firstName, 'first name'); put('lastName', x.lastName, 'last name'); put('mobile', x.mobile, 'mobile'); put('email', x.email, 'email');
      put('position', x.guess.position, 'position');
      if (!f.business.trim() && (x.company || x.guess.company)) { next.business = x.company || x.guess.company; next.coGuess = x.company ? '' : x.guess.website; got.push(x.company ? 'company' : 'company (a guess)'); keys.push('business'); }
      if (x.guess.website) next.coSite = x.guess.website;
    }
    // The industry and what the business does: on a company, its own; for a person, kept for the company made with them.
    put('industry', x.guess.industry, company ? 'industry' : 'company industry'); put('role', x.guess.role, company ? 'what they do' : 'what the company does');
    // A professional (their job title says so): a Target Partner, not a Referral Partner until they refer.
    if ((x.title || (company && x.guess.industry)) && !f.stage) { next.stage = 'Target Partner'; got.push('Target Partner'); keys.push('stage'); }
    setF(next); flash(keys);
    return filledMsg(got);
  };

  // What Done would do, once built (shown at the foot of the mock).
  const name = company ? co : `${f.firstName} ${f.lastName}`.trim();
  const tags = [f.stage || (company ? '' : 'Contact'), f.network && 'Network', f.service && 'Service'].filter(Boolean).join(' · ');
  const plan = !name ? [] : company ? [`Create ${name} as a company (${tags})`]
    : [`Create ${name} (${[f.position, tags].filter(Boolean).join(' · ')})`, ...(co ? [f.linkCo ? (existing ? `Link ${first} to ${existing.first_name} (already in S1)` : `Create ${co} as a company (${[f.industry, f.role].filter(Boolean).join(' · ') || 'industry not set'}${f.coSite ? `, website ${f.coSite}` : ''}), and link ${first} to it`) : `Keep “${co}” as text on ${first} only (no company record)`] : [])];

  return (
    <CreatePanel empty={!name} title={company ? 'New Company' : 'New Contact'} status={{ state: 'draft' }} saved={false}
      hint="Mock: nothing is saved" onDone={onClose} onClose={onClose} onDiscard={() => setF(INIT)} top={<AutoFill onFound={autoFill} />}>
      {company ? (
        <label className="field"><span>Company Name</span><input autoFocus className={g('business')} value={f.business} onChange={text('business')} maxLength={80} /></label>
      ) : (
        <div className="two">
          <label className="field"><span>First Name</span><input autoFocus className={g('firstName')} value={f.firstName} onChange={text('firstName')} maxLength={80} /></label>
          <label className="field"><span>Last Name</span><input className={g('lastName')} value={f.lastName} onChange={text('lastName')} maxLength={80} /></label>
        </div>
      )}
      <div className="two">
        <label className="field"><span>{company ? 'Phone' : 'Mobile'}</span><input type="tel" className={g('mobile')} value={f.mobile} onChange={text('mobile')} maxLength={30} /></label>
        <label className="field"><span>Email</span><input inputMode="email" className={g('email')} value={f.email} onChange={text('email')} maxLength={200} /></label>
      </div>

      {!company && (<>
        <label className="field"><span>Company</span><input className={g('business')} value={f.business} onChange={(e) => setF((o) => ({ ...o, business: e.target.value, coGuess: '' }))} maxLength={120} list="ncm-firms" placeholder="Where they work" /></label>
        <datalist id="ncm-firms">{firms.map((x) => <option key={x.id} value={x.first_name} />)}</datalist>
        {co && (
          <div className="ncm-co">
            {f.coGuess && <p className="ncm-guess">A guess from their email ({f.coGuess}). Check it’s right.</p>}
            <label className="ncm-tick"><input type="checkbox" checked={f.linkCo} onChange={(e) => set('linkCo', e.target.checked)} />
              <span>{existing ? <>Link {first} to <b>{existing.first_name}</b> (already in S1)</> : <>Create <b>{co}</b> as a company and link {first} to it</>}</span></label>
            {/* The company being made: its industry and what it does (guessed from their title; changed on the company afterwards). */}
            {f.linkCo && !existing && (f.industry || f.role) && <p className="ncm-guess">{co}: {[f.industry, f.role].filter(Boolean).join(' · ')}{f.role ? ' (from their title)' : ''}</p>}
            {!f.linkCo && <p className="ncm-guess">Kept as text on {first} only. Nothing else is made.</p>}
          </div>
        )}
      </>)}

      {company && (<>
      <div className="two">
        <label className="field"><span>Industry</span>
          <select className={g('industry')} value={f.industry} onChange={(e) => setF((o) => ({ ...o, industry: e.target.value, role: INDUSTRIES[e.target.value]?.includes(o.role) ? o.role : '' }))}>
            <option value="">Pick one</option>{Object.keys(INDUSTRIES).map((x) => <option key={x}>{x}</option>)}</select></label>
        <label className="field"><span>{company ? 'What They Do' : 'Role'}</span>
          {roles.length
            ? <select className={g('role')} value={f.roleOther ? 'Other' : f.role} disabled={!f.industry}
                onChange={(e) => setF((o) => ({ ...o, role: e.target.value === 'Other' ? '' : e.target.value, roleOther: e.target.value === 'Other' }))}>
                <option value="">Pick one</option>{roles.map((x) => <option key={x}>{x}</option>)}<option>Other</option></select>
            : <input className={g('role')} value={f.role} onChange={text('role')} maxLength={60} placeholder={f.industry ? 'Type it' : 'Pick an industry first'} disabled={!f.industry} />}
        </label>
      </div>
      {/* Other: the role typed in. */}
      {roles.length > 0 && f.roleOther && (
        <label className="field"><span>{company ? 'What They Do (Other)' : 'Role (Other)'}</span><input autoFocus={!f.role} className={g('role')} value={f.role} onChange={text('role')} maxLength={60} placeholder="Type it" /></label>
      )}
      </>)}
      {!company && (
        <label className="field"><span>Position</span>
          <select className={g('position')} value={f.position} onChange={text('position')}><option value="">Not Sure</option>{POSITIONS.map((x) => <option key={x}>{x}</option>)}</select></label>
      )}

      {company && (
        <div className="two">
          <label className="field"><span>Website</span><input className={g('website')} value={f.website} onChange={text('website')} maxLength={200} placeholder="Their home page" /></label>
          <label className="field"><span>City</span><input value={f.city} onChange={text('city')} maxLength={60} placeholder="e.g. Brisbane" /></label>
        </div>
      )}

      <div className="two">
        <label className="field"><span>Partner</span>
          <select className={g('stage')} value={f.stage} onChange={text('stage')}>{[...STAGES, ...(company ? ['JV Referral Partner'] : [])].map((x) => <option key={x} value={x}>{stageName(x)}</option>)}</select></label>
        <label className="field"><span>Owner</span>
          <select value="me" onChange={() => {}}><option value="me">{me.data?.name ?? 'You'}</option></select></label>
      </div>
      <p className="ncm-help">{STAGE_HELP[f.stage]}</p>
      <div className="ncm-tags">
        <label className="ncm-tick"><input type="checkbox" checked={f.network} onChange={(e) => set('network', e.target.checked)} /><span>Network <i>good business people outside the industry (a recruiter, a chef)</i></span></label>
        <label className="ncm-tick"><input type="checkbox" checked={f.service} onChange={(e) => set('service', e.target.checked)} /><span>Service <i>someone you send clients to</i></span></label>
      </div>

      {plan.length > 0 && (
        <div className="ncm-plan"><b>Mock: when built, Done would</b><ul>{plan.map((x) => <li key={x}>{x}</li>)}</ul></div>
      )}
    </CreatePanel>
  );
}
