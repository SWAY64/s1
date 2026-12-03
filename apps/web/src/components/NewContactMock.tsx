import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type Contact } from '../api';
import { CreatePanel } from './CreatePanel';
import { AutoFill, filledMsg, useGlow } from './AutoFill';
import type { Found } from '../autofill';

// MOCK (preview only, nothing is saved): the new New Contact and New Company forms.
//  - What they do: Industry → Role, Job title, Position (Director / Principal, Employee, Contractor).
//  - Where they stand with us: one stage (Contact, Prospect, Referrer, Partner; Joint Venture for companies),
//    plus tags that sit beside it (Network: in the professional network; Service: someone clients are sent to).
//  - Their company: created and linked when the form is done (untick to keep it as text only), guessed from a
//    work email when none is written.
//  - Website (a person's page on their company's site; a company's home page), City (companies), Owner.
export const INDUSTRIES: Record<string, string[]> = {
  Property: ['Sales Agent', 'Buyers Agent', 'Property Manager', 'Building & Pest', 'Valuer', 'Developer'],
  Finance: ['Mortgage Broker', 'Financial Planner', 'Lender BDM'],
  Legal: ['Solicitor', 'Conveyancer'],
  Accounting: ['Accountant', 'Bookkeeper'],
  Insurance: ['Insurance Broker'],
  'Building & Trades': ['Builder', 'Tradie'],
  Other: [],
};
const POSITIONS = ['Director / Principal', 'Employee', 'Contractor'];
const STAGES = ['Contact', 'Prospect', 'Referrer', 'Partner'];
const STAGE_HELP: Record<string, string> = {
  Contact: 'Just keeping their details',
  Prospect: 'Someone we’re working on, not referring yet',
  Referrer: 'Has referred at least once (S1 would set this when they’re first “Referred by”)',
  Partner: 'Refers regularly, on agreed terms',
  'Joint Venture': 'A formal partnership with the company (its people show it through the company)',
};

type F = { firstName: string; lastName: string; business: string; mobile: string; email: string; title: string; position: string; industry: string; role: string;
  website: string; city: string; stage: string; network: boolean; service: boolean; linkCo: boolean; coGuess: string; coSite: string };
const INIT: F = { firstName: '', lastName: '', business: '', mobile: '', email: '', title: '', position: '', industry: '', role: '', website: '', city: '', stage: 'Contact',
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
      put('title', x.title, 'job title'); put('position', x.guess.position, 'position');
      if (!f.business.trim() && (x.company || x.guess.company)) { next.business = x.company || x.guess.company; next.coGuess = x.company ? '' : x.guess.website; got.push(x.company ? 'company' : 'company (a guess)'); keys.push('business'); }
      if (x.guess.website) next.coSite = x.guess.website;
    }
    put('industry', x.guess.industry, 'industry'); put('role', x.guess.role, company ? 'what they do' : 'role');
    // A professional (a work email or job title): a Prospect in the network, not a Referrer until they refer.
    if ((x.title || x.guess.company) && f.stage === 'Contact') { next.stage = 'Prospect'; next.network = true; got.push('Prospect · Network'); keys.push('stage'); }
    setF(next); flash(keys);
    return filledMsg(got);
  };

  // What Done would do, once built (shown at the foot of the mock).
  const name = company ? co : `${f.firstName} ${f.lastName}`.trim();
  const tags = [f.stage, f.network && 'Network', f.service && 'Service'].filter(Boolean).join(' · ');
  const plan = !name ? [] : company ? [`Create ${name} as a company (${tags})`]
    : [`Create ${name} (${tags})`, ...(co ? [f.linkCo ? (existing ? `Link ${first} to ${existing.first_name} (already in S1)` : `Create ${co} as a company${f.coSite ? `, website ${f.coSite}` : ''}, and link ${first} to it`) : `Keep “${co}” as text on ${first} only (no company record)`] : [])];

  return (
    <CreatePanel empty={!name} title={company ? 'New company' : 'New contact'} status={{ state: 'draft' }} saved={false}
      hint="Mock: nothing is saved" onDone={onClose} onClose={onClose} onDiscard={() => setF(INIT)} top={<AutoFill onFound={autoFill} />}>
      {company ? (
        <label className="field"><span>Company name</span><input autoFocus className={g('business')} value={f.business} onChange={text('business')} maxLength={80} /></label>
      ) : (
        <div className="two">
          <label className="field"><span>First name</span><input autoFocus className={g('firstName')} value={f.firstName} onChange={text('firstName')} maxLength={80} /></label>
          <label className="field"><span>Last name</span><input className={g('lastName')} value={f.lastName} onChange={text('lastName')} maxLength={80} /></label>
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
            {!f.linkCo && <p className="ncm-guess">Kept as text on {first} only. Nothing else is made.</p>}
          </div>
        )}
        <div className="two">
          <label className="field"><span>Job title</span><input className={g('title')} value={f.title} onChange={text('title')} maxLength={80} placeholder="e.g. Buyers Agent & Director" /></label>
          <label className="field"><span>Position</span>
            <select className={g('position')} value={f.position} onChange={text('position')}><option value="">Not sure</option>{POSITIONS.map((x) => <option key={x}>{x}</option>)}</select></label>
        </div>
      </>)}

      <div className="two">
        <label className="field"><span>Industry</span>
          <select className={g('industry')} value={f.industry} onChange={(e) => setF((o) => ({ ...o, industry: e.target.value, role: INDUSTRIES[e.target.value]?.includes(o.role) ? o.role : '' }))}>
            <option value="">Pick one</option>{Object.keys(INDUSTRIES).map((x) => <option key={x}>{x}</option>)}</select></label>
        <label className="field"><span>{company ? 'What they do' : 'Role'}</span>
          {roles.length
            ? <select className={g('role')} value={roles.includes(f.role) || !f.role ? f.role : 'Other'} onChange={text('role')} disabled={!f.industry}><option value="">Pick one</option>{roles.map((x) => <option key={x}>{x}</option>)}<option>Other</option></select>
            : <input className={g('role')} value={f.role} onChange={text('role')} maxLength={60} placeholder={f.industry ? 'Type it' : 'Pick an industry first'} disabled={!f.industry} />}
        </label>
      </div>

      <div className={company ? 'two' : undefined}>
        <label className="field"><span>Website</span><input className={g('website')} value={f.website} onChange={text('website')} maxLength={200}
          placeholder={company ? 'Their home page' : 'Their page on the company’s site'} /></label>
        {company && <label className="field"><span>City</span><input value={f.city} onChange={text('city')} maxLength={60} placeholder="e.g. Brisbane" /></label>}
      </div>

      <div className="two">
        <label className="field"><span>Stage</span>
          <select className={g('stage')} value={f.stage} onChange={text('stage')}>{[...STAGES, ...(company ? ['Joint Venture'] : [])].map((x) => <option key={x}>{x}</option>)}</select></label>
        <label className="field"><span>Owner</span>
          <select value="me" onChange={() => {}}><option value="me">{me.data?.name ?? 'You'}</option></select></label>
      </div>
      <p className="ncm-help">{STAGE_HELP[f.stage]}</p>
      <div className="ncm-tags">
        <label className="ncm-tick"><input type="checkbox" checked={f.network} onChange={(e) => set('network', e.target.checked)} /><span>Network <i>in your professional network</i></span></label>
        <label className="ncm-tick"><input type="checkbox" checked={f.service} onChange={(e) => set('service', e.target.checked)} /><span>Service <i>someone you send clients to</i></span></label>
      </div>

      {plan.length > 0 && (
        <div className="ncm-plan"><b>Mock: when built, Done would</b><ul>{plan.map((x) => <li key={x}>{x}</li>)}</ul></div>
      )}
    </CreatePanel>
  );
}
