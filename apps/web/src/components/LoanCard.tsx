import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type ContactDetail, type Group, type RecDetail } from '../api';
import { Editable, EditableSelect } from './Editable';
import { StatusPill } from './StatusPill';
import { toast } from '../toast';
import { before, remember } from '../undo';
import { go, opens } from '../router';
import { PersonPicker } from './PersonPicker';
import type { Sel } from '../wheel';

// One loan (a lead, deal, lodgement, settlement…) on the person's page: its
// stage and status, the working buttons (Initial Call, Workshop, call attempts),
// the next step and the loan's details. Edits save as you go.
// If the person has more than one loan, the tabs across the top switch between them.
const money = (v: string | number | null) => (v == null || v === '' ? '' : '$' + Number(v).toLocaleString('en-AU', { maximumFractionDigits: 0 }));
const short = (v: string | null) => { const n = Number(v); return !v ? '' : n >= 1e6 ? `$${(n / 1e6).toFixed(2).replace(/\.?0+$/, '')}m` : n >= 1e3 ? `$${Math.round(n / 1e3)}k` : `$${n}`; };
const day = (d: string) => new Date(d).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
const LODGED_ON = ['Lodged', 'Settled', 'Client', 'Discharged'];
const SETTLED_ON = ['Settled', 'Client', 'Discharged'];
const BUCKETS = ['Fast-Track', 'Pre-Approval', 'Early Stages'];

type Tab = { id: string; grp: string; status: string; value: string | null };

export function LoanCard({ id, loans, onPick, groups, compact }: { id: string; loans: Tab[]; onPick: (id: string) => void; groups?: Group[]; compact?: boolean }) {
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
    refresh(['record', id], ['pipeline']);
  };
  const changeStatus = async (to: Sel, from: Sel, offerUndo = true) => {
    qc.setQueryData<RecDetail>(['record', id], (old) => (old ? { ...old, grp: to.grp, status: to.status } : old));
    const ok = await run(() => api(`/api/pipeline/${id}/status`, { method: 'PATCH', json: to }));
    refresh(['record', id], ['activity', id], ['groups'], ['pipeline']);
    if (ok && offerUndo) toast(to.grp !== from.grp ? `Moved to ${stage(to.grp)} · ${to.status}` : `Moved to ${to.status}`, () => void changeStatus(from, to, false));
  };
  const logCall = async () => {
    let n = 0;
    const ok = await run(async () => { n = (await api<{ attempts: number }>(`/api/pipeline/${id}/call-attempt`, { method: 'POST' })).attempts; });
    refresh(['record', id], ['activity', id], ['groups'], ['pipeline']);
    if (ok) toast(`Call attempt ${n} logged`);
  };

  // Referral fee: the saved amount if there is one, otherwise worked out from the referrer's terms.
  const terms = referrer.data?.referral_terms;
  const est = r.value && terms?.fee_type === 'pct' && terms.rate_pct ? Number(r.value) * Number(terms.rate_pct) / 100
    : terms?.fee_type === 'flat' && terms.amount ? Number(terms.amount) : null;
  const fee = r.referral_fee != null ? money(r.referral_fee) : est != null ? money(est) : null;
  const feeText = !r.referrer ? 'None' : !r.referral_fee_payable ? 'Not payable on this one' : fee ? `${fee} · ${r.referral_fee_paid_on ? 'paid ' + day(r.referral_fee_paid_on) : 'at settlement'}`
    : terms?.fee_type === 'none' ? 'No fee' : 'Not agreed yet';

  const remove = async () => {
    setAsk(false);
    try {
      await api(`/api/pipeline/${id}`, { method: 'DELETE' });
      refresh(['pipeline'], ['groups'], ['record', id], ['activity', id]);
      toast(`${stage(r.grp)} opportunity moved to Recently deleted`, async () => { await api(`/api/pipeline/${id}/restore`, { method: 'POST' }); refresh(['pipeline'], ['groups'], ['record', id]); });
    } catch { toast('Couldn’t delete it. Nothing was changed.'); }
  };

  return (
    <section className={cls} aria-label="Opportunity">
      {ask && createPortal(
        <div className="pf-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) setAsk(false); }} onKeyDown={(e) => { if (e.key === 'Escape') setAsk(false); }}>
          <div className="pf-dialog" role="alertdialog" aria-modal="true" aria-labelledby="lcd-h">
            <h2 id="lcd-h">Delete this opportunity?</h2>
            <p><b>{stage(r.grp)} · {r.status}</b>{r.value ? ` · ${money(r.value)}` : ''} for {r.name}. Its notes, stage history and Initial Call notes go with it.</p>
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

      <Applicants r={r} onChange={() => refresh(['record', id], ['pipeline'], ['groups'])} />

      <div className="lc-btns">
        <button className="btn sm" type="button" onClick={() => go('call/' + id)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 3h9l4 4v14H6z" /><path d="M9 12h7M9 16h7M9 8h3" /></svg>
          Initial Call{r.has_call_notes && <i className="hasdot" title="Notes saved" />}
        </button>
        <button className="btn sm" type="button" onClick={() => go('workshop/' + id)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="8" height="7" rx="1.5" /><rect x="13" y="4" width="8" height="11" rx="1.5" /><rect x="3" y="13" width="8" height="7" rx="1.5" /></svg>
          Workshop
        </button>
        <button className="btn sm" type="button" onClick={() => void logCall()}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2Z" /></svg>
          Log call attempt{r.call_attempts ? <span className="num lc-n">{r.call_attempts}</span> : null}
        </button>
      </div>

      <div className="lc-next"><span className="lc-lab">Next step</span><Editable label="Next step" placeholder="Add the next step" value={r.next_step} onSave={(v) => patchRec({ nextStep: v }, { next_step: v || null })} /></div>

      <dl className="lc-kv">
        <div><dt>Received</dt><dd className="num">{day(r.received_on)} · {r.days}d ago</dd></div>
        <div><dt>Source</dt><dd><Editable label="Source" value={r.source} onSave={(v) => patchRec({ source: v }, { source: v || null })} /></dd></div>
        <div><dt>Referrer</dt><dd>{r.referrer ? <button type="button" className="linkbtn dark" onClick={() => rid && go('contact/' + rid)}>{r.referrer}</button> : <span className="muted">None</span>}</dd></div>
        <div><dt>Referral fee</dt><dd className="num">{feeText}</dd></div>
        <div><dt>Credit Analyst</dt><dd><Editable label="Credit Analyst" value={r.credit_analyst} placeholder="Not assigned" onSave={(v) => patchRec({ creditAnalyst: v }, { credit_analyst: v || null })} /></dd></div>
        <div><dt>Loan Processor</dt><dd><Editable label="Loan Processor" value={r.loan_processor} placeholder="Not assigned" onSave={(v) => patchRec({ loanProcessor: v }, { loan_processor: v || null })} /></dd></div>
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

// Who's applying: the primary applicant, then any co-applicants. Add someone,
// remove them, or make a co-applicant the primary (they swap).
function Applicants({ r, onChange }: { r: RecDetail; onChange: () => void }) {
  const [adding, setAdding] = useState(false);
  const co = r.co ?? [];
  const run = async (work: () => Promise<unknown>, fail: string) => { try { await work(); onChange(); return true; } catch { toast(fail); return false; } };
  const add = (p: { id: string; name: string }) => run(() => api(`/api/pipeline/${r.id}/applicants`, { method: 'POST', json: { contactId: p.id } }), 'Couldn’t add them.')
    .then((ok) => { if (ok) { setAdding(false); toast(`${p.name} added as a co-applicant`, () => run(() => api(`/api/pipeline/${r.id}/applicants/${p.id}`, { method: 'DELETE' }), 'Couldn’t undo that.')); } });
  const remove = (p: { id: string; name: string }) => run(() => api(`/api/pipeline/${r.id}/applicants/${p.id}`, { method: 'DELETE' }), 'Couldn’t remove them.')
    .then((ok) => ok && toast(`${p.name} is no longer on this opportunity`, () => run(() => api(`/api/pipeline/${r.id}/applicants`, { method: 'POST', json: { contactId: p.id } }), 'Couldn’t undo that.')));
  const primary = (p: { id: string; name: string }) => run(() => api(`/api/pipeline/${r.id}/applicants/${p.id}/primary`, { method: 'POST' }), 'Couldn’t change the primary applicant.')
    .then((ok) => ok && toast(`${p.name} is now the primary applicant`, () => run(() => api(`/api/pipeline/${r.id}/applicants/${r.contact_id}/primary`, { method: 'POST' }), 'Couldn’t undo that.')));
  return (
    <div className="lc-apps">
      <span className="lc-lab">Applicants</span>
      <div className="lc-applist">
        <span className="lc-app main"><button type="button" className="linkbtn dark" {...opens('contact/' + r.contact_id, () => go('contact/' + r.contact_id))}>{r.name}</button><i>Primary</i></span>
        {co.map((p) => (
          <span key={p.id} className="lc-app">
            <button type="button" className="linkbtn dark" {...opens('contact/' + p.id, () => go('contact/' + p.id))}>{p.name}</button><i>Co-applicant</i>
            <span className="lc-appacts">
              <button type="button" className="pf-copy" aria-label={`Make ${p.name} the primary applicant`} title="Make primary" onClick={() => void primary(p)}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z" /></svg></button>
              <button type="button" className="pf-copy" aria-label={`Take ${p.name} off this opportunity`} title="Remove" onClick={() => void remove(p)}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
            </span>
          </span>
        ))}
        {adding ? (
          <span className="lc-appadd"><PersonPicker value={null} placeholder="Who’s applying with them?" onPick={(p) => void add(p)} onClear={() => {}} />
            <button type="button" className="btn sm" onClick={() => setAdding(false)}>Cancel</button></span>
        ) : <button type="button" className="linkbtn dark lc-addapp" onClick={() => setAdding(true)}>+ Add co-applicant</button>}
      </div>
    </div>
  );
}
