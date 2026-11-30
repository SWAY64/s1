import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type Contact, type ContactDetail } from '../api';
import { toast } from '../toast';

// MOCK of the new Fact Find (preview only, nothing is saved). Free-text call
// notes at the top; below, short sections that stay closed until needed and
// open further questions depending on the answers. People and employers show
// what would be added to S1 automatically. Money stays in the Fact Find only.

type Vals = Record<string, string>;
type Get = (k: string) => string;
type Q =
  | { t: 'chips' | 'multi'; k: string; label: string; options: string[]; when?: (g: Get) => boolean }
  | { t: 'money' | 'text' | 'date' | 'number'; k: string; label: string; when?: (g: Get) => boolean; suffix?: string; to?: 'contact'; link?: 'company' | 'person'; wide?: boolean }
  | { t: 'rows'; k: string; label: string; add: string; qs: Q[]; when?: (g: Get) => boolean; title: (g: Get, i: number) => string }
  | { t: 'note'; k: string; label: string; when?: (g: Get) => boolean };
type Input = Extract<Q, { t: 'money' | 'text' | 'date' | 'number' }>;
type Section = { k: string; title: string; summary: (g: Get, names: string[]) => string; qs: Q[]; each?: boolean };

const yes = ['Yes', 'No'];
const has = (v: string, o: string) => v.split('|').includes(o);
const money = (v: string) => (v ? '$' + Number(v.replace(/[^\d.]/g, '') || 0).toLocaleString('en-AU') : '');
const join = (...xs: (string | false | undefined)[]) => xs.filter(Boolean).join(' · ');

const INCOME: Q[] = [
  { t: 'chips', k: 'type', label: 'Work', options: ['Full-time', 'Part-time', 'Casual', 'Self-employed', 'Not working'] },
  { t: 'text', k: 'job', label: 'Occupation', when: (g) => !!g('type') && g('type') !== 'Not working' },
  { t: 'text', k: 'employer', label: 'Employer', link: 'company', when: (g) => ['Full-time', 'Part-time', 'Casual'].includes(g('type')) },
  { t: 'money', k: 'base', label: 'Base salary', suffix: '+ super', when: (g) => ['Full-time', 'Part-time', 'Casual'].includes(g('type')) },
  { t: 'number', k: 'years', label: 'Time in role', suffix: 'years', when: (g) => ['Full-time', 'Part-time', 'Casual'].includes(g('type')) },
  { t: 'chips', k: 'probation', label: 'On probation?', options: yes, when: (g) => ['Full-time', 'Part-time'].includes(g('type')) && Number(g('years') || 9) < 1 },
  { t: 'multi', k: 'extra', label: 'Extras', options: ['Overtime', 'Bonus', 'Commission', 'Allowances', 'Salary sacrifice'], when: (g) => ['Full-time', 'Part-time', 'Casual'].includes(g('type')) },
  { t: 'chips', k: 'structure', label: 'Structure', options: ['Sole trader', 'Company', 'Trust', 'Partnership'], when: (g) => g('type') === 'Self-employed' },
  { t: 'text', k: 'business', label: 'Business name', link: 'company', when: (g) => g('type') === 'Self-employed' },
  { t: 'number', k: 'trading', label: 'Trading', suffix: 'years', when: (g) => g('type') === 'Self-employed' },
  { t: 'money', k: 'taxable', label: 'Last year taxable income', when: (g) => g('type') === 'Self-employed' },
  { t: 'chips', k: 'returns', label: '2 years of returns lodged?', options: yes, when: (g) => g('type') === 'Self-employed' },
  { t: 'multi', k: 'other', label: 'Other income', options: ['Rental', 'Government', 'Child support', 'Shares / dividends', 'None'] },
  { t: 'money', k: 'rent', label: 'Rental income', suffix: 'p.w.', when: (g) => has(g('other'), 'Rental') },
  { t: 'money', k: 'govt', label: 'Government payments', suffix: 'p.f.', when: (g) => has(g('other'), 'Government') },
  { t: 'money', k: 'csr', label: 'Child support received', suffix: 'p.m.', when: (g) => has(g('other'), 'Child support') },
];

const DEBT_KINDS = ['Car loan', 'Credit card', 'Personal loan', 'HECS', 'Buy now pay later', 'Tax debt', 'Child support paid'];

const SECTIONS: Section[] = [
  {
    k: 'goal', title: 'Goals',
    summary: (g) => join(g('purpose'), g('when'), g('price') && money(g('price'))),
    qs: [
      { t: 'chips', k: 'purpose', label: 'Looking to', options: ['Buy a home', 'Buy an investment', 'Refinance', 'Build', 'Release equity'] },
      { t: 'chips', k: 'found', label: 'Found a property?', options: ['Yes', 'Still looking'], when: (g) => g('purpose').startsWith('Buy') },
      { t: 'text', k: 'address', label: 'Property address', wide: true, when: (g) => g('found') === 'Yes' },
      { t: 'date', k: 'auction', label: 'Auction or offer date', when: (g) => g('found') === 'Yes' },
      { t: 'text', k: 'suburbs', label: 'Suburbs looking in', wide: true, when: (g) => g('found') === 'Still looking' },
      { t: 'chips', k: 'fhb', label: 'First home buyer?', options: yes, when: (g) => g('purpose') === 'Buy a home' },
      { t: 'multi', k: 'grants', label: 'Check for', options: ['First Home Guarantee', 'Stamp duty concession', 'FHOG (new build)'], when: (g) => g('fhb') === 'Yes' },
      { t: 'text', k: 'lender', label: 'Current lender', when: (g) => g('purpose') === 'Refinance' || g('purpose') === 'Release equity' },
      { t: 'multi', k: 'why', label: 'Why refinance', options: ['Better rate', 'Cash out', 'Consolidate debts', 'Fixed rate ending', 'Service issues'], when: (g) => g('purpose') === 'Refinance' },
      { t: 'money', k: 'price', label: 'Price or loan amount' },
      { t: 'chips', k: 'when', label: 'Timeframe', options: ['ASAP', '1–3 months', '3–6 months', '6+ months', 'Just exploring'] },
      { t: 'note', k: 'note', label: 'Goals and objectives (notes for the CA / LP)' },
    ],
  },
  {
    k: 'people', title: 'People',
    summary: (g, names) => join(names.join(' & '), g('status'), g('deps') === 'Yes' && `${Number(g('kids#') || 1)} dependant${Number(g('kids#') || 1) === 1 ? '' : 's'}`, g('residency')),
    qs: [
      { t: 'date', k: 'dob', label: 'Date of birth', to: 'contact' },
      { t: 'text', k: 'suburb', label: 'Lives in', to: 'contact' },
      { t: 'chips', k: 'residency', label: 'Residency', options: ['Citizen', 'Permanent resident', 'Visa'] },
      { t: 'text', k: 'visa', label: 'Visa subclass and expiry', when: (g) => g('residency') === 'Visa' },
      { t: 'chips', k: 'status', label: 'Relationship', options: ['Single', 'Married', 'De facto', 'Separated'] },
      { t: 'chips', k: 'joint', label: 'Partner applying too?', options: yes, when: (g) => g('status') === 'Married' || g('status') === 'De facto' },
      { t: 'text', k: 'p_name', label: 'Partner’s name', link: 'person', when: (g) => g('joint') === 'Yes' },
      { t: 'text', k: 'p_mobile', label: 'Mobile', when: (g) => g('joint') === 'Yes' && !!g('p_name') },
      { t: 'text', k: 'p_email', label: 'Email', when: (g) => g('joint') === 'Yes' && !!g('p_name') },
      { t: 'chips', k: 'others', label: 'Anyone else on the loan?', options: ['No', 'Yes, another person', 'Guarantor'] },
      { t: 'text', k: 'o_name', label: 'Their name', link: 'person', when: (g) => g('others') !== '' && g('others') !== 'No' },
      { t: 'chips', k: 'deps', label: 'Dependants?', options: yes },
      { t: 'rows', k: 'kids', label: 'Dependants', add: 'Add a dependant', title: (_, i) => `Dependant ${i + 1}`, when: (g) => g('deps') === 'Yes', qs: [
        { t: 'date', k: 'dob', label: 'Date of birth' },
      ] },
      { t: 'note', k: 'note', label: 'Notes' },
    ],
  },
  {
    k: 'inc', title: 'Income', each: true,
    summary: (g, names) => names.map((n, i) => g(`${i}.type`) && `${n.split(' ')[0]}: ${join(g(`${i}.type`), (g(`${i}.base`) || g(`${i}.taxable`)) && money(g(`${i}.base`) || g(`${i}.taxable`)))}`).filter(Boolean).join('  ·  '),
    qs: INCOME,
  },
  {
    k: 'prop', title: 'Property they own',
    summary: (g) => (g('own') === 'No' ? 'None' : g('own') === 'Yes' ? `${Number(g('list#') || 1)} propert${Number(g('list#') || 1) === 1 ? 'y' : 'ies'}` : ''),
    qs: [
      { t: 'chips', k: 'own', label: 'Own any property?', options: yes },
      { t: 'rows', k: 'list', label: 'Properties', add: 'Add a property', when: (g) => g('own') === 'Yes', title: (g, i) => g(`list.${i}.use`) || `Property ${i + 1}`, qs: [
        { t: 'chips', k: 'use', label: 'Use', options: ['Home', 'Investment', 'Holiday', 'Land'] },
        { t: 'text', k: 'address', label: 'Address', wide: true },
        { t: 'money', k: 'value', label: 'Their estimate' },
        { t: 'text', k: 'lender', label: 'Lender' },
        { t: 'money', k: 'owing', label: 'Owing' },
        { t: 'money', k: 'rent', label: 'Rent', suffix: 'p.w.', when: (g) => g('use') === 'Investment' || g('use') === 'Holiday' },
        { t: 'chips', k: 'keep', label: 'Plan', options: ['Keep', 'Sell', 'Refinance'] },
      ] },
      { t: 'note', k: 'note', label: 'Notes' },
    ],
  },
  {
    k: 'debt', title: 'Debts',
    summary: (g) => g('kinds') ? g('kinds').split('|').join(', ') : '',
    qs: [
      { t: 'multi', k: 'kinds', label: 'Any of these?', options: [...DEBT_KINDS, 'None'] },
      ...DEBT_KINDS.flatMap((d, i): Q[] => [
        { t: 'money', k: `d${i}a`, label: d === 'Credit card' ? 'Card limit' : d === 'HECS' ? 'HECS balance' : `${d} owing`, when: (g) => has(g('kinds'), d) },
        ...(d === 'HECS' ? [] : [{ t: 'money', k: `d${i}r`, label: 'Repayment', suffix: 'p.m.', when: (g: Get) => has(g('kinds'), d) } as Q]),
      ]),
      { t: 'money', k: 'living', label: 'Monthly living costs (their guess)' },
      { t: 'note', k: 'note', label: 'Notes' },
    ],
  },
  {
    k: 'cash', title: 'Deposit and banking',
    summary: (g) => join(g('savings') && `${money(g('savings'))} saved`, g('gift') === 'Yes' && 'gift', g('guar') === 'Yes' && 'guarantor', g('bank')),
    qs: [
      { t: 'text', k: 'bank', label: 'Banks with' },
      { t: 'money', k: 'savings', label: 'Savings and deposit' },
      { t: 'chips', k: 'gift', label: 'Gift from family?', options: yes },
      { t: 'money', k: 'giftamt', label: 'Gift amount', when: (g) => g('gift') === 'Yes' },
      { t: 'chips', k: 'guar', label: 'Guarantor?', options: yes },
      { t: 'text', k: 'guarwho', label: 'Who', link: 'person', when: (g) => g('guar') === 'Yes' },
      { t: 'chips', k: 'ids', label: 'Licence and passport?', options: ['Both', 'Licence only', 'Passport only', 'Neither'] },
      { t: 'note', k: 'note', label: 'Notes' },
    ],
  },
  {
    k: 'next', title: 'Next steps',
    summary: (g) => g('steps') ? g('steps').split('|').join(', ') : '',
    qs: [
      { t: 'multi', k: 'steps', label: 'Done', options: ['Meeting booked', 'Doc list sent', 'Privacy form sent', 'Credit check consent'] },
      { t: 'date', k: 'meet', label: 'Meeting date', when: (g) => has(g('steps'), 'Meeting booked') },
      { t: 'note', k: 'note', label: 'Notes' },
    ],
  },
];

export function FactFindMock({ id }: { id: string }) {
  const contact = useQuery({ queryKey: ['contact', id], queryFn: () => api<ContactDetail>(`/api/contacts/${id}`) });
  const everyone = useQuery({ queryKey: ['contacts', null], queryFn: () => api<Contact[]>('/api/contacts'), staleTime: 60_000 });
  const [v, setV] = useState<Vals>({});
  const [open, setOpen] = useState<Set<string>>(new Set(['goal']));
  const [notes, setNotes] = useState('');
  const [preview, setPreview] = useState(false);
  const set = (k: string, val: string) => setV((o) => ({ ...o, [k]: val }));
  const c = contact.data;
  const name = c ? `${c.first_name} ${c.last_name}`.trim() : '';
  const names = [name, v['people.joint'] === 'Yes' && v['people.p_name'] ? v['people.p_name'] : ''].filter(Boolean);
  const people = everyone.data ?? [];
  const companies = useMemo(() => new Set(people.map((p) => p.business?.trim().toLowerCase()).filter(Boolean) as string[]), [people]);
  const findPerson = (n: string) => people.find((p) => `${p.first_name} ${p.last_name}`.trim().toLowerCase() === n.trim().toLowerCase());

  const flip = (k: string) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  // What would happen in S1 for a field that links somewhere.
  const effect = (q: Input, val: string, scope: string) => {
    if (!val.trim()) return null;
    if (q.to === 'contact') return <span className="ffm-fx">Saves to {c?.first_name}’s contact</span>;
    if (q.link === 'company') return companies.has(val.trim().toLowerCase())
      ? <span className="ffm-fx ok">Links to {val.trim()} (in S1)</span>
      : <span className="ffm-fx">New company “{val.trim()}” will be created</span>;
    if (q.link === 'person') {
      const hit = findPerson(val);
      const role = scope === 'people' && q.k === 'p_name' ? `${v['people.status'] === 'Married' ? 'Spouse' : 'De facto'}, co-applicant` : scope === 'cash' ? 'Guarantor' : v['people.others'] === 'Guarantor' ? 'Guarantor' : 'Co-applicant';
      return hit
        ? <span className="ffm-fx ok">Links to {val.trim()} (in S1) · {role}</span>
        : <span className="ffm-fx">New contact “{val.trim()}” · {role}</span>;
    }
    return null;
  };

  const field = (q: Q, scope: string, g: Get): React.ReactNode => {
    if (q.when && !q.when(g)) return null;
    const key = `${scope}.${q.k}`;
    const val = v[key] ?? '';
    if (q.t === 'chips' || q.t === 'multi') return (
      <div key={key} className="ffm-q">
        <span className="ffm-l">{q.label}</span>
        <span className="ffm-chips">{q.options.map((o) => {
          const on = q.t === 'multi' ? has(val, o) : val === o;
          return <button key={o} type="button" className={'ffm-chip' + (on ? ' on' : '')} aria-pressed={on} onClick={() => {
            if (q.t === 'chips') return set(key, on ? '' : o);
            const cur = val ? val.split('|') : [];
            const next = o === 'None' ? (on ? [] : ['None']) : on ? cur.filter((x) => x !== o) : [...cur.filter((x) => x !== 'None'), o];
            set(key, next.join('|'));
          }}>{o}</button>;
        })}</span>
      </div>
    );
    if (q.t === 'note') return (
      <label key={key} className="ffm-q ffm-note"><span className="ffm-l">{q.label}</span>
        <textarea rows={1} value={val} placeholder="Anything else…" onChange={(e) => { set(key, e.target.value); e.target.style.height = 'auto'; e.target.style.height = e.target.scrollHeight + 'px'; }} /></label>
    );
    if (q.t === 'rows') {
      const n = Number(v[`${key}#`] || (q.when ? 1 : 0));
      return (
        <div key={key} className="ffm-rows">
          {Array.from({ length: n }, (_, i) => {
            const sub = `${key}.${i}`;
            const sg: Get = (k) => v[`${sub}.${k}`] ?? '';
            return <div key={i} className="ffm-row"><span className="ffm-rt">{q.title(g, i)}</span>{q.qs.map((qq) => field(qq, sub, sg))}</div>;
          })}
          <button type="button" className="linkbtn dark ffm-add" onClick={() => set(`${key}#`, String(n + 1))}>+ {q.add}</button>
        </div>
      );
    }
    const f = q as Input;
    return (
      <label key={key} className={'ffm-q' + (f.wide ? ' wide' : '')}>
        <span className="ffm-l">{q.label}</span>
        <span className="ffm-in">
          {f.t === 'money' && <i>$</i>}
          <input type={f.t === 'date' ? 'date' : 'text'} inputMode={f.t === 'money' || f.t === 'number' ? 'decimal' : undefined} value={val} onChange={(e) => set(key, e.target.value)} />
          {f.suffix && <i className="sfx">{f.suffix}</i>}
        </span>
        {f.t === 'text' && effect(f, val, scope)}
        {f.t === 'date' && f.to === 'contact' && val && <span className="ffm-fx">Saves to {c?.first_name}’s contact</span>}
      </label>
    );
  };

  // Copy for EFFI: the same clean text as today, made from the answers.
  const text = () => {
    const out: string[] = [`${names.join(' & ')}${v['goal.purpose'] ? ' – ' + v['goal.purpose'] : ''}`, ''];
    if (notes.trim()) out.push('Call Notes:', ...notes.trim().split('\n').map((l) => `- ${l}`), '');
    const walk = (qs: Q[], scope: string, g: Get, pad = '') => {
      for (const q of qs) {
        if (q.when && !q.when(g)) continue;
        const key = `${scope}.${q.k}`;
        if (q.t === 'rows') {
          const n = Number(v[`${key}#`] || 1);
          for (let i = 0; i < n; i++) { out.push(`${pad}- ${q.title(g, i)}`); const sub = `${key}.${i}`; walk(q.qs, sub, (k) => v[`${sub}.${k}`] ?? '', pad + '  '); }
          continue;
        }
        const val = v[key];
        if (!val) continue;
        const sfx = q.t === 'money' || q.t === 'number' ? (q as Input).suffix : undefined;
        out.push(`${pad}- ${q.label}: ${q.t === 'money' ? money(val) : val.split('|').join(', ')}${sfx ? ' ' + sfx : ''}`);
      }
    };
    for (const s of SECTIONS) {
      const start = out.length;
      out.push(s.title + ':');
      if (s.each) names.forEach((n, i) => { out.push(`- ${n}`); walk(s.qs, `${s.k}.${i}`, (k) => v[`${s.k}.${i}.${k}`] ?? '', '  '); });
      else walk(s.qs, s.k, (k) => v[`${s.k}.${k}`] ?? '');
      if (out.length === start + 1 || (s.each && out.length === start + 1 + names.length)) out.length = start; else out.push('');
    }
    return out.join('\n');
  };

  if (!c) return null;
  return (
    <div className="ffm">
      <div className="ffm-mock">Mock of the new Fact Find. Nothing here is saved.</div>
      <div className="ffm-card ffm-call">
        <div className="ffm-bar">
          <b>Call notes</b><span className="muted">{new Date().toLocaleDateString('en-AU', { day: '2-digit', month: '2-digit', year: '2-digit' }).replace(/\//g, '.')}</span>
          <span className="spacer" />
          <button type="button" className="btn sm" onClick={() => setPreview(true)}>Copy for EFFI</button>
        </div>
        <textarea className="ffm-free" rows={3} value={notes} placeholder={`Type anything as ${c.first_name} talks. Sort it into the sections below later, or leave it here.`}
          onChange={(e) => { setNotes(e.target.value); e.target.style.height = 'auto'; e.target.style.height = e.target.scrollHeight + 'px'; }} />
      </div>

      {SECTIONS.map((s) => {
        const isOpen = open.has(s.k);
        const g: Get = (k) => v[`${s.k}.${k}`] ?? '';
        const sum = s.summary(g, names);
        return (
          <section key={s.k} className={'ffm-card ffm-sec' + (isOpen ? ' open' : '')}>
            <button type="button" className="ffm-h" aria-expanded={isOpen} onClick={() => flip(s.k)}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
              <b>{s.title}</b>
              <span className={'ffm-sum' + (sum ? '' : ' none')}>{sum || 'Not asked yet'}</span>
            </button>
            {isOpen && (
              <div className="ffm-b">
                {s.each
                  ? names.map((n, i) => <div key={i} className="ffm-who"><span className="ffm-rt">{n}</span>{s.qs.map((q) => field(q, `${s.k}.${i}`, (k) => v[`${s.k}.${i}.${k}`] ?? ''))}</div>)
                  : s.qs.map((q) => field(q, s.k, g))}
              </div>
            )}
          </section>
        );
      })}
      <p className="enc">Income, debts and property stay in the Fact Find, encrypted. Only birth date and suburb go to the contact record; partners, guarantors and employers become linked records.</p>

      {preview && (
        <div className="pf-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) setPreview(false); }}>
          <div className="pf-dialog ffm-preview" role="dialog" aria-modal="true" aria-labelledby="ffm-ph">
            <h2 id="ffm-ph">What Copy for EFFI would paste</h2>
            <pre>{text()}</pre>
            <footer><button type="button" className="btn" onClick={() => setPreview(false)}>Close</button>
              <button type="button" className="btn primary" onClick={() => { void navigator.clipboard.writeText(text()).then(() => toast('Copied (mock)')).catch(() => toast('Copying is blocked here')); }}>Copy</button></footer>
          </div>
        </div>
      )}
    </div>
  );
}
