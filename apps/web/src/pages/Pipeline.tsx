import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import { api, type Group, type Rec } from '../api';
import { StatusPill } from '../components/StatusPill';
import { toast } from '../toast';
import { go } from '../router';
import type { Sel } from '../wheel';

const money = (v: string | null) => (v == null ? '' : '$' + Number(v).toLocaleString('en-AU', { maximumFractionDigits: 0 }));
const day = (d: string) => new Date(d).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });

// `group` opens the list on that group (used after an import: #/pipeline/Lead).
export function Pipeline({ group }: { group?: string }) {
  const [sel, setSel] = useState<{ grp: string | null; status: string | null }>({ grp: group || 'Deal', status: null });
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api<Group[]>('/api/pipeline/groups') });
  const qs = new URLSearchParams();
  if (sel.grp) qs.set('grp', sel.grp);
  if (sel.status) qs.set('status', sel.status);
  const rows = useQuery({ queryKey: ['pipeline', sel], queryFn: () => api<Rec[]>(`/api/pipeline?${qs}`) });
  const total = groups.data?.reduce((a, g) => a + g.statuses.reduce((b, s) => b + s.n, 0), 0) ?? 0;
  const all = sel.grp === null;
  const qc = useQueryClient();

  // Status change from the list: saves, refreshes the counts, and offers Undo.
  const changeStatus = async (r: Rec, to: Sel, from: Sel, offerUndo = true) => {
    try {
      await api(`/api/pipeline/${r.id}/status`, { method: 'PATCH', json: to });
    } catch { toast('Couldn’t save that. Check your connection and try again.'); return; }
    finally { qc.invalidateQueries({ queryKey: ['pipeline'] }); qc.invalidateQueries({ queryKey: ['groups'] }); qc.invalidateQueries({ queryKey: ['record', r.id] }); qc.invalidateQueries({ queryKey: ['activity', r.id] }); }
    if (offerUndo) {
      const label = groups.data?.find((g) => g.key === to.grp)?.label ?? to.grp;
      toast(to.grp !== from.grp ? `${r.name} moved to ${label} · ${to.status}` : `${r.name} moved to ${to.status}`, () => void changeStatus(r, from, to, false));
    }
  };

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
              <tr key={r.id} className="rowlink" tabIndex={0} onClick={() => go('record/' + r.id)} onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) go('record/' + r.id); }}>
                <td className="num">{day(r.received_on)}</td>
                <td className="name">{r.name}</td>
                {all && <td className="muted">{groups.data?.find((g) => g.key === r.grp)?.label}</td>}
                <td><StatusPill grp={r.grp} status={r.status} attempts={r.call_attempts} groups={groups.data} onChange={(to, from) => void changeStatus(r, to, from)} /></td>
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
