import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type RecDetail } from '../api';
import { Editable } from './Editable';
import { ConfirmX } from './ConfirmX';
import { toast } from '../toast';
import { remember } from '../undo';

// An opportunity's lodgements and their loan splits (Loan Book step 2, CRM/LOAN-BOOK-PLAN.md).
//  - A date set on the lodgement line fills every split, own dates included (Sam).
//  - A date changed on one split row gives that split its own date ("Own").
//  - Formal Approval is the total of the splits' Approved amounts, never typed twice.
// Everything saves as you go, with Undo.
export type Split = {
  id: string; sort: number; name: string | null; purpose: string | null; loan_id: string | null; borrowers: string[];
  approved_amount: string | null; settled_amount: string | null;
  pre_approved_on: string | null; formal_on: string | null; booked_on: string | null; settled_on: string | null;
};
export type Lodgement = {
  id: string; seq: number; lender: string | null; status: string; lodged_for: string | null; pre_approved_amount: string | null;
  lodged_on: string | null; mir_on: string | null; mir_cleared_on: string | null; pre_approved_on: string | null; formal_on: string | null;
  booked_on: string | null; settled_on: string | null; declined_on: string | null; withdrawn_on: string | null; splits: Split[];
};
const STATUSES = ['Lodged', 'MIR', 'Pre-Approved', 'Formal Approval', 'Settlement Booked', 'Settled', 'Declined', 'Withdrawn'];
const TONE: Record<string, string> = { MIR: 'warn', 'Pre-Approved': 'ok', 'Formal Approval': 'ok', 'Settlement Booked': 'ok', Settled: 'done', Declined: 'bad', Withdrawn: 'off' };
// The dates a split carries too, as the API names them and as rows hold them.
const SPLIT_DATES = [['preApprovedOn', 'pre_approved_on', 'Pre-Approved'], ['formalOn', 'formal_on', 'Formal Approval'], ['bookedOn', 'booked_on', 'Settlement Booked'], ['settledOn', 'settled_on', 'Settled']] as const;
type SplitDate = typeof SPLIT_DATES[number][1];

const money = (v: string | number | null) => (v == null || v === '' ? '' : '$' + Number(v).toLocaleString('en-AU', { maximumFractionDigits: 0 }));
const day = (d: string) => new Date(d + 'T00:00').toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
const dm = (d: string) => new Date(d + 'T00:00').toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
const today = () => new Date().toLocaleDateString('en-CA');
const snake = (k: string) => k.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());
const num = (v: string) => (v === '' ? null : Number(v));
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// Which opportunity to show when the Loans view opens from a card.
export const loansFor: { id: string | null } = { id: null };

export function Loans({ rec }: { rec: string }) {
  const qc = useQueryClient();
  const key = ['lodgements', rec];
  const r = useQuery({ queryKey: ['record', rec], queryFn: () => api<RecDetail>(`/api/pipeline/${rec}`) });
  const q = useQuery({ queryKey: key, queryFn: () => api<Lodgement[]>(`/api/pipeline/${rec}/lodgements`) });
  if (!r.data || !q.data) return <div className="pf-card"><p className="pf-empty">{q.isError || r.isError ? 'Couldn’t load the lodgements.' : 'Loading…'}</p></div>;
  const people = [{ id: r.data.contact_id, name: r.data.name }, ...(r.data.co ?? [])];
  const first = (id: string) => {
    const p = people.find((x) => x.id === id); if (!p) return '—';
    const f = p.name.split(' ')[0];
    return people.filter((x) => x.name.split(' ')[0] === f).length > 1 ? p.name : f;
  };

  // A lodgement can move the opportunity on the board and change the card's Lender, Lodged and Settled (step 3).
  const reload = () => { for (const k of [key, ['loanbook'], ['record', rec], ['pipeline'], ['groups'], ['activity', rec], ['contact'], ['contacts']]) void qc.invalidateQueries({ queryKey: k }); };
  const local = (fn: (ls: Lodgement[]) => Lodgement[]) => qc.setQueryData<Lodgement[]>(key, (old) => (old ? fn(old) : old));
  const send = async (url: string, method: string, json?: unknown) => {
    try { return await api<{ id?: string; seq?: number }>(url, { method, ...(json !== undefined ? { json } : {}) }); }
    catch { toast('Couldn’t save that. Check your connection and try again.'); reload(); return null; }
  };

  // The lodgement line. A split date here goes to every split, so Undo puts each split's own date back too.
  const patchL = async (l: Lodgement, fields: Record<string, unknown>, undoing = false) => {
    if (!undoing) {
      const was: Record<string, unknown> = {};
      for (const k of Object.keys(fields)) was[k] = (l as any)[snake(k)] ?? null;
      const splitsWas = l.splits.map((s) => ({ id: s.id, f: Object.fromEntries(SPLIT_DATES.filter(([k]) => k in fields).map(([k, c]) => [k, s[c]])) }));
      remember(`Lodgement ${l.seq} change`, async () => {
        await patchL(l, was, true);
        for (const s of splitsWas) if (Object.keys(s.f).length) await send(`/api/pipeline/splits/${s.id}`, 'PATCH', s.f);
        reload();
      });
    }
    local((ls) => ls.map((x) => {
      if (x.id !== l.id) return x;
      const y: any = { ...x };
      for (const [k, v] of Object.entries(fields)) y[snake(k)] = v == null ? null : String(v);
      y.splits = x.splits.map((s) => { const t: any = { ...s }; for (const [k, c] of SPLIT_DATES) if (k in fields) t[c] = fields[k]; return t; });
      return y;
    }));
    await send(`/api/pipeline/lodgements/${l.id}`, 'PATCH', fields);
    reload();
  };
  const patchS = async (s: Split, fields: Record<string, unknown>, undoing = false) => {
    if (!undoing) {
      const was: Record<string, unknown> = {};
      for (const k of Object.keys(fields)) was[k] = (s as any)[snake(k)] ?? null;
      remember(`${s.name || 'Split'} change`, () => patchS({ ...s, ...Object.fromEntries(Object.keys(fields).map((k) => [snake(k), fields[k]])) } as Split, was, true));
    }
    local((ls) => ls.map((l) => ({ ...l, splits: l.splits.map((x) => {
      if (x.id !== s.id) return x;
      const y: any = { ...x };
      for (const [k, v] of Object.entries(fields)) y[snake(k)] = k === 'borrowers' || v == null ? v : String(v);
      return y;
    }) })));
    await send(`/api/pipeline/splits/${s.id}`, 'PATCH', fields);
    reload();
  };

  const addLodgement = async () => {
    const v = r.data!.value == null ? null : Number(r.data!.value);
    const out = await send(`/api/pipeline/${rec}/lodgements`, 'POST', { lender: r.data!.lender || null, lodgedFor: v, lodgedOn: today() });
    reload();
    if (out?.id) toast(`Lodgement ${out.seq} added`, async () => { await send(`/api/pipeline/lodgements/${out.id}`, 'DELETE'); reload(); });
  };
  const removeLodgement = async (l: Lodgement) => {
    local((ls) => ls.filter((x) => x.id !== l.id));
    if (await send(`/api/pipeline/lodgements/${l.id}`, 'DELETE')) toast(`Lodgement ${l.seq} removed`, async () => { await send(`/api/pipeline/lodgements/${l.id}/restore`, 'POST'); reload(); });
    reload();
  };
  const addSplit = async (l: Lodgement) => {
    const out = await send(`/api/pipeline/lodgements/${l.id}/splits`, 'POST', {});
    reload();
    if (out?.id) toast('Split added', async () => { await send(`/api/pipeline/splits/${out.id}`, 'DELETE'); reload(); });
  };
  const removeSplit = async (s: Split, l: Lodgement) => {
    local((ls) => ls.map((x) => (x.id === l.id ? { ...x, splits: x.splits.filter((y) => y.id !== s.id) } : x)));
    if (await send(`/api/pipeline/splits/${s.id}`, 'DELETE')) toast(`${s.name || 'Split'} removed`, async () => {
      await send(`/api/pipeline/lodgements/${l.id}/splits`, 'POST', {
        name: s.name, purpose: s.purpose, loanId: s.loan_id, borrowers: s.borrowers.length ? s.borrowers : undefined, sort: s.sort,
        approvedAmount: s.approved_amount == null ? null : Number(s.approved_amount), settledAmount: s.settled_amount == null ? null : Number(s.settled_amount),
        preApprovedOn: s.pre_approved_on, formalOn: s.formal_on, bookedOn: s.booked_on, settledOn: s.settled_on,
      });
      reload();
    });
    reload();
  };
  const setStatus = (l: Lodgement, status: string) => {
    // Declined or withdrawn: dated today unless it already has a date.
    const extra = status === 'Declined' && !l.declined_on ? { declinedOn: today() } : status === 'Withdrawn' && !l.withdrawn_on ? { withdrawnOn: today() } : {};
    void patchL(l, { status, ...extra });
  };

  return (
    <div className="ln-wrap">
      {!q.data.length && <div className="pf-card"><p className="pf-empty">No lodgements yet. Add one when it goes to a lender.</p></div>}
      {q.data.map((l) => <LodgementCard key={l.id} l={l} people={people} first={first} patchL={patchL} patchS={patchS} setStatus={setStatus}
        onRemove={() => void removeLodgement(l)} onAddSplit={() => void addSplit(l)} onRemoveSplit={(s) => void removeSplit(s, l)} />)}
      <div className="ln-add"><button type="button" className="btn sm" onClick={() => void addLodgement()}>+ Lodgement</button>
        {q.data.filter((l) => l.status !== 'Withdrawn').at(-1)?.status === 'Declined' && <span>Declined · re-lodge?</span>}</div>
    </div>
  );
}

type CardProps = {
  l: Lodgement; people: { id: string; name: string }[]; first: (id: string) => string;
  patchL: (l: Lodgement, f: Record<string, unknown>) => Promise<void>; patchS: (s: Split, f: Record<string, unknown>) => Promise<void>;
  setStatus: (l: Lodgement, s: string) => void; onRemove: () => void; onAddSplit: () => void; onRemoveSplit: (s: Split) => void;
};
function LodgementCard({ l, people, first, patchL, patchS, setStatus, onRemove, onAddSplit, onRemoveSplit }: CardProps) {
  const ended = l.status === 'Declined' || l.status === 'Withdrawn';
  const [open, setOpen] = useState(!ended);
  const formal = l.splits.reduce((t, s) => t + (s.approved_amount == null ? 0 : Number(s.approved_amount)), 0);
  const anyApproved = l.splits.some((s) => s.approved_amount != null);
  const date = (k: string, label: string) => (
    <Editable className="num" kind="date" label={`${label} date`} placeholder="Add" value={(l as any)[snake(k)]} display={day} onSave={(v) => void patchL(l, { [k]: v || null })} />
  );
  // Under a split date on the lodgement line: how many splits differ from it.
  const own = (c: SplitDate) => {
    const n = l.splits.filter((s) => s[c] !== l[c]).length;
    if (!n || l.splits.length < 2) return null;
    if (c === 'settled_on') { const done = l.splits.filter((s) => s.settled_on).length; if (done && done < l.splits.length) return `${done} of ${l.splits.length} settled`; }
    return n === 1 ? '1 split has its own date' : `${n} splits have their own dates`;
  };
  const who = [...new Set(l.splits.flatMap((s) => s.borrowers))].map(first).join(', ');
  const ends = l.status === 'Declined' ? ['declinedOn', 'Declined'] : l.status === 'Withdrawn' ? ['withdrawnOn', 'Withdrawn'] : null;

  return (
    <section className={'pf-card ln' + (ended ? ' ended' : '')} aria-label={`Lodgement ${l.seq}`}>
      <header className="ln-h">
        <button type="button" className="ln-tog" aria-expanded={open} aria-label={open ? 'Hide details' : 'Show details'} onClick={() => setOpen(!open)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
        </button>
        <h3>Lodgement {l.seq}</h3>
        <Editable className="ln-lender" label="Lender" placeholder="Lender" value={l.lender} onSave={(v) => void patchL(l, { lender: v || null })} />
        <select className={'ln-st ' + (TONE[l.status] ?? '')} aria-label={`Lodgement ${l.seq} status`} value={l.status} onChange={(e) => setStatus(l, e.target.value)}>
          {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        {!open && <span className="ln-sum">{[l.lodged_on && `Lodged ${dm(l.lodged_on)}`, l.lodged_for && `Lodged For ${money(l.lodged_for)}`, who].filter(Boolean).join(' · ')}</span>}
        <span className="spacer" />
        <ConfirmX label={`Remove Lodgement ${l.seq}`} confirm="Remove lodgement" onConfirm={onRemove} />
      </header>
      {open && <>
        <div className="ln-amts">
          <div><span>Lodged For</span><Editable className="num" kind="money" label="Lodged For" placeholder="Add" value={l.lodged_for == null ? null : String(Math.round(Number(l.lodged_for)))} display={money} onSave={(v) => void patchL(l, { lodgedFor: num(v) })} /></div>
          <div><span>Pre-Approved</span><Editable className="num" kind="money" label="Pre-Approved amount" placeholder="Add" value={l.pre_approved_amount == null ? null : String(Math.round(Number(l.pre_approved_amount)))} display={money} onSave={(v) => void patchL(l, { preApprovedAmount: num(v) })} /></div>
          <div><span>Formal Approval</span><b className="num">{anyApproved ? money(formal) : '—'}</b><small>Total of the splits</small></div>
        </div>
        <div className="ln-dates">
          <div><span>Lodged</span>{date('lodgedOn', 'Lodged')}</div>
          <div><span>MIR</span><span className="ln-mir">{date('mirOn', 'MIR raised')}<i aria-hidden="true">→</i><Editable className="num" kind="date" label="MIR cleared date" placeholder="Cleared" value={l.mir_cleared_on} display={day} onSave={(v) => void patchL(l, { mirClearedOn: v || null })} /></span></div>
          {SPLIT_DATES.map(([k, c, label]) => <div key={k}><span>{label}</span>{date(k, label)}{own(c) && <small>{own(c)}</small>}</div>)}
          {ends && <div><span>{ends[1]}</span>{date(ends[0], ends[1])}</div>}
        </div>
        <div className="ln-scroll">
          <table className="ln-splits">
            <thead><tr><th>Split</th><th>Purpose</th><th>Borrowers</th><th>Loan ID</th>{SPLIT_DATES.map(([, , label]) => <th key={label}>{label === 'Settlement Booked' ? 'Booked' : label === 'Formal Approval' ? 'Formal' : label === 'Pre-Approved' ? 'Pre-App' : label}</th>)}<th className="num">Approved</th><th className="num">Settled Amt</th><th aria-label="Remove" /></tr></thead>
            <tbody>
              {l.splits.map((s) => (
                <tr key={s.id}>
                  <td><Editable className="ln-name" label="Split name" placeholder="Name" value={s.name} onSave={(v) => void patchS(s, { name: v || null })} /></td>
                  <td><Editable label="Purpose" placeholder="Add" value={s.purpose} onSave={(v) => void patchS(s, { purpose: v || null })} /></td>
                  <td><span className="ln-who" role="group" aria-label="Borrowers">
                    {people.map((p) => { const on = s.borrowers.includes(p.id); return (
                      <button key={p.id} type="button" className={'ln-chip' + (on ? ' on' : '')} aria-pressed={on} title={on ? `${p.name} borrows on this split` : `Add ${p.name} to this split`}
                        onClick={() => {
                          if (on && s.borrowers.length === 1) { toast('A split needs at least one borrower'); return; }
                          void patchS(s, { borrowers: on ? s.borrowers.filter((b) => b !== p.id) : people.map((x) => x.id).filter((x) => x === p.id || s.borrowers.includes(x)) });
                        }}>{first(p.id)}</button>); })}
                  </span></td>
                  <td><Editable className="num" label="Loan ID" placeholder="Add" value={s.loan_id} onSave={(v) => void patchS(s, { loanId: v || null })} /></td>
                  {SPLIT_DATES.map(([k, c, label]) => { const mine = s[c] !== l[c]; return (
                    <td key={k} className={mine ? 'own' : 'same'}>
                      <Editable className="num" kind="date" label={`${s.name || 'Split'} ${label} date`} placeholder="—" value={s[c]} display={dm} onSave={(v) => void patchS(s, { [k]: v || null })} />
                      {mine && <i className="ln-own" title="This split has its own date. Changing the lodgement line resets it.">Own</i>}
                    </td>); })}
                  <td className="num"><Editable className="num" kind="money" label="Approved amount" placeholder="Add" value={s.approved_amount == null ? null : String(Math.round(Number(s.approved_amount)))} display={money} onSave={(v) => void patchS(s, { approvedAmount: num(v) })} /></td>
                  <td className="num"><Editable className="num" kind="money" label="Settled amount" placeholder="—" value={s.settled_amount == null ? null : String(Math.round(Number(s.settled_amount)))} display={money} onSave={(v) => void patchS(s, { settledAmount: num(v) })} /></td>
                  <td>{l.splits.length > 1 && <ConfirmX label={`Remove ${s.name || 'this split'}`} confirm="Remove split" onConfirm={() => onRemoveSplit(s)} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <footer className="ln-foot"><button type="button" className="linkbtn dark" onClick={onAddSplit}>+ Split</button>
          <span>{plural(l.splits.length, 'split', 'splits')}{people.length > 1 ? ` · ${who}` : ''}</span></footer>
      </>}
    </section>
  );
}

// On the opportunity card: one line per lodgement, opening the Loans view.
export function LoansLine({ rec, onOpen }: { rec: string; onOpen: () => void }) {
  const q = useQuery({ queryKey: ['lodgements', rec], queryFn: () => api<Lodgement[]>(`/api/pipeline/${rec}/lodgements`) });
  if (!q.data) return <span className="unset">…</span>;
  if (!q.data.length) return <button type="button" className="linkbtn dark" onClick={onOpen}>None yet · Open</button>;
  return (
    <span className="ln-lines">
      {q.data.map((l) => (
        <button key={l.id} type="button" className="linkbtn dark ln-line" onClick={onOpen}>
          <span>Lodgement {l.seq}{l.lender ? ` · ${l.lender}` : ''}</span><span className={'ln-tone ' + (TONE[l.status] ?? '')}>{l.status}</span>
        </button>
      ))}
    </span>
  );
}
