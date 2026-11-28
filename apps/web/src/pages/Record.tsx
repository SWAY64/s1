import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type Activity, type ContactDetail, type Group, type RecDetail, type Relationship } from '../api';
import { Editable, EditableSelect } from '../components/Editable';
import { openContact } from '../sheet';
import { StatusPill } from '../components/StatusPill';
import { toast } from '../toast';
import { go, opens } from '../router';
import type { Sel } from '../wheel';

const money = (v: string | number | null) => (v == null || v === '' ? '' : '$' + Number(v).toLocaleString('en-AU', { maximumFractionDigits: 0 }));
const day = (d: string) => new Date(d).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
const dayYear = (d: string) => new Date(d).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
const LODGED_ON = ['Lodged', 'Settled', 'Client', 'Discharged'];
const SETTLED_ON = ['Settled', 'Client', 'Discharged'];
const when = (d: string) => {
  const t = new Date(d);
  return `${t.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })}, ${t.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }).replace(' ', '').toLowerCase()}`;
};
const initials = (n: string) => n.replace('&', ' ').split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
const BUCKETS = ['Fast-Track', 'Pre-Approval', 'Early Stages'];

// Which bars and sections are open is remembered on this device.
type Prefs = { l: boolean; r: boolean; sec: Record<string, boolean> };
const DEFAULTS: Prefs = { l: true, r: true, sec: { details: true, next: true, rel: true, prio: false } };
function usePrefs(): [Prefs, (change: (p: Prefs) => Prefs) => void] {
  const [p, setP] = useState<Prefs>(() => {
    try { const s = JSON.parse(localStorage.getItem('s1.record.bars') ?? '{}'); return { ...DEFAULTS, ...s, sec: { ...DEFAULTS.sec, ...(s.sec ?? {}) } }; } catch { return DEFAULTS; }
  });
  // Changes are applied to the latest state, so two quick clicks can't overwrite each other.
  return [p, (change) => setP((old) => { const n = change(old); try { localStorage.setItem('s1.record.bars', JSON.stringify(n)); } catch { /* private window: fine */ } return n; })];
}

const Chevron = () => <svg className="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>;
const Arrow = ({ left }: { left: boolean }) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d={left ? 'm15 6-6 6 6 6' : 'm9 6 6 6-6 6'} /></svg>;

export function RecordPage({ id }: { id: string }) {
  const qc = useQueryClient();
  const [prefs, setPrefs] = usePrefs();
  const [save, setSave] = useState<{ state: 'idle' | 'saving' | 'saved' | 'error'; at?: Date }>({ state: 'idle' });
  const [note, setNote] = useState('');

  const rec = useQuery({ queryKey: ['record', id], queryFn: () => api<RecDetail>(`/api/pipeline/${id}`), retry: false });
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api<Group[]>('/api/pipeline/groups') });
  const activity = useQuery({ queryKey: ['activity', id], queryFn: () => api<Activity[]>(`/api/pipeline/${id}/activity`), enabled: rec.isSuccess });
  const cid = rec.data?.contact_id, rid = rec.data?.referrer_contact_id;
  const contact = useQuery({ queryKey: ['contact', cid], queryFn: () => api<ContactDetail>(`/api/contacts/${cid}`), enabled: !!cid });
  const referrer = useQuery({ queryKey: ['contact', rid], queryFn: () => api<ContactDetail>(`/api/contacts/${rid}`), enabled: !!rid });
  const rels = useQuery({ queryKey: ['rels', cid], queryFn: () => api<Relationship[]>(`/api/contacts/${cid}/relationships`), enabled: !!cid });

  if (rec.isLoading) return null;
  if (rec.error || !rec.data) {
    const gone = rec.error instanceof ApiError && (rec.error.status === 404 || rec.error.status === 400);
    return <div className="empty">{gone ? 'That client isn’t here.' : 'Couldn’t load this client.'} <button className="linkbtn dark" onClick={() => go('pipeline')}>Back to Pipeline</button></div>;
  }
  const r = rec.data;

  // Every edit goes through here: shows Saving… then Saved, or says clearly if it failed.
  const run = async (work: () => Promise<unknown>) => {
    setSave({ state: 'saving' });
    try { await work(); setSave({ state: 'saved', at: new Date() }); return true; }
    catch { setSave({ state: 'error' }); toast('Couldn’t save that. Check your connection and try again.'); return false; }
  };
  const refresh = (...keys: unknown[][]) => keys.forEach((k) => qc.invalidateQueries({ queryKey: k }));

  const patchRec = async (fields: Record<string, unknown>, local: Partial<RecDetail>) => {
    qc.setQueryData<RecDetail>(['record', id], (old) => (old ? { ...old, ...local } : old));
    await run(() => api(`/api/pipeline/${id}`, { method: 'PATCH', json: fields }));
    refresh(['record', id], ['pipeline']);
  };
  const patchContact = async (fields: Record<string, unknown>) => {
    await run(() => api(`/api/contacts/${cid}`, { method: 'PATCH', json: fields }));
    refresh(['contact', cid], ['contacts']);
  };
  const changeStatus = async (to: Sel, from: Sel, offerUndo = true) => {
    qc.setQueryData<RecDetail>(['record', id], (old) => (old ? { ...old, grp: to.grp, status: to.status } : old));
    const ok = await run(() => api(`/api/pipeline/${id}/status`, { method: 'PATCH', json: to }));
    refresh(['record', id], ['activity', id], ['groups'], ['pipeline']);
    if (ok && offerUndo) {
      const label = groups.data?.find((g) => g.key === to.grp)?.label ?? to.grp;
      toast(to.grp !== from.grp ? `${r.name} moved to ${label} · ${to.status}` : `${r.name} moved to ${to.status}`, () => void changeStatus(from, to, false));
    }
  };
  const logCall = async () => {
    let n = 0;
    const ok = await run(async () => { n = (await api<{ attempts: number }>(`/api/pipeline/${id}/call-attempt`, { method: 'POST' })).attempts; });
    refresh(['record', id], ['activity', id], ['groups'], ['pipeline']);
    if (ok) toast(`Call attempt ${n} logged`);
  };
  const addNote = async () => {
    const body = note.trim(); if (!body) return;
    setNote('');
    let noteId = '';
    const ok = await run(async () => { noteId = (await api<{ id: string }>(`/api/pipeline/${id}/activity`, { method: 'POST', json: { body } })).id; });
    refresh(['activity', id]);
    if (ok) toast('Note added', async () => { await api(`/api/pipeline/${id}/activity/${noteId}`, { method: 'DELETE' }); refresh(['activity', id]); setNote(body); });
    else setNote(body);
  };

  // Referral fee: the saved amount if there is one, otherwise worked out from the referrer's terms.
  const terms = referrer.data?.referral_terms;
  const est = r.value && terms?.fee_type === 'pct' && terms.rate_pct ? Number(r.value) * Number(terms.rate_pct) / 100
    : terms?.fee_type === 'flat' && terms.amount ? Number(terms.amount) : null;
  const fee = r.referral_fee != null ? money(r.referral_fee) : est != null ? money(est) : null;
  const feeText = !r.referrer ? 'None' : !r.referral_fee_payable ? 'Not payable on this one' : fee ? `${fee} · ${r.referral_fee_paid_on ? 'paid ' + day(r.referral_fee_paid_on) : 'at settlement'}`
    : terms?.fee_type === 'none' ? 'No fee' : 'Not agreed yet';

  const sec = (k: string) => ({ open: prefs.sec[k], onToggle: (e: React.SyntheticEvent<HTMLDetailsElement>) => { const o = e.currentTarget.open; if (o !== prefs.sec[k]) setPrefs((p) => ({ ...p, sec: { ...p.sec, [k]: o } })); } });
  const out = rels.data?.filter((x) => x.direction === 'out') ?? [];

  return (
    <div className="recx" style={{ gridTemplateColumns: `${prefs.l ? '272px' : '40px'} minmax(0,1fr) ${prefs.r ? '280px' : '40px'}` }}>
      <aside className={'ubar hard ubar-l' + (prefs.l ? '' : ' shut')} aria-label="Details bar">
        <button className="ucol" type="button" aria-label={prefs.l ? 'Hide details bar' : 'Show details bar'} aria-expanded={prefs.l} onClick={() => setPrefs((p) => ({ ...p, l: !p.l }))}><Arrow left={prefs.l} /></button>
        <button className="ustrip" type="button" onClick={() => setPrefs((p) => ({ ...p, l: true }))} aria-label="Show details"><span>Details</span></button>
        <div className="ubody">
          <details className="usec" {...sec('details')}>
            <summary><Chevron /><span className="label">Details</span></summary>
            <dl className="kv">
              <div><dt>Mobile</dt><dd><Editable className="num" kind="tel" label="Mobile" value={contact.data?.mobile ?? null} onSave={(v) => patchContact({ mobile: v })} /></dd></div>
              <div><dt>Email</dt><dd><Editable kind="email" label="Email" value={contact.data?.email ?? null} onSave={(v) => patchContact({ email: v })} /></dd></div>
              <div><dt>Received</dt><dd className="num">{day(r.received_on)} · {r.days}d ago</dd></div>
              <div><dt>Source</dt><dd><Editable label="Source" value={r.source} onSave={(v) => patchRec({ source: v }, { source: v || null })} /></dd></div>
              <div><dt>Credit Analyst</dt><dd><Editable label="Credit Analyst" value={r.credit_analyst} placeholder="Not assigned" onSave={(v) => patchRec({ creditAnalyst: v }, { credit_analyst: v || null })} /></dd></div>
              <div><dt>Loan Processor</dt><dd><Editable label="Loan Processor" value={r.loan_processor} placeholder="Not assigned" onSave={(v) => patchRec({ loanProcessor: v }, { loan_processor: v || null })} /></dd></div>
              <div><dt>Lender</dt><dd><Editable label="Lender" value={r.lender} placeholder="Not chosen" onSave={(v) => patchRec({ lender: v }, { lender: v || null })} /></dd></div>
              {(r.lodged_on || LODGED_ON.includes(r.grp)) && <div><dt>Lodged</dt><dd><Editable className="num" kind="date" label="Lodgement date" placeholder="Add date" value={r.lodged_on} display={dayYear} onSave={(v) => patchRec({ lodgedOn: v || null }, { lodged_on: v || null })} /></dd></div>}
              {(r.settled_on || SETTLED_ON.includes(r.grp)) && <div><dt>Settled</dt><dd><Editable className="num" kind="date" label="Settlement date" placeholder="Add date" value={r.settled_on} display={dayYear} onSave={(v) => patchRec({ settledOn: v || null }, { settled_on: v || null })} /></dd></div>}
              {r.loan_id && <div><dt>Loan ID</dt><dd><Editable className="num" label="Loan ID" value={r.loan_id} onSave={(v) => patchRec({ loanId: v }, { loan_id: v || null })} /></dd></div>}
              <div><dt>Referral fee</dt><dd className="num">{feeText}</dd></div>
              <div><dt>In EFFI</dt><dd>
                <button type="button" className="toggle" role="switch" aria-checked={r.in_effi} aria-label="In EFFI" onClick={() => patchRec({ inEffi: !r.in_effi }, { in_effi: !r.in_effi })}><i /></button>
                <span className="toggle-text">{r.in_effi ? 'Yes' : 'Not yet'}</span></dd></div>
            </dl>
          </details>
        </div>
      </aside>

      <main className="rmid">
        <div className="rhead">
          <button className="back" type="button" onClick={() => go('pipeline')} aria-label="Back to Pipeline">←</button>
          <h1>{r.name}</h1>
          <span className="spacer" />
          <span className={'saved ' + save.state} role="status" aria-live="polite">
            {save.state !== 'idle' && <><i />{save.state === 'saving' ? 'Saving…' : save.state === 'error' ? 'Not saved' : `Saved ${save.at!.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }).replace(' ', '').toLowerCase()}`}</>}
          </span>
          <button className="btn sm" type="button" onClick={() => go('call/' + id)}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M6 3h9l4 4v14H6z" /><path d="M9 12h7M9 16h7M9 8h3" /></svg>
            Initial Call{r.has_call_notes && <i className="hasdot" title="Notes saved" />}
          </button>
          <button className="btn sm" type="button" onClick={() => go('workshop/' + id)}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="8" height="7" rx="1.5" /><rect x="13" y="4" width="8" height="11" rx="1.5" /><rect x="3" y="13" width="8" height="7" rx="1.5" /></svg>
            Workshop
          </button>
          <button className="btn sm" type="button" onClick={logCall}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2Z" /></svg>
            Log call attempt
          </button>
        </div>
        <section className="panel">
          <div className="panel-h"><span className="label">Activity</span></div>
          <form className="composer" onSubmit={(e) => { e.preventDefault(); void addNote(); }}>
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note" aria-label="Add a note" maxLength={4000} />
            <button className="btn primary sm" type="submit" disabled={!note.trim()}>Add</button>
          </form>
          <ul className="timeline">
            {activity.data?.map((a) => a.kind === 'note' ? (
              <li key={'n' + a.id}><div className="ti"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M5 4h10l4 4v12H5z" /><path d="M9 12h6M9 16h4" /></svg></div>
                <div><div className="h"><b>Note</b><time>{when(a.at)}</time></div><p>{a.body}</p></div></li>
            ) : (
              <li key={'s' + a.id}><div className="ti"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 8h13l-3-3M20 16H7l3 3" /></svg></div>
                <div><div className="h"><b>{a.from_status ? `Moved to ${a.to_grp !== a.from_grp ? (groups.data?.find((g) => g.key === a.to_grp)?.label ?? a.to_grp) + ' · ' : ''}${a.to_status}` : `Added as ${a.to_status}`}</b><time>{when(a.at)}</time></div>
                  {a.from_status && <p className="muted">from {a.from_status}</p>}</div></li>
            ))}
            {activity.data?.length === 0 && <li className="none">No activity yet.</li>}
          </ul>
        </section>
      </main>

      <aside className={'ubar hard ubar-r' + (prefs.r ? '' : ' shut')} aria-label="Status and relationships bar">
        <button className="ucol" type="button" aria-label={prefs.r ? 'Hide side bar' : 'Show side bar'} aria-expanded={prefs.r} onClick={() => setPrefs((p) => ({ ...p, r: !p.r }))}><Arrow left={!prefs.r} /></button>
        <button className="ustrip" type="button" onClick={() => setPrefs((p) => ({ ...p, r: true }))} aria-label="Show status, next step, relationships and priority"><span>Status · Next step · Relationships · Priority</span></button>
        <div className="ubody">
          <section className="usum">
            <StatusPill full grp={r.grp} status={r.status} attempts={r.call_attempts} groups={groups.data} onChange={changeStatus} />
            <div className="usum-row">
              <EditableSelect label="Bucket" value={r.bucket} options={BUCKETS} placeholder="Bucket" onSave={(v) => patchRec({ bucket: v }, { bucket: v })} />
              <Editable className="num pillish" kind="money" label="Deal value" placeholder="Value" value={r.value == null ? null : String(Math.round(Number(r.value)))} display={money}
                onSave={(v) => patchRec({ value: v === '' ? null : Number(v) }, { value: v === '' ? null : v })} />
              <Editable className="pillish" label="Purpose" placeholder="Purpose" value={r.purpose} onSave={(v) => patchRec({ purpose: v }, { purpose: v || null })} />
            </div>
          </section>
          <details className="usec" {...sec('next')}>
            <summary><Chevron /><span className="label">Next step</span></summary>
            <div className="usec-b"><Editable label="Next step" placeholder="Add the next step" value={r.next_step} onSave={(v) => patchRec({ nextStep: v }, { next_step: v || null })} /></div>
          </details>
          <details className="usec" {...sec('rel')}>
            <summary><Chevron /><span className="label">Relationships</span><span className="count num">{out.length || ''}</span></summary>
            <ul className="assoc">
              {out.map((x) => (
                <li key={x.id}><button type="button" className="asbtn" {...opens('contact/' + x.contact_id, () => openContact(x.contact_id))}><div className="avatar"><span className="ink">{initials(x.name)}</span></div><span className="who">{x.name}</span><span className="l">{x.label}</span></button></li>
              ))}
              {rels.isSuccess && out.length === 0 && <li className="none">No links yet.</li>}
            </ul>
          </details>
          <details className="usec prio" {...sec('prio')}>
            <summary><Chevron /><span className="label">Priority</span><b className="num">{r.score.total}</b></summary>
            <div className="prio-b">
              <span>Days since received</span><span className="num">+{r.score.age}</span>
              <span>Deal value</span><span className="num">+{r.score.value}</span>
              <span>Bucket</span><span className="num">+{r.score.bucket}</span>
              <span>Docs speed</span><span className="num">+{r.score.docs}</span>
              <span>Call attempts</span><span className="num">{r.score.attempts}</span>
            </div>
          </details>
        </div>
      </aside>
    </div>
  );
}
