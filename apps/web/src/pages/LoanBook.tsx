import { Fragment, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type Group } from '../api';
import { usePlace } from '../place';
import { goUnfolded, opens } from '../router';

// The Loan Book (CRM/LOAN-BOOK-PLAN.md, step 4): every milestone as a running tally that never loses a row.
// Three tabs, each a sheet for the chosen financial year (July to June) and month, with its count and $ total;
// a row opens its opportunity.
type Qualified = { id: string; name: string; date: string; value: number | null; grp: string; status: string | null };
type Split = { id: string; name: string | null; purpose: string | null; borrowers: string[]; approved: number | null; settled: number | null; settledOn: string | null };
type Lodgement = { id: string; recordId: string; seq: number; name: string; lender: string | null; status: string; lodgedFor: number | null; approved: number | null; date: string | null; settledOn: string | null; splits: Split[] };
type Settlement = { id: string; recordId: string; name: string; lender: string | null; split: string | null; borrowers: string[]; amount: number | null; approved: number | null; date: string };
type Book = { qualified: Qualified[]; lodgements: Lodgement[]; settlements: Settlement[] };
type Tab = 'qualified' | 'lodgements' | 'settlements';

const TABS: [Tab, string][] = [['qualified', 'Qualified Leads'], ['lodgements', 'Lodgements'], ['settlements', 'Settlements']];
const MONTHS = ['July', 'August', 'September', 'October', 'November', 'December', 'January', 'February', 'March', 'April', 'May', 'June'];
const fyOf = (d: string) => { const [y, m] = d.split('-').map(Number); return m >= 7 ? y : y - 1; };
const monthOf = (d: string) => (Number(d.slice(5, 7)) + 5) % 12;   // 0 = July … 11 = June
const today = () => new Date().toLocaleDateString('en-CA');
const day = (d: string | null) => (d ? new Date(d + 'T00:00').toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '–');
const dollars = (v: number | null) => (v == null ? '–' : '$' + Math.round(v).toLocaleString('en-AU'));
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

export function LoanBook() {
  const q = useQuery({ queryKey: ['loanbook'], queryFn: () => api<Book>('/api/loanbook') });
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api<Group[]>('/api/pipeline/groups') });
  const [tab, setTab] = usePlace<Tab>('s1.loanbook.tab', 'qualified');
  const [fy, setFy] = usePlace<number | 'all'>('s1.loanbook.fy', fyOf(today()));
  const [month, setMonth] = usePlace<number | 'all'>('s1.loanbook.month', 'all');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const b = q.data;
  if (!b) return q.isError ? <p className="empty">Couldn’t load the Loan Book. Refresh to try again.</p> : null;

  // Financial years with anything in them, and this one.
  const dates = [...b.qualified.map((x) => x.date), ...b.lodgements.flatMap((x) => (x.date ? [x.date] : [])), ...b.settlements.map((x) => x.date)];
  const years = [...new Set([fyOf(today()), ...dates.map(fyOf)])].sort((x, y) => y - x);
  const inPeriod = (d: string | null) => fy === 'all' || (!!d && fyOf(d) === fy && (month === 'all' || monthOf(d) === month));
  const qualified = b.qualified.filter((x) => inPeriod(x.date));
  const lodgements = b.lodgements.filter((x) => inPeriod(x.date));
  const settlements = b.settlements.filter((x) => inPeriod(x.date));
  const count: Record<Tab, number> = { qualified: qualified.length, lodgements: lodgements.length, settlements: settlements.length };
  const sum = (xs: (number | null)[]) => xs.reduce<number>((a, v) => a + (v ?? 0), 0);

  const label = (g: string) => groups.data?.find((x) => x.key === g)?.label ?? g;
  const colour = (s: string, g?: string) => (g ? groups.data?.find((x) => x.key === g) : null)?.statuses.find((y) => y.name === s)?.colour
    ?? groups.data?.flatMap((x) => x.statuses).find((y) => y.name === s)?.colour ?? '#999';
  const chip = (text: string, c: string) => <span className="chip"><i className="dot" style={{ background: c }} />{text}</span>;
  const row = (recordId: string) => ({ className: 'rowlink', tabIndex: 0, ...opens('record/' + recordId, () => goUnfolded(recordId)), onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter') goUnfolded(recordId); } });
  const toggle = (id: string) => setOpen((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const period = fy === 'all' ? 'all years' : month === 'all' ? `FY ${fy}–${String(fy + 1).slice(2)}` : `${MONTHS[month]} ${month < 6 ? fy : fy + 1}`;
  const noSettled = settlements.filter((x) => x.amount == null && x.approved != null).length;

  return (
    <div className="loanbook">
      <div className="rpt-head lb-head">
        <h1>Loan Book</h1>
        <span className="spacer" />
        <select className="edit-select tall" aria-label="Financial year" value={String(fy)} onChange={(e) => { setFy(e.target.value === 'all' ? 'all' : Number(e.target.value)); if (e.target.value === 'all') setMonth('all'); }}>
          {years.map((y) => <option key={y} value={y}>FY {y}–{String(y + 1).slice(2)}</option>)}
          <option value="all">All years</option>
        </select>
        {fy !== 'all' && (
          <select className="edit-select tall" aria-label="Month" value={String(month)} onChange={(e) => setMonth(e.target.value === 'all' ? 'all' : Number(e.target.value))}>
            <option value="all">All months</option>
            {(fy === fyOf(today()) ? MONTHS.map((m, i) => ({ m, i })).slice(0, monthOf(today()) + 1).reverse() : MONTHS.map((m, i) => ({ m, i }))).map(({ m, i }) => <option key={m} value={i}>{m}</option>)}   {/* this year: this month back to July; past years in order, July to June (Sam, 18 Dec) */}
          </select>
        )}
      </div>

      <div className="pf-card lb-card">
        <div className="pf-tabs" role="tablist" aria-label="Loan Book">
          {TABS.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l.replace(' Leads', '')}{l.includes(' Leads') && <span className="lb-long">&nbsp;Leads</span>}<span className="num">{count[k]}</span></button>)}
        </div>
        <p className="lb-sum num">
          {tab === 'qualified' && <><span>{plural(qualified.length, 'qualified lead')}</span><i className="lb-dot"> · </i><span><b>{dollars(sum(qualified.map((x) => x.value)))}</b> in value</span><i className="lb-dot"> · </i><span>{period}</span></>}
          {tab === 'lodgements' && <><span>{plural(lodgements.length, 'lodgement')}</span><i className="lb-dot"> · </i><span><b>{dollars(sum(lodgements.map((x) => x.lodgedFor)))}</b> lodged for</span><i className="lb-dot"> · </i><span>{period}</span></>}
          {tab === 'settlements' && <><span>{plural(settlements.length, 'settled split')}</span><i className="lb-dot"> · </i><span><b>{dollars(sum(settlements.map((x) => x.amount ?? x.approved)))}</b> settled</span><i className="lb-dot"> · </i><span>{period}</span></>}
        </p>
      </div>

      <div className="tablewrap lb-wrap">
        {tab === 'qualified' && (
          <table className="lb">
            <thead><tr><th>Qualified</th><th>Client</th><th>Value</th><th>Now At</th></tr></thead>
            <tbody>
              {qualified.map((x) => (
                <tr key={x.id} {...row(x.id)}>
                  <td className="num">{day(x.date)}</td><td className="name">{x.name}</td><td className="r num">{dollars(x.value)}</td>
                  <td>{chip(`${label(x.grp)}${x.status ? ' · ' + x.status : ''}`, x.status ? colour(x.status, x.grp) : '#999')}</td>
                </tr>
              ))}
              {!qualified.length && <tr><td colSpan={4} className="empty">No qualified leads in {period}.</td></tr>}
            </tbody>
            {qualified.length > 0 && <tfoot><tr><td>Total</td><td className="num">{qualified.length}</td><td className="r num">{dollars(sum(qualified.map((x) => x.value)))}</td><td /></tr></tfoot>}
          </table>
        )}
        {tab === 'lodgements' && (
          <table className="lb">
            <thead><tr><th>Lodged</th><th>Client</th><th>Lender</th><th>Status</th><th>Lodged For</th><th>Approved</th><th>Settled</th></tr></thead>
            <tbody>
              {lodgements.map((x) => {
                const many = x.splits.length > 1, shown = many && open.has(x.id);
                return (
                  <Fragment key={x.id}>
                    <tr {...row(x.recordId)}>
                      <td className="num">{day(x.date)}</td>
                      <td className="name">
                        {many && <button type="button" className={'lb-fold' + (shown ? ' open' : '')} aria-expanded={shown} aria-label={`${shown ? 'Hide' : 'Show'} ${x.splits.length} splits`} onClick={(e) => { e.stopPropagation(); toggle(x.id); }} onKeyDown={(e) => e.stopPropagation()}>
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
                        </button>}
                        {x.name}{x.seq > 1 && <span className="lb-seq"> · Lodgement {x.seq}</span>}
                      </td>
                      <td>{x.lender ?? '–'}</td>
                      <td>{chip(x.status, colour(x.status, 'Lodged'))}</td>
                      <td className="r num">{dollars(x.lodgedFor)}</td>
                      <td className="r num">{dollars(x.approved)}</td>
                      <td className="num">{day(x.settledOn)}</td>
                    </tr>
                    {shown && x.splits.map((s, i) => (
                      <tr key={s.id} className="lb-split rowlink" {...opens('record/' + x.recordId, () => goUnfolded(x.recordId))}>
                        <td />
                        <td className="lb-splitname">{s.name || `Split ${i + 1}`}{s.borrowers.length > 0 && <span className="lb-who"> · {s.borrowers.join(' & ')}</span>}</td>
                        <td>{s.purpose ?? ''}</td>
                        <td />
                        <td />
                        <td className="r num">{dollars(s.approved)}</td>
                        <td className="num">{day(s.settledOn)}</td>
                      </tr>
                    ))}
                  </Fragment>
                );
              })}
              {!lodgements.length && <tr><td colSpan={7} className="empty">No lodgements in {period}.</td></tr>}
            </tbody>
            {lodgements.length > 0 && <tfoot><tr><td>Total</td><td className="num">{lodgements.length}</td><td /><td /><td className="r num">{dollars(sum(lodgements.map((x) => x.lodgedFor)))}</td><td className="r num">{dollars(sum(lodgements.map((x) => x.approved)))}</td><td /></tr></tfoot>}
          </table>
        )}
        {tab === 'settlements' && (
          <table className="lb">
            <thead><tr><th>Settled</th><th>Client</th><th>Lender</th><th>Split</th><th>Borrowers</th><th>Settled Amount</th></tr></thead>
            <tbody>
              {settlements.map((x) => (
                <tr key={x.id} {...row(x.recordId)}>
                  <td className="num">{day(x.date)}</td><td className="name">{x.name}</td><td>{x.lender ?? '–'}</td><td>{x.split ?? '–'}</td><td>{x.borrowers.join(' & ') || '–'}</td>
                  <td className="r num">{x.amount != null ? dollars(x.amount) : x.approved != null ? <span className="lb-est" title="No settled amount yet: the approved amount is shown">{dollars(x.approved)}*</span> : '–'}</td>
                </tr>
              ))}
              {!settlements.length && <tr><td colSpan={6} className="empty">No settlements in {period}.</td></tr>}
            </tbody>
            {settlements.length > 0 && <tfoot><tr><td>Total</td><td className="num">{settlements.length}</td><td /><td /><td /><td className="r num">{dollars(sum(settlements.map((x) => x.amount ?? x.approved)))}</td></tr></tfoot>}
          </table>
        )}
      </div>
      {tab === 'settlements' && noSettled > 0 && <p className="lb-note">* No settled amount typed in yet on {plural(noSettled, 'split')}: the approved amount is used.</p>}
    </div>
  );
}
