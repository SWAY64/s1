import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type Group, type Rec } from '../api';

const money = (v: string | null) => (v == null ? '' : '$' + Number(v).toLocaleString('en-AU', { maximumFractionDigits: 0 }));
const day = (d: string) => new Date(d).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });

export function Pipeline() {
  const [sel, setSel] = useState<{ grp: string | null; status: string | null }>({ grp: 'Deal', status: null });
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api<Group[]>('/api/pipeline/groups') });
  const qs = new URLSearchParams();
  if (sel.grp) qs.set('grp', sel.grp);
  if (sel.status) qs.set('status', sel.status);
  const rows = useQuery({ queryKey: ['pipeline', sel], queryFn: () => api<Rec[]>(`/api/pipeline?${qs}`) });
  const colour = (g: string, s: string) => groups.data?.find((x) => x.key === g)?.statuses.find((y) => y.name === s)?.colour ?? '#999';
  const total = groups.data?.reduce((a, g) => a + g.statuses.reduce((b, s) => b + s.n, 0), 0) ?? 0;
  const all = sel.grp === null;

  return (
    <div className="pipe">
      <nav className="stlist" aria-label="Statuses">
        <button className="all" aria-current={all} onClick={() => setSel({ grp: null, status: null })}>All <span className="n num">{total}</span></button>
        {groups.data?.map((g) => {
          const n = g.statuses.reduce((a, s) => a + s.n, 0);
          return (
            <div key={g.key}>
              <button className="grp" aria-current={sel.grp === g.key && !sel.status} onClick={() => setSel({ grp: g.key, status: null })}>
                {g.label}<span className="n num">{n}</span>
              </button>
              {sel.grp === g.key && (
                <ul>{g.statuses.map((s) => (
                  <li key={s.name}>
                    <button className={s.n ? '' : 'zero'} aria-current={sel.status === s.name} onClick={() => setSel({ grp: g.key, status: s.name })}>
                      <i className="dot" style={{ background: s.colour }} />{s.name}<span className="n num">{s.n || ''}</span>
                    </button>
                  </li>))}
                </ul>
              )}
            </div>
          );
        })}
      </nav>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Received</th><th>Client</th>{all && <th>Group</th>}<th>Status</th><th>Bucket</th><th className="r">Value</th><th>Referrer</th><th>Next step</th></tr></thead>
          <tbody>
            {rows.data?.length ? rows.data.map((r) => (
              <tr key={r.id}>
                <td className="num">{day(r.received_on)}</td>
                <td className="name">{r.name}</td>
                {all && <td className="muted">{groups.data?.find((g) => g.key === r.grp)?.label}</td>}
                <td><span className="chip"><i className="dot" style={{ background: colour(r.grp, r.status) }} />{r.status}
                  {r.status === 'Attempting' && <b className="cnt"><span className="ink">{r.call_attempts || 1}</span></b>}</span></td>
                <td>{r.bucket && <span className={'chip ' + (r.bucket === 'Fast-Track' ? 'ft' : 'ghost')}>{r.bucket}</span>}</td>
                <td className="r num">{money(r.value)}</td>
                <td>{r.referrer ?? <span className="muted">None</span>}</td>
                <td>{r.next_step}</td>
              </tr>
            )) : <tr><td colSpan={8} className="empty">{rows.isLoading ? 'Loading…' : 'Nobody here yet.'}</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
