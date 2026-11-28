import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import { api, type Group, type Rec } from '../api';
import { StatusPill } from '../components/StatusPill';
import { toast } from '../toast';
import { go, opens } from '../router';
import type { Sel } from '../wheel';

const money = (v: string | null) => (v == null ? '' : '$' + Number(v).toLocaleString('en-AU', { maximumFractionDigits: 0 }));
const day = (d: string) => new Date(d).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });

// Where you were, so coming back to Pipeline from another module lands you in
// the same place: the stage and status, and how far each side was scrolled.
// Kept for this browser tab (sessionStorage).
// grp: the stage being shown (null = All Stages). sg: on All Stages, the stage of the chosen status
// (status names repeat across stages, e.g. On Hold).
type View = { grp: string | null; status: string | null; sg?: string | null };
type Place = View & { list: number; table: number };
const PLACE = 's1.pipe.place';
const readPlace = (): Place | null => { try { return JSON.parse(sessionStorage.getItem(PLACE) ?? 'null'); } catch { return null; } };
const savePlace = (p: Place) => { try { sessionStorage.setItem(PLACE, JSON.stringify(p)); } catch { /* fine */ } };

// `group` opens the list on that stage (used after an import: #/pipeline/Lead).
export function Pipeline({ group }: { group?: string }) {
  const [start] = useState(() => (group ? null : readPlace()));
  const [sel, setSelRaw] = useState<View>(() => (start ? { grp: start.grp, status: start.status, sg: start.sg ?? null } : { grp: group || 'Deal', status: null }));
  const listRef = useRef<HTMLElement>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  const pending = useRef(start ? { list: start.list, table: start.table } : null);   // scroll to put back once the rows are in
  // Choosing another stage or status starts both sides at the top.
  const setSel = (next: View) => { setSelRaw(next); if (tableRef.current) tableRef.current.scrollTop = 0; };
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api<Group[]>('/api/pipeline/groups') });
  const qs = new URLSearchParams();
  if (sel.grp ?? sel.sg) qs.set('grp', (sel.grp ?? sel.sg)!);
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

  // On All, each stage can be folded away. Remembered on this device.
  const [shut, setShut] = useState<Set<string>>(() => { try { return new Set(JSON.parse(localStorage.getItem('s1.pipe.shut') ?? '[]')); } catch { return new Set(); } });
  const fold = (k: string) => setShut((old) => { const n = new Set(old); if (n.has(k)) n.delete(k); else n.add(k); try { localStorage.setItem('s1.pipe.shut', JSON.stringify([...n])); } catch { /* fine */ } return n; });
  // Remember the place on every change and on leaving.
  // (Scroll is read as it happens: on leaving, the elements are already gone.)
  const scroll = useRef({ list: start?.list ?? 0, table: start?.table ?? 0 });
  const remember = () => {
    if (!pending.current) scroll.current = { list: listRef.current?.scrollTop ?? scroll.current.list, table: tableRef.current?.scrollTop ?? scroll.current.table };
    savePlace({ ...sel, ...scroll.current });
  };
  useEffect(() => { remember(); }, [sel.grp, sel.status, sel.sg]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!pending.current || !rows.data || !groups.data) return;
    const p = pending.current; pending.current = null;
    requestAnimationFrame(() => { if (listRef.current) listRef.current.scrollTop = p.list; if (tableRef.current) tableRef.current.scrollTop = p.table; });
  }, [rows.data, groups.data]);

  const label = all ? 'All Stages' : groups.data?.find((g) => g.key === sel.grp)?.label ?? '';
  const current = groups.data?.find((g) => g.key === sel.grp);
  const groupN = (g: Group) => g.statuses.reduce((a, s) => a + s.n, 0);
  const shown = rows.data?.length ?? 0;
  const noun = all ? 'records' : label.toLowerCase();

  return (
    <div className="pcard">
      <header className="pcard-h">
        <GroupMenu label={label} groups={groups.data ?? []} total={total} current={sel.grp} onPick={(grp) => setSel({ grp, status: null })} />
      </header>
      <div className={'pipe' + (all ? ' allv' : '')}>
        {/* The statuses of the chosen group, in their own card. On "All", the groups themselves. */}
        <nav ref={listRef} onScroll={remember} className="stcard" aria-label={all ? 'Groups' : `${label} statuses`}>
          {all ? (
            <>
              <button className="all" aria-current={!sel.status} onClick={() => setSel({ grp: null, status: null })}>All records<span className="n num">{total}</span></button>
              {groups.data?.map((g) => (
                <div key={g.key} className="stgroup">
                  {/* The heading only opens and closes its statuses. To show one stage on its own, use the title's dropdown. */}
                  <button className="grp" aria-expanded={!shut.has(g.key)} onClick={() => fold(g.key)}>
                    <svg className="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                    {g.label}<span className="n num">{groupN(g) || ''}</span>
                  </button>
                  {!shut.has(g.key) && <ul>{g.statuses.map((st) => (
                    <li key={st.name}>
                      <button className={st.n ? '' : 'zero'} aria-current={sel.sg === g.key && sel.status === st.name} onClick={() => setSel({ grp: null, status: st.name, sg: g.key })}>
                        <i className="dot" style={{ background: st.colour }} />{st.name}<span className="n num">{st.n || ''}</span>
                      </button>
                    </li>))}
                  </ul>}
                </div>
              ))}
            </>
          ) : (
            <>
              <button className="all" aria-current={!sel.status} onClick={() => setSel({ grp: sel.grp, status: null })}>All {noun}<span className="n num">{current ? groupN(current) : ''}</span></button>
              <ul>{current?.statuses.map((s) => (
                <li key={s.name}>
                  <button className={s.n ? '' : 'zero'} aria-current={sel.status === s.name} onClick={() => setSel({ grp: sel.grp, status: s.name })}>
                    <i className="dot" style={{ background: s.colour }} />{s.name}<span className="n num">{s.n || ''}</span>
                  </button>
                </li>))}
              </ul>
            </>
          )}
        </nav>
        <div ref={tableRef} onScroll={remember} className="tablewrap">
          <table>
            <thead><tr><th>Received</th><th>Client</th><th>Status</th><th>Bucket</th><th className="r">Value</th><th>Referrer</th><th>Next step</th></tr></thead>
            <tbody>
              {rows.data?.length ? rows.data.map((r) => (
                <tr key={r.id} className="rowlink" tabIndex={0} {...opens('record/' + r.id, () => go('record/' + r.id))} onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) go('record/' + r.id); }}>
                  <td className="num">{day(r.received_on)}</td>
                  <td className="name">{r.name}</td>
                  <td><StatusPill full={all} grp={r.grp} status={r.status} attempts={r.call_attempts} groups={groups.data} onChange={(to, from) => void changeStatus(r, to, from)} /></td>
                  <td>{r.bucket && <span className={'chip ' + (r.bucket === 'Fast-Track' ? 'ft' : 'ghost')}>{r.bucket}</span>}</td>
                  <td className="r num">{money(r.value)}</td>
                  <td>{r.referrer ?? <span className="muted">None</span>}</td>
                  <td className="wrap">{r.next_step}</td>
                </tr>
              )) : <tr><td colSpan={7} className="empty">{rows.isLoading ? 'Loading…' : 'Nobody here yet.'}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <footer className="pcard-f"><span className="chip num">{shown}{shown === 500 ? '+' : ''} {shown === 1 ? noun.replace(/s$/, '') : noun}</span></footer>
    </div>
  );
}

// The page title, which is also the switch between groups. No search: there are only seven.
function GroupMenu({ label, groups, total, current, onPick }: { label: string; groups: Group[]; total: number; current: string | null; onPick: (grp: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setOpen(false); box.current?.querySelector<HTMLElement>('button')?.focus(); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const items = [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])];
        e.preventDefault();
        const at = items.indexOf(document.activeElement as HTMLElement);
        items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
      }
    };
    addEventListener('mousedown', away); addEventListener('keydown', key);
    return () => { removeEventListener('mousedown', away); removeEventListener('keydown', key); };
  }, [open]);
  const pick = (grp: string | null) => { setOpen(false); onPick(grp); };
  const items: [string | null, string, number][] = [[null, 'All Stages', total], ...groups.map((g): [string, string, number] => [g.key, g.label, g.statuses.reduce((a, s) => a + s.n, 0)])];
  return (
    <div className="gmenu" ref={box}>
      <button type="button" className="gmenu-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <h1>{label}</h1>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {open && (
        <div className="menu left" role="menu" aria-label="Show">
          {items.map(([k, l, n]) => (
            <button key={k ?? 'all'} type="button" role="menuitemradio" aria-checked={current === k} autoFocus={current === k} onClick={() => pick(k)}>
              <b>{l}</b><span className="num">{n || ''}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
