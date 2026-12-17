import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type Group } from '../api';
import { openContact } from '../sheet';
import { usePlace } from '../place';
import { go, opens } from '../router';

// Reports: the month-by-month sheet. Financial year July to June; each
// quarter folds away to its subtotal; click any count to see the loans behind it.
type Report = {
  fy: number; label: string; months: string[]; thisMonth: string; years: number[];
  rows: { leads: number[]; deals: number[]; lodgements: number[]; lodgedVolume: number[]; settlements: number[]; settledVolume: number[] };
  fees: { owedCount: number; owed: number; paidCount: number; paid: number };
  referrers: { id: string; name: string; leads: number; settled: number; volume: number }[];
};
type Metric = 'leads' | 'deals' | 'lodgements' | 'settlements';
type Drill = { title: string; metric: Metric; from: string; to: string };
type Row = { id: string; name: string; grp: string; status: string; value: string | null; date: string };

const MONTH = ['JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC', 'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN'];
const LONG = ['July', 'August', 'September', 'October', 'November', 'December', 'January', 'February', 'March', 'April', 'May', 'June'];
// $1,060,000 is written $1.06M; $850,000 is $850k.
const big = (v: number) => (!v ? '–' : v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : v >= 1000 ? `$${Math.round(v / 1000)}k` : `$${Math.round(v)}`);
const dollars = (v: number) => '$' + Math.round(v).toLocaleString('en-AU');
const sum = (a: number[], from = 0, to = a.length) => a.slice(from, to).reduce((x, y) => x + y, 0);
const day = (d: string) => new Date(d).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
const nextMonth = (m: string) => { const [y, mo] = m.split('-').map(Number); return mo === 12 ? `${y + 1}-01-01` : `${y}-${String(mo + 1).padStart(2, '0')}-01`; };

const ROWS: { label: string; sec: 'pipe' | 'lodge' | 'settle'; first?: boolean; metric?: Metric; get: (r: Report['rows'], a: number, b: number) => number; money?: boolean }[] = [
  { label: 'Leads', sec: 'pipe', metric: 'leads', get: (r, a, b) => sum(r.leads, a, b) },
  { label: 'Deals', sec: 'pipe', metric: 'deals', get: (r, a, b) => sum(r.deals, a, b) },
  { label: 'Lodgements', sec: 'lodge', first: true, metric: 'lodgements', get: (r, a, b) => sum(r.lodgements, a, b) },
  { label: '(L) Volume', sec: 'lodge', money: true, get: (r, a, b) => sum(r.lodgedVolume, a, b) },
  { label: '(L) Avg. Loan', sec: 'lodge', money: true, get: (r, a, b) => (sum(r.lodgements, a, b) ? sum(r.lodgedVolume, a, b) / sum(r.lodgements, a, b) : 0) },
  { label: 'Settlements', sec: 'settle', first: true, metric: 'settlements', get: (r, a, b) => sum(r.settlements, a, b) },
  { label: '(S) Volume', sec: 'settle', money: true, get: (r, a, b) => sum(r.settledVolume, a, b) },
  { label: '(S) Avg. Loan', sec: 'settle', money: true, get: (r, a, b) => (sum(r.settlements, a, b) ? sum(r.settledVolume, a, b) / sum(r.settlements, a, b) : 0) },
];

export function Reports() {
  const [fy, setFy] = usePlace<number | null>('s1.reports.fy', null);
  const q = useQuery({ queryKey: ['report', fy], queryFn: () => api<Report>(`/api/pipeline/report${fy ? `?fy=${fy}` : ''}`) });
  const [openList, setOpenList] = usePlace<number[] | null>('s1.reports.quarters', null);   // which quarters show their months
  const open = openList ? new Set(openList) : null;
  const setOpen = (q: Set<number> | null) => setOpenList(q ? [...q] : null);
  const [drill, setDrill] = useState<Drill | null>(null);
  const [month, setMonth] = usePlace<number | 'all'>('s1.reports.month', 'all');   // one month on its own (Sam, 18 Dec)
  const [stats, setStats] = useState(false);   // a phone: the totals hide behind the (i) on the year's line (Sam, 18 Dec)
  const r = q.data;
  if (!r) return q.isError ? <p className="empty">Couldn’t load the report. Refresh to try again.</p> : null;

  const now = r.months.indexOf(r.thisMonth);                    // -1 when this isn't the current year
  const shown = open ?? new Set(now >= 0 ? [Math.floor(now / 3)] : []);
  const toggle = (qi: number) => { const n = new Set(shown); if (n.has(qi)) n.delete(qi); else n.add(qi); setOpen(n); };
  const yearTotal = now >= 0 ? 'YTD' : 'Year';
  const one = month === 'all' ? null : month;                     // the month picked, as 0 (July) to 11 (June)
  const total = one === null ? yearTotal : LONG[one];
  const [a0, b0] = one === null ? [0, 12] : [one, one + 1];
  const cell = (row: (typeof ROWS)[number], a: number, b: number, title: string, cls: string) => {
    const future = now >= 0 && a > now;
    const v = row.get(r.rows, a, b);
    const text = future ? '' : row.money ? big(v) : v ? String(v) : '–';
    return (
      <td key={title} className={'num ' + cls + (future ? ' future' : '')}>
        {row.metric && v > 0 && !future
          ? <button type="button" className="cellbtn" aria-label={`${row.label}, ${title}: ${v}. Show them`} onClick={() => setDrill({ title: `${row.label} · ${title}`, metric: row.metric!, from: `${r.months[a]}-01`, to: nextMonth(r.months[b - 1]) })}>{text}</button>
          : text}
      </td>
    );
  };
  const settledN = sum(r.rows.settlements, a0, b0), settledV = sum(r.rows.settledVolume, a0, b0), leadsN = sum(r.rows.leads, a0, b0);

  return (
    <div className={'reports' + (stats ? ' stats-on' : '')}>
      <div className="rpt-head">
        <h1>Reports</h1>
        <button type="button" className="rpt-info phone-only" aria-pressed={stats} aria-label={stats ? 'Hide the totals' : 'Show the totals'} onClick={() => setStats(!stats)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v5.5" /><path d="M12 7.6h.01" strokeWidth="2.6" /></svg>
        </button>
        <span className="spacer" />
        <select className="edit-select tall" aria-label="Financial year" value={r.fy} onChange={(e) => { setFy(Number(e.target.value)); setOpen(null); setMonth('all'); }}>
          {[...new Set([r.fy, ...r.years])].sort((a, b) => b - a).map((y) => <option key={y} value={y}>FY {y}–{String(y + 1).slice(2)}</option>)}
        </select>
        <select className="edit-select tall" aria-label="Month" value={String(month)} onChange={(e) => setMonth(e.target.value === 'all' ? 'all' : Number(e.target.value))}>
          <option value="all">All months</option>
          {(now >= 0 ? LONG.map((m, i) => ({ m, i })).slice(0, now + 1).reverse() : LONG.map((m, i) => ({ m, i }))).map(({ m, i }) => <option key={m} value={i}>{m}</option>)}   {/* this year: this month back to July; past years in order, July to June (Sam, 18 Dec) */}
        </select>
      </div>

      <div className="rgrid">
        <div className="stat"><span>Settled volume, {total}</span><b className="num">{big(settledV)}</b><span className="num">{settledN} {settledN === 1 ? 'loan' : 'loans'}{settledN ? ` · avg ${big(settledV / settledN)}` : ''}</span></div>
        <div className="stat"><span>Lead to settlement, {total}</span><b className="num">{leadsN ? Math.round((settledN / leadsN) * 100) + '%' : '–'}</b><span className="num">{leadsN} {leadsN === 1 ? 'lead' : 'leads'}, {settledN} settled</span></div>
        <div className="stat"><span>Referral fees owed</span><b className="num">{r.fees.owed ? dollars(r.fees.owed) : '–'}</b><span className="num">on {r.fees.owedCount} {r.fees.owedCount === 1 ? 'settlement' : 'settlements'} · {dollars(r.fees.paid)} paid</span></div>
      </div>

      <div className="rpt-tools">
        <span className="label">{one === null ? 'Month by month' : `${LONG[one]} only`}</span><span className="spacer" />
        {one === null && <span className="rpt-folds">
          <button type="button" className="btn sm" onClick={() => setOpen(new Set([0, 1, 2, 3]))}>Expand all</button>
          <button type="button" className="btn sm" onClick={() => setOpen(new Set())}>Collapse all</button>
        </span>}
      </div>
      <div className="tablewrap rpt-wrap">
        <table className="rpt">
          <thead><tr>
            <th>Key</th>
            {one !== null ? <th className={'m' + (now === one ? ' now' : '')}>{MONTH[one]}</th> : [0, 1, 2, 3].flatMap((qi) => [
              ...(shown.has(qi) ? [0, 1, 2].map((i) => <th key={`m${qi}${i}`} className={'m' + (now === qi * 3 + i ? ' now' : '')}>{MONTH[qi * 3 + i]}</th>) : []),
              <th key={`q${qi}`} className={'qt' + (shown.has(qi) ? ' open' : '')}>
                <button type="button" className="qbtn" aria-expanded={shown.has(qi)} onClick={() => toggle(qi)}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 6 6 6-6 6" /></svg>Q{qi + 1}
                </button>
              </th>,
            ])}
            {one === null && <th className="ytd">{total}</th>}
          </tr></thead>
          <tbody>
            {ROWS.map((row) => (
              <tr key={row.label} className={`sec-${row.sec}${row.first ? ' grp' : ''}`}>
                <td>{row.label}</td>
                {one !== null ? cell(row, one, one + 1, LONG[one], 'm') : [0, 1, 2, 3].flatMap((qi) => [
                  ...(shown.has(qi) ? [0, 1, 2].map((i) => cell(row, qi * 3 + i, qi * 3 + i + 1, `${LONG[qi * 3 + i]}`, 'm')) : []),
                  cell(row, qi * 3, qi * 3 + 3, `Q${qi + 1}`, 'qt' + (shown.has(qi) ? ' open' : '')),
                ])}
                {one === null && cell(row, 0, 12, `${r.label}`, 'ytd')}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <section className="panel rpt-refs">
        <div className="panel-h"><span className="label">Top referrers, {yearTotal}</span></div>
        <div className="tablewrap" style={{ border: 0 }}>
          <table>
            <thead><tr><th>Referrer</th><th className="r">Leads</th><th className="r">Settled</th><th className="r">Volume</th></tr></thead>
            <tbody>
              {r.referrers.map((x) => (
                <tr key={x.id} className="rowlink" tabIndex={0} {...opens('contact/' + x.id, () => openContact(x.id))} onKeyDown={(e) => { if (e.key === 'Enter') openContact(x.id); }}>
                  <td className="name">{x.name}</td><td className="r num">{x.leads}</td><td className="r num">{x.settled}</td><td className="r num">{big(x.volume)}</td>
                </tr>
              ))}
              {!r.referrers.length && <tr><td colSpan={4} className="empty">No referred leads in this year yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {drill && <Behind drill={drill} onClose={() => setDrill(null)} />}
    </div>
  );
}

// The loans behind one number.
function Behind({ drill, onClose }: { drill: Drill; onClose: () => void }) {
  const rows = useQuery({ queryKey: ['report-records', drill], queryFn: () => api<Row[]>(`/api/pipeline/report/records?metric=${drill.metric}&from=${drill.from}&to=${drill.to}`) });
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api<Group[]>('/api/pipeline/groups') });
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [onClose]);
  const label = (g: string) => groups.data?.find((x) => x.key === g)?.label ?? g;
  const colour = (g: string, s: string) => groups.data?.find((x) => x.key === g)?.statuses.find((y) => y.name === s)?.colour ?? '#999';
  return (
    <div className="sheet-wrap">
      <div className="sheet-scrim" onClick={onClose} />
      <aside className="sheet" role="dialog" aria-modal="true" aria-label={drill.title}>
        <header className="sheet-h"><b>{drill.title}</b><span className="spacer" /><button type="button" className="iconbtn" aria-label="Close" autoFocus onClick={onClose}>×</button></header>
        <div className="sheet-b">
          {rows.data && (
            <ul className="rows">
              {rows.data.map((x) => (
                <li key={x.id}><button type="button" {...opens('record/' + x.id, () => { onClose(); go('record/' + x.id); })}>
                  <b>{x.name}</b>
                  <span className="chip"><i className="dot" style={{ background: colour(x.grp, x.status) }} />{label(x.grp)} · {x.status}</span>
                  <span className="num end">{x.value ? big(Number(x.value)) + ' · ' : ''}{day(x.date)}</span>
                </button></li>
              ))}
            </ul>
          )}
          {rows.isError && <p className="empty">Couldn’t load these. Try again.</p>}
        </div>
      </aside>
    </div>
  );
}
