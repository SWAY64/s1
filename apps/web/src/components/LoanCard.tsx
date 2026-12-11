import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Contact, type ContactDetail, type Group, type RecDetail } from '../api';
import { Editable, EditableSelect } from './Editable';
import { StatusPill } from './StatusPill';
import { toast } from '../toast';
import { before, remember } from '../undo';
import { go, opens, swapTo } from '../router';
import { PersonPicker } from './PersonPicker';
import { ConfirmX } from './ConfirmX';
import { LinkOrText, type LinkOpt } from './LinkOrText';
import { statusText, type Sel } from '../wheel';
import { LoansLine, loansFor } from './Loans';

// One loan (a lead, deal, lodgement, settlement…) on the person's page: its
// stage and status, who's applying and the loan's details. Fact Find and
// Workshop sit on the contact's page; calls are logged against the contact. Edits save as you go.
// If the person has more than one loan, the tabs across the top switch between them.
const money = (v: string | number | null) => (v == null || v === '' ? '' : '$' + Number(v).toLocaleString('en-AU', { maximumFractionDigits: 0 }));
const short = (v: string | null) => { const n = Number(v); return !v ? '' : n >= 1e6 ? `$${(n / 1e6).toFixed(2).replace(/\.?0+$/, '')}m` : n >= 1e3 ? `$${Math.round(n / 1e3)}k` : `$${n}`; };
const day = (d: string) => new Date(d).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
const LODGED_ON = ['Lodged', 'Settled', 'Client', 'Discharged'];
const SETTLED_ON = ['Settled', 'Client', 'Discharged'];
const BUCKETS = ['Fast-Track', 'Pre-Approval', 'Early Stages'];

type Tab = { id: string; grp: string; status: string; value: string | null };

export function LoanCard({ id, loans, onPick, groups, compact, here }: { id: string; loans: Tab[]; onPick: (id: string) => void; groups?: Group[]; compact?: boolean; here?: string }) {
  const qc = useQueryClient();
  const [save, setSave] = useState<{ state: 'idle' | 'saving' | 'saved' | 'error'; at?: Date }>({ state: 'idle' });
  const [prio, setPrio] = useState(false);
  const [ask, setAsk] = useState(false);
  const rec = useQuery({ queryKey: ['record', id], queryFn: () => api<RecDetail>(`/api/pipeline/${id}`), retry: false });
  const rid = rec.data?.referrer_contact_id;
  const referrer = useQuery({ queryKey: ['contact', rid], queryFn: () => api<ContactDetail>(`/api/contacts/${rid}`), enabled: !!rid });
  const stage = (g: string) => groups?.find((x) => x.key === g)?.label ?? g;
  const colour = (g: string, s: string) => groups?.find((x) => x.key === g)?.statuses.find((x) => x.name === s)?.colour ?? '#999';

  const tabs = loans.length > 1 && (
    <div className="lc-tabs" role="tablist" aria-label="Their opportunities">
      {loans.map((l) => (
        <button key={l.id} type="button" role="tab" aria-selected={l.id === id} className={l.id === id ? 'on' : ''} onClick={() => onPick(l.id)}>
          <i className="dot" style={{ background: colour(l.grp, l.status) }} />{stage(l.grp)}{l.value ? <span className="num">{short(l.value)}</span> : null}
        </button>
      ))}
    </div>
  );
  // Everyone in Contacts: the people a Referrer, and the companies a Source, can link to.
  const everyone = useQuery({ queryKey: ['contacts', null], queryFn: () => api<Contact[]>('/api/contacts'), staleTime: 60_000 });
  const cls = compact ? 'lc compact' : 'pf-card lc';
  if (!rec.data) return <section className={cls}>{tabs}<p className="pf-empty">{rec.isError ? 'Couldn’t load this opportunity.' : 'Loading…'}</p></section>;
  const r = rec.data;

  const run = async (work: () => Promise<unknown>) => {
    setSave({ state: 'saving' });
    try { await work(); setSave({ state: 'saved', at: new Date() }); return true; }
    catch { setSave({ state: 'error' }); toast('Couldn’t save that. Check your connection and try again.'); return false; }
  };
  const refresh = (...keys: unknown[][]) => keys.forEach((k) => qc.invalidateQueries({ queryKey: k }));
  const patchRec = async (fields: Record<string, unknown>, local: Partial<RecDetail>, undoing = false) => {
    const was = undoing ? null : before(fields, qc.getQueryData<RecDetail>(['record', id]) as Record<string, unknown> | undefined);
    if (was) remember(`${was.what} change`, () => patchRec(was.fields, was.local as Partial<RecDetail>, true));
    qc.setQueryData<RecDetail>(['record', id], (old) => (old ? { ...old, ...local } : old));
    await run(() => api(`/api/pipeline/${id}`, { method: 'PATCH', json: fields }));
    refresh(['record', id], ['pipeline'], ['lodgements', id]);
  };
  // Source and Referrer: linked to a record, typed as plain text, or cleared. Undo puts back what was there.
  const isCo = (c: Contact) => !c.last_name.trim() && !!c.business && c.business.trim().toLowerCase() === c.first_name.trim().toLowerCase();
  const companyOpts: LinkOpt[] = (everyone.data ?? []).filter(isCo).map((c) => ({ id: c.id, name: c.first_name, sub: c.category }));
  const personOpts: LinkOpt[] = (everyone.data ?? []).filter((c) => !isCo(c)).map((c) => ({ id: c.id, name: `${c.first_name} ${c.last_name}`.trim(), sub: c.business }));
  type Now = { link: LinkOpt | null; text: string | null };
  const nowOf = (f: 'source' | 'referrer'): Now => (f === 'source'
    ? { link: r?.source_company_id ? { id: r.source_company_id, name: r.source ?? '' } : null, text: r?.source_company_id ? null : r?.source ?? null }
    : { link: rid ? { id: rid, name: r?.referrer ?? '' } : null, text: rid ? null : r?.referrer_text ?? null });
  const setLinked = async (f: 'source' | 'referrer', link: LinkOpt | null, text: string | null = null, offerUndo = true) => {
    const was = nowOf(f);
    if (f === 'source') await patchRec({ sourceCompanyId: link?.id ?? null, source: link ? link.name : text }, { source_company_id: link?.id ?? null, source: link ? link.name : text } as Partial<RecDetail>, true);
    else await patchRec({ referrerId: link?.id ?? null, referrerText: link ? null : text }, { referrer_contact_id: link?.id ?? null, referrer: link?.name ?? null, referrer_text: link ? null : text } as Partial<RecDetail>, true);
    const label = f === 'source' ? 'Source' : 'Referrer';
    if (offerUndo) toast(link ? `${label}: ${link.name}` : text ? `${label}: ${text} (not linked)` : `${label} removed`, () => void setLinked(f, was.link, was.text, false));
  };
  const changeStatus = async (to: Sel, from: Sel, offerUndo = true) => {
    qc.setQueryData<RecDetail>(['record', id], (old) => (old ? { ...old, grp: to.grp, status: to.status, ...(to.attempts ? { call_attempts: to.attempts } : {}) } : old));
    const ok = await run(() => api(`/api/pipeline/${id}/status`, { method: 'PATCH', json: to }));
    refresh(['record', id], ['activity', id], ['groups'], ['pipeline'], ['contact'], ['contacts'], ['lodgements', id]);   // (Lead / Deal / Client labels follow)
    if (ok && offerUndo) toast(to.grp !== from.grp ? `Moved to ${stage(to.grp)} · ${statusText(to)}` : `Moved to ${statusText(to)}`, () => void changeStatus(from, to, false));
  };
  // Referral fee: the saved amount if there is one, otherwise worked out from the referrer's terms.
  const terms = referrer.data?.referral_terms;
  const est = r.value && terms?.fee_type === 'pct' && terms.rate_pct ? Number(r.value) * Number(terms.rate_pct) / 100
    : terms?.fee_type === 'flat' && terms.amount ? Number(terms.amount) : null;
  const fee = r.referral_fee != null ? money(r.referral_fee) : est != null ? money(est) : null;
  const feeText = !r.referrer ? 'None' : !r.referral_fee_payable ? 'Not payable on this one' : fee ? `${fee} · ${r.referral_fee_paid_on ? 'paid ' + day(r.referral_fee_paid_on) : 'at settlement'}`
    : terms?.fee_type === 'none' ? 'No fee' : 'Not agreed yet';

  // The Loans view sits on the person's page: open it there (in place when already on it), showing this opportunity.
  const openLoans = (person: string) => {
    loansFor.id = id;
    const page = here ?? person;
    if (location.hash.startsWith('#/contact/' + page) || /^#\/(call|docs|workshop|quickli|scenario|loans)\//.test(location.hash) && location.hash.endsWith('/' + page)) swapTo('loans/' + page);
    else go('loans/' + page);
  };

  const remove = async () => {
    setAsk(false);
    try {
      await api(`/api/pipeline/${id}`, { method: 'DELETE' });
      refresh(['pipeline'], ['groups'], ['record', id], ['activity', id], ['contact'], ['contacts']);
      toast(`${stage(r.grp)} opportunity moved to Recently deleted`, async () => { await api(`/api/pipeline/${id}/restore`, { method: 'POST' }); refresh(['pipeline'], ['groups'], ['record', id], ['contact'], ['contacts']); });
    } catch { toast('Couldn’t delete it. Nothing was changed.'); }
  };

  return (
    <section className={cls} aria-label="Opportunity">
      {ask && createPortal(
        <div className="pf-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) setAsk(false); }} onKeyDown={(e) => { if (e.key === 'Escape') setAsk(false); }}>
          <div className="pf-dialog" role="alertdialog" aria-modal="true" aria-labelledby="lcd-h">
            <h2 id="lcd-h">Delete this opportunity?</h2>
            <p><b>{stage(r.grp)} · {r.status}</b>{r.value ? ` · ${money(r.value)}` : ''} for {r.name}. Its notes and stage history go with it. Their Fact Find stays with them.</p>
            <p>It moves to Recently deleted, where you can restore it for 30 days. After that it’s removed for good.</p>
            <footer><button type="button" className="btn" autoFocus onClick={() => setAsk(false)}>Cancel</button><button type="button" className="btn dangerbtn" onClick={() => void remove()}>Delete</button></footer>
          </div>
        </div>, document.body)}
      {tabs}
      <div className="lc-top">
        <StatusPill full grp={r.grp} status={r.status} attempts={r.call_attempts} groups={groups} onChange={changeStatus} />
        <EditableSelect label="Bucket" value={r.bucket} options={BUCKETS} placeholder="Bucket" onSave={(v) => patchRec({ bucket: v }, { bucket: v })} />
        <Editable className="num pillish" kind="money" label="Deal value" placeholder="Value" value={r.value == null ? null : String(Math.round(Number(r.value)))} display={money}
          onSave={(v) => patchRec({ value: v === '' ? null : Number(v) }, { value: v === '' ? null : v })} />
        <Editable className="pillish" label="Purpose" placeholder="Purpose" value={r.purpose} onSave={(v) => patchRec({ purpose: v }, { purpose: v || null })} />
        <span className="spacer" />
        <button type="button" className="pf-cog sm lc-del" aria-label="Delete this opportunity" title="Delete opportunity" onClick={() => setAsk(true)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>
        </button>
        <span className={'saved ' + save.state} role="status" aria-live="polite">
          {save.state !== 'idle' && <><i />{save.state === 'saving' ? 'Saving…' : save.state === 'error' ? 'Not saved' : `Saved ${save.at!.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }).replace(' ', '').toLowerCase()}`}</>}
        </span>
      </div>

      <Applicants r={r} here={here} onChange={() => refresh(['record', id], ['pipeline'], ['groups'], ['contact'], ['contacts'])} />

      <dl className="lc-kv">
        <div><dt>Received</dt><dd className="num">{day(r.received_on)} · {r.days}d ago</dd></div>
        {/* Source: a company record (linked, counted in reports) or plain text (not linked). */}
        <div><dt>Source</dt><dd><LinkOrText what="Source" placeholder="Which company?" options={companyOpts} onOpen={(cid) => go('contact/' + cid)}
          linked={r.source_company_id ? { id: r.source_company_id, name: r.source ?? '—' } : null} text={r.source_company_id ? null : r.source}
          onLink={(o) => void setLinked('source', o)} onText={(t) => void setLinked('source', null, t)} onClear={() => void setLinked('source', null)} /></dd></div>
        {/* Referrer: a contact (linked: "Referred by", Referral Partner, counted in reports) or plain text (not linked). */}
        <div><dt>Referrer</dt><dd><LinkOrText what="Referrer" placeholder="Who referred?" options={personOpts} onOpen={(cid) => go('contact/' + cid)}
          linked={rid ? { id: rid, name: r.referrer ?? '—' } : null} text={rid ? null : r.referrer_text ?? null}
          onLink={(o) => void setLinked('referrer', o)} onText={(t) => void setLinked('referrer', null, t)} onClear={() => void setLinked('referrer', null)} /></dd></div>
        <div><dt>Referral fee</dt><dd className="num">{feeText}</dd></div>
        <div><dt>Credit Analyst</dt><dd><Editable label="Credit Analyst" value={r.credit_analyst} placeholder="Not assigned" onSave={(v) => patchRec({ creditAnalyst: v }, { credit_analyst: v || null })} /></dd></div>
        <div><dt>Loan Processor</dt><dd><Editable label="Loan Processor" value={r.loan_processor} placeholder="Not assigned" onSave={(v) => patchRec({ loanProcessor: v }, { loan_processor: v || null })} /></dd></div>
        {/* Lodgements and splits (Loan Book): a line each here, the full view opens beside. Not on a Lead. */}
        {r.grp !== 'Lead' && <div><dt>Loans</dt><dd><LoansLine rec={id} onOpen={() => openLoans(r.contact_id)} /></dd></div>}
        <div><dt>Lender</dt><dd><Editable label="Lender" value={r.lender} placeholder="Not chosen" onSave={(v) => patchRec({ lender: v }, { lender: v || null })} /></dd></div>
        {(r.lodged_on || LODGED_ON.includes(r.grp)) && <div><dt>Lodged</dt><dd><Editable className="num" kind="date" label="Lodgement date" placeholder="Add date" value={r.lodged_on} display={day} onSave={(v) => patchRec({ lodgedOn: v || null }, { lodged_on: v || null })} /></dd></div>}
        {(r.settled_on || SETTLED_ON.includes(r.grp)) && <div><dt>Settled</dt><dd><Editable className="num" kind="date" label="Settlement date" placeholder="Add date" value={r.settled_on} display={day} onSave={(v) => patchRec({ settledOn: v || null }, { settled_on: v || null })} /></dd></div>}
        {r.loan_id && <div><dt>Loan ID</dt><dd><Editable className="num" label="Loan ID" value={r.loan_id} onSave={(v) => patchRec({ loanId: v }, { loan_id: v || null })} /></dd></div>}
        <div><dt>In EFFI</dt><dd>
          <button type="button" className="toggle" role="switch" aria-checked={r.in_effi} aria-label="In EFFI" onClick={() => patchRec({ inEffi: !r.in_effi }, { in_effi: !r.in_effi })}><i /></button>
          <span className="toggle-text">{r.in_effi ? 'Yes' : 'Not yet'}</span></dd></div>
        <div><dt>Priority</dt><dd>
          <button type="button" className="linkbtn dark lc-prio" aria-expanded={prio} onClick={() => setPrio(!prio)}><b className="num">{r.score.total}</b> {prio ? 'Hide' : 'Why'}</button>
          {prio && <span className="lc-prio-b">
            <span>Days since received</span><span className="num">+{r.score.age}</span>
            <span>Deal value</span><span className="num">+{r.score.value}</span>
            <span>Bucket</span><span className="num">+{r.score.bucket}</span>
            <span>Docs speed</span><span className="num">+{r.score.docs}</span>
            <span>Call attempts</span><span className="num">{r.score.attempts}</span>
          </span>}
        </dd></div>
      </dl>
    </section>
  );
}

// Everyone on the loan, the same list on every applicant's page: the primary applicant first (tagged Primary), then
// the co-applicants. The person whose page this is shows as plain text; the others open their page. Add someone,
// remove a co-applicant, or make one the primary (they swap).
function Applicants({ r, here, onChange }: { r: RecDetail; here?: string; onChange: () => void }) {
  const [adding, setAdding] = useState<false | 'co' | 'guar'>(false);
  const co = r.co ?? [], guar = r.guar ?? [];
  const all = [{ id: r.contact_id, name: r.name, primary: true }, ...co.map((p) => ({ ...p, primary: false }))];
  const run = async (work: () => Promise<unknown>, fail: string) => { try { await work(); onChange(); return true; } catch { toast(fail); return false; } };
  const add = (p: { id: string; name: string }) => run(() => api(`/api/pipeline/${r.id}/applicants`, { method: 'POST', json: { contactId: p.id } }), 'Couldn’t add them.')
    .then((ok) => { if (ok) { setAdding(false); toast(`${p.name} added as a co-applicant`, () => run(() => api(`/api/pipeline/${r.id}/applicants/${p.id}`, { method: 'DELETE' }), 'Couldn’t undo that.')); } });
  const remove = (p: { id: string; name: string }) => run(() => api(`/api/pipeline/${r.id}/applicants/${p.id}`, { method: 'DELETE' }), 'Couldn’t remove them.')
    .then((ok) => ok && toast(`${p.name} is no longer on this opportunity`, () => run(() => api(`/api/pipeline/${r.id}/applicants`, { method: 'POST', json: { contactId: p.id } }), 'Couldn’t undo that.')));
  // Guarantors: on the opportunity, listed under the applicants with an amber tag (not applying, so never primary).
  const addGuar = (p: { id: string; name: string }) => run(() => api(`/api/pipeline/${r.id}/guarantors`, { method: 'POST', json: { contactId: p.id } }), 'Couldn’t add them.')
    .then((ok) => { if (ok) { setAdding(false); toast(`${p.name} added as a guarantor`, () => run(() => api(`/api/pipeline/${r.id}/guarantors/${p.id}`, { method: 'DELETE' }), 'Couldn’t undo that.')); } });
  const removeGuar = (p: { id: string; name: string }) => run(() => api(`/api/pipeline/${r.id}/guarantors/${p.id}`, { method: 'DELETE' }), 'Couldn’t remove them.')
    .then((ok) => ok && toast(`${p.name} is no longer a guarantor here`, () => run(() => api(`/api/pipeline/${r.id}/guarantors`, { method: 'POST', json: { contactId: p.id } }), 'Couldn’t undo that.')));
  const primary = (p: { id: string; name: string }) => run(() => api(`/api/pipeline/${r.id}/applicants/${p.id}/primary`, { method: 'POST' }), 'Couldn’t change the primary applicant.')
    .then((ok) => ok && toast(`${p.name} is now the primary applicant`, () => run(() => api(`/api/pipeline/${r.id}/applicants/${r.contact_id}/primary`, { method: 'POST' }), 'Couldn’t undo that.')));
  return (
    <div className="lc-apps">
      <span className="lc-lab">Applicants</span>
      <div className="lc-applist">
        {all.map((p) => (
          <span key={p.id} className={'lc-app' + (p.id === here ? ' here' : '')}>
            {p.id === here ? <span className="lc-appname">{p.name}</span>
              : <button type="button" className="linkbtn dark" {...opens('contact/' + p.id, () => go('contact/' + p.id))}>{p.name}</button>}
            {p.primary && <i className="lc-primary">Primary</i>}
            {!p.primary && (
              <span className="lc-appacts">
                <button type="button" className="pf-copy" aria-label={`Make ${p.name} the primary applicant`} title="Make primary" onClick={() => void primary(p)}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z" /></svg></button>
                {p.id !== here && <ConfirmX label={`Take ${p.name} off this opportunity`} confirm="Remove co-applicant" onConfirm={() => void remove(p)} />}
              </span>
            )}
          </span>
        ))}
        {guar.map((p) => (
          <span key={'g' + p.id} className={'lc-app' + (p.id === here ? ' here' : '')}>
            {p.id === here ? <span className="lc-appname">{p.name}</span>
              : <button type="button" className="linkbtn dark" {...opens('contact/' + p.id, () => go('contact/' + p.id))}>{p.name}</button>}
            <i className="lc-primary lc-guar">Guarantor</i>
            <span className="lc-appacts">{p.id !== here && <ConfirmX label={`Take ${p.name} off as guarantor`} confirm="Remove guarantor" onConfirm={() => void removeGuar(p)} />}</span>
          </span>
        ))}
        {adding ? (
          <span className="lc-appadd"><PersonPicker value={null} placeholder={adding === 'guar' ? 'Who’s guaranteeing?' : 'Who’s applying with them?'} onPick={(p) => void (adding === 'guar' ? addGuar(p) : add(p))} onClear={() => {}} />
            <button type="button" className="btn sm" onClick={() => setAdding(false)}>Cancel</button></span>
        ) : <span className="lc-addapps"><button type="button" className="linkbtn dark lc-addapp" onClick={() => setAdding('co')}>+ Add co-applicant</button>
            <button type="button" className="linkbtn dark lc-addapp" onClick={() => setAdding('guar')}>+ Add guarantor</button></span>}
      </div>
    </div>
  );
}
