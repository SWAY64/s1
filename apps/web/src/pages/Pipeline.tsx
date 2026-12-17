import { useEffect, useRef, useState } from 'react';
import { usePhone } from '../screen';
import { useQuery } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import { api, type Group, type Rec } from '../api';
import { StatusPill } from '../components/StatusPill';
import { Kanban } from '../components/Kanban';
import { toast } from '../toast';
import { go, opens, useTitle } from '../router';
import { statusText, type Sel } from '../wheel';

const money = (v: string | null) => (v == null ? '' : '$' + Number(v).toLocaleString('en-AU', { maximumFractionDigits: 0 }));
const day = (d: string) => new Date(d).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });

// The list's columns. Their order and widths can be changed (drag a heading to
// move it, drag its right edge to resize) and are saved per stage: change them
// on any Leads view and every Leads view uses it, but Deals keep their own.
// Saved on the server, so the layout follows you to any device. (Reset columns taken off, Sam 18 Dec: back from git if wanted.)
type ColKey = 'received' | 'client' | 'status' | 'bucket' | 'value' | 'referrer' | 'next';
type Layout = { order: ColKey[]; widths: Partial<Record<ColKey, number>> };
const COLS: Record<ColKey, { label: string; w: number }> = {
  received: { label: 'Received', w: 80 }, client: { label: 'Client', w: 160 }, status: { label: 'Status', w: 160 },
  bucket: { label: 'Bucket', w: 100 }, value: { label: 'Value', w: 100 }, referrer: { label: 'Referrer', w: 120 }, next: { label: 'Next Step', w: 130 },
};
const ORDER = Object.keys(COLS) as ColKey[];
const fullOrder = (o?: ColKey[]) => { const k = (o ?? []).filter((c) => c in COLS); return [...k, ...ORDER.filter((c) => !k.includes(c))]; };

// Where you were, so coming back to Pipeline from another module lands you in
// the same place: the stage and status, and how far each side was scrolled.
// Kept in memory only, so a fresh page load always starts on All Stages with every card closed.
// grp: the stage being shown (null = All Stages). sg: on All Stages, the stage of the chosen status
// (status names repeat across stages, e.g. On Hold).
type View = { grp: string | null; status: string | null; sg?: string | null };
type Place = View & { list: number; table: number };
let place: Place | null = null;
const readPlace = () => place;
const savePlace = (p: Place) => { place = p; };
// Stage cards opened on All Stages. Same lifetime as the place: closed again on a fresh load.
let opened = new Set<string>();

// `group` opens the list on that stage (used after an import: #/pipeline/Lead).
export function Pipeline({ group }: { group?: string }) {
  const [start] = useState(() => (group ? null : readPlace()));
  const [sel, setSelRaw] = useState<View>(() => (start ? { grp: start.grp, status: start.status, sg: start.sg ?? null } : { grp: group || null, status: null }));
  const listRef = useRef<HTMLElement>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  const pending = useRef(start ? { list: start.list, table: start.table } : null);   // scroll to put back once the rows are in
  // Choosing another stage or status starts both sides at the top.
  const setSel = (next: View) => { setSelRaw(next); if (tableRef.current) tableRef.current.scrollTop = 0; };
  // List or Kanban. Remembered on this device.
  const [mode, setModeRaw] = useState<'list' | 'kanban'>(() => { try { return localStorage.getItem('s1.pipe.mode') === 'kanban' ? 'kanban' : 'list'; } catch { return 'list'; } });
  const setMode = (m: 'list' | 'kanban') => { setModeRaw(m); try { localStorage.setItem('s1.pipe.mode', m); } catch { /* fine */ } };
  const kanban = mode === 'kanban';
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api<Group[]>('/api/pipeline/groups') });
  const qs = new URLSearchParams();
  if (sel.grp ?? sel.sg) qs.set('grp', (sel.grp ?? sel.sg)!);
  if (sel.status && !kanban) qs.set('status', sel.status);
  const rows = useQuery({ queryKey: ['pipeline', kanban ? { grp: sel.grp, kanban } : sel], queryFn: () => api<Rec[]>(`/api/pipeline?${qs}`) });
  const total = groups.data?.reduce((a, g) => a + g.statuses.reduce((b, s) => b + s.n - (s.copies ?? 0), 0), 0) ?? 0;   // each opportunity once
  const all = sel.grp === null;
  const qc = useQueryClient();
  // A phone keeps its own column layouts ("m-" keys), so sizing columns there leaves the desktop alone (Sam, 18 Dec).
  // Until a phone layout is saved, it starts from the desktop one.
  const phone = usePhone();
  const layoutKey = (phone ? 'm-' : '') + (sel.grp ?? 'all');
  const layouts = useQuery({ queryKey: ['layouts'], queryFn: () => api<Record<string, Layout>>('/api/pipeline/layouts'), staleTime: 60_000 });
  const saved = layouts.data?.[layoutKey] ?? (phone ? layouts.data?.[sel.grp ?? 'all'] : undefined);
  const order = fullOrder(saved?.order);
  const width = (c: ColKey) => saved?.widths[c] ?? (c === 'status' && all ? 200 : COLS[c].w);
  const saveLayout = async (next: Layout | null) => {
    qc.setQueryData<Record<string, Layout>>(['layouts'], (old) => { const n = { ...old }; if (next) n[layoutKey] = next; else delete n[layoutKey]; return n; });
    try { await api(`/api/pipeline/layouts/${layoutKey}`, next ? { method: 'PUT', json: next } : { method: 'DELETE' }); }
    catch { toast('Couldn’t save the column layout. Check your connection.'); qc.invalidateQueries({ queryKey: ['layouts'] }); }
  };
  const cell = (c: ColKey, r: Rec) => {
    switch (c) {
      case 'received': return <td key={c} className="num">{day(r.received_on)}</td>;
      case 'client': return <td key={c} className="name">{r.name}</td>;
      case 'status': return <td key={c}>{r.now ? <NowAt r={r} groups={groups.data} /> : <StatusPill full={all} grp={r.grp} status={r.status} attempts={r.call_attempts} groups={groups.data} onChange={(to, from) => void changeStatus(r, to, from)} />}</td>;
      case 'bucket': return <td key={c}>{r.bucket && <span className={'chip ' + (r.bucket === 'Fast-Track' ? 'ft' : 'ghost')}>{r.bucket}</span>}</td>;
      case 'value': return <td key={c} className="r num">{money(r.value)}</td>;
      case 'referrer': return <td key={c}>{r.referrer ?? <span className="muted">None</span>}</td>;
      case 'next': return <td key={c} className="wrap">{r.next_step}</td>;
    }
  };

  // Status change from the list: saves, refreshes the counts, and offers Undo.
  const changeStatus = async (r: Rec, to: Sel, from: Sel, offerUndo = true) => {
    try {
      await api(`/api/pipeline/${r.id}/status`, { method: 'PATCH', json: to });
    } catch { toast('Couldn’t save that. Check your connection and try again.'); return; }
    finally { qc.invalidateQueries({ queryKey: ['pipeline'] }); qc.invalidateQueries({ queryKey: ['groups'] }); qc.invalidateQueries({ queryKey: ['record', r.id] }); qc.invalidateQueries({ queryKey: ['activity', r.id] }); qc.invalidateQueries({ queryKey: ['lodgements', r.id] }); }
    if (offerUndo) {
      const label = groups.data?.find((g) => g.key === to.grp)?.label ?? to.grp;
      toast(to.grp !== from.grp ? `${r.name} moved to ${label} · ${statusText(to)}` : `${r.name} moved to ${statusText(to)}`, () => void changeStatus(r, from, to, false));
    }
  };

  // On All, each stage card opens to show its statuses. All closed on a fresh load.
  const [open, setOpen] = useState<Set<string>>(() => new Set(opened));
  const fold = (k: string) => setOpen((old) => { const n = new Set(old); if (n.has(k)) n.delete(k); else n.add(k); opened = n; return n; });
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
  useTitle(all ? 'Pipeline' : label);
  const current = groups.data?.find((g) => g.key === sel.grp);
  // Leads count (and list) Active leads only: everything but Disqualified and Qualified, which keep their own counts (Sam).
  const inactive = (grp: string, status: string) => grp === 'Lead' && (status === 'Qualified' || status === 'Disqualified');
  const groupN = (g: Group) => g.statuses.reduce((a, s) => a + (inactive(g.key, s.name) ? 0 : s.n), 0);
  const list = sel.grp === 'Lead' && !sel.status && rows.data ? rows.data.filter((r) => !inactive(r.grp, r.status)) : rows.data;
  const shown = list?.length ?? 0;
  const noun = all ? 'records' : label.toLowerCase();

  return (
    <div className="pcard">
      <header className="pcard-h">
        <GroupMenu label={label} groups={groups.data ?? []} total={total} current={sel.grp} onPick={(grp) => setSel({ grp, status: null })} />
        {/* A phone (Sam, 18 Dec): the stages as one row of pills, swiped sideways, in place of the dropdown and the stage card. */}
        <nav className="stpills" aria-label="Stages">
          {[[null, 'All', total] as const, ...(groups.data ?? []).map((g) => [g.key, g.label, groupN(g)] as const)].map(([k, l, n]) => (
            <button key={k ?? 'all'} type="button" aria-current={sel.grp === k && !sel.status} onClick={(e) => { e.currentTarget.scrollIntoView({ inline: 'nearest', block: 'nearest' }); setSel({ grp: k, status: null }); }}>
              {l}{n ? <span className="n num">{n}</span> : null}
            </button>
          ))}
        </nav>
        <ViewSwitch mode={mode} onChange={setMode} />
      </header>
      {kanban ? (
        <div className="pipe kanv">
          {rows.data && groups.data ? <Kanban rows={rows.data} groups={groups.data} stage={sel.grp} onMove={(r, to, from) => void changeStatus(r, to, from)} /> : <p className="muted">Loading…</p>}
        </div>
      ) : (
      <div className={'pipe' + (all ? ' allv' : '')}>
        {/* The statuses of the chosen group, in their own card. On "All", the groups themselves. */}
        <nav ref={listRef} onScroll={remember} className="stcard" aria-label={all ? 'Groups' : `${label} statuses`}>
          {all ? (
            <>
              <button className="all" aria-current={!sel.status} onClick={() => setSel({ grp: null, status: null })}>All records<span className="n num">{total}</span></button>
              {groups.data?.map((g) => (
                <div key={g.key} className="stgroup">
                  {/* The heading only opens and closes its statuses. To show one stage on its own, use the title's dropdown. */}
                  <button className="grp" aria-expanded={open.has(g.key)} onClick={() => fold(g.key)}>
                    <svg className="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                    {g.label}<span className="n num">{groupN(g) || ''}</span>
                  </button>
                  {open.has(g.key) && <ul>{g.statuses.map((st) => (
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
              <button className="all" aria-current={!sel.status} onClick={() => setSel({ grp: sel.grp, status: null })}>{sel.grp === 'Lead' ? 'Active leads' : `All ${noun}`}<span className="n num">{current ? groupN(current) : ''}</span></button>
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
          <table className="cols" style={{ minWidth: order.reduce((a, c) => a + width(c), 0) }}>
            <colgroup>{order.map((c) => <col key={c} style={{ width: width(c) }} />)}<col /></colgroup>
            <ColumnHeads order={order} width={width} onSave={(o, w) => void saveLayout({ order: o, widths: w })} />
            <tbody>
              {list?.length ? list.map((r) => (
                <tr key={r.id} className="rowlink" tabIndex={0} {...opens('record/' + r.id, () => go('record/' + r.id))} onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) go('record/' + r.id); }}>
                  {order.map((c) => cell(c, r))}<td className="fill" />
                </tr>
              )) : <tr><td colSpan={order.length + 1} className="empty">{rows.isLoading ? 'Loading…' : 'Nobody here yet.'}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      )}
      <footer className="pcard-f">
        <span className="chip num">{shown}{shown === 500 ? '+' : ''} {sel.grp === 'Lead' && !sel.status ? 'active ' : ''}{shown === 1 ? noun.replace(/s$/, '') : noun}</span>
      </footer>
    </div>
  );
}

// On the Leads board, a qualified lead that has moved on: shown as Qualified, with where it is now. Its status is
// changed where it is now (open it), not from here.
export function NowAt({ r, groups }: { r: Rec; groups?: Group[] }) {
  const g = groups?.find((x) => x.key === r.now!.grp);
  const colour = g?.statuses.find((s) => s.name === r.now!.status)?.colour ?? '#999';
  return (
    <span className="nowat" title={`Qualified. Now in ${g?.label ?? r.now!.grp} · ${r.now!.status}`}>
      <span className="chip"><i className="dot" style={{ background: '#2F6E46' }} />Qualified</span>
      <span className="nowat-to"><i className="dot" style={{ background: colour }} />{g?.label ?? r.now!.grp} · {r.now!.status}</span>
    </span>
  );
}

const ICONS = {
  list: <><path d="M8 6h12M8 12h12M8 18h12" /><path d="M4 6h.01M4 12h.01M4 18h.01" /></>,
  kanban: <><rect x="3" y="4" width="5" height="16" rx="1.5" /><rect x="10" y="4" width="5" height="11" rx="1.5" /><rect x="17" y="4" width="4" height="7" rx="1.5" /></>,
};
// The List / Kanban slider in the header.
function ViewSwitch({ mode, onChange }: { mode: 'list' | 'kanban'; onChange: (m: 'list' | 'kanban') => void }) {
  const opt = (m: 'list' | 'kanban', label: string, icon: React.ReactNode) => (
    <button type="button" role="radio" aria-checked={mode === m} onClick={() => onChange(m)}
      onKeyDown={(e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); const n = mode === 'list' ? 'kanban' : 'list'; onChange(n); (e.currentTarget.parentElement?.querySelector(`[data-m="${n}"]`) as HTMLElement | null)?.focus(); } }}
      data-m={m} tabIndex={mode === m ? 0 : -1}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icon}</svg>{label}
    </button>
  );
  const other = mode === 'list' ? 'kanban' : 'list';
  return (<>
    {/* A phone (Sam, 18 Dec): one small button, showing the view it switches to. */}
    <button type="button" className="vtoggle" aria-label={other === 'kanban' ? 'Show as Kanban' : 'Show as list'} onClick={() => onChange(other)}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[other]}</svg>
    </button>
    <div className={'vswitch on-' + mode} role="radiogroup" aria-label="View">
      <span className="thumb" aria-hidden="true" />
      {opt('list', 'List', ICONS.list)}
      {opt('kanban', 'Kanban', ICONS.kanban)}
    </div>
  </>);
}

// Column headings: drag one sideways to move it; drag its right edge to resize.
// Arrow keys do the same for keyboard users (Alt+arrows resizes).
function ColumnHeads({ order, width, onSave }: { order: ColKey[]; width: (c: ColKey) => number; onSave: (order: ColKey[], widths: Partial<Record<ColKey, number>>) => void }) {
  const [drag, setDrag] = useState<ColKey | null>(null);
  const [over, setOver] = useState<{ c: ColKey; after: boolean } | null>(null);
  const widths = () => Object.fromEntries(order.map((c) => [c, width(c)])) as Partial<Record<ColKey, number>>;
  const move = (c: ColKey, to: ColKey, after: boolean) => {
    if (c === to) return;
    const o = order.filter((x) => x !== c);
    o.splice(o.indexOf(to) + (after ? 1 : 0), 0, c);
    onSave(o, widths());
  };
  const resize = (c: ColKey, e: React.PointerEvent) => {
    e.preventDefault(); e.stopPropagation();
    const x0 = e.clientX, w0 = width(c), el = e.currentTarget as HTMLElement;
    // While dragging, the column is resized directly on the page (smooth); it's saved on letting go.
    const table = el.closest('table')!, col = table.querySelectorAll('col')[order.indexOf(c)], sum = order.reduce((a, x) => a + width(x), 0);
    el.setPointerCapture(e.pointerId);
    document.body.classList.add('colresizing');
    let w = w0;
    const mv = (ev: PointerEvent) => { w = Math.max(48, Math.min(1200, Math.round(w0 + ev.clientX - x0))); col.style.width = w + 'px'; table.style.minWidth = sum - w0 + w + 'px'; };
    const up = () => { el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); document.body.classList.remove('colresizing'); if (w !== w0) onSave(order, { ...widths(), [c]: w }); };
    el.addEventListener('pointercancel', up);
    el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up);
  };
  // Moving: press on a heading and slide it sideways; a blue line shows where it will land.
  const grab = (c: ColKey, e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const th = e.currentTarget, x0 = e.clientX;
    const heads = [...th.parentElement!.querySelectorAll<HTMLElement>('th[data-col]')];
    let moving = false, target: { c: ColKey; after: boolean } | null = null;
    th.setPointerCapture(e.pointerId);
    const mv = (ev: PointerEvent) => {
      if (!moving && Math.abs(ev.clientX - x0) < 5) return;
      if (!moving) { moving = true; setDrag(c); document.body.classList.add('colmoving'); }
      const h = heads.find((x) => { const r = x.getBoundingClientRect(); return ev.clientX >= r.left && ev.clientX < r.right; })
        ?? (ev.clientX < heads[0].getBoundingClientRect().left ? heads[0] : heads[heads.length - 1]);
      const r = h.getBoundingClientRect();
      target = { c: h.dataset.col as ColKey, after: ev.clientX > r.left + r.width / 2 };
      setOver(target.c === c ? null : target);
    };
    const up = () => {
      th.removeEventListener('pointermove', mv); th.removeEventListener('pointerup', up); th.removeEventListener('pointercancel', up);
      document.body.classList.remove('colmoving');
      if (moving && target) move(c, target.c, target.after);
      setDrag(null); setOver(null);
    };
    th.addEventListener('pointermove', mv); th.addEventListener('pointerup', up); th.addEventListener('pointercancel', up);
  };
  const keys = (c: ColKey, e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const right = e.key === 'ArrowRight';
    if (e.altKey) { onSave(order, { ...widths(), [c]: Math.max(48, Math.min(1200, width(c) + (right ? 20 : -20))) }); return; }
    const i = order.indexOf(c), j = i + (right ? 1 : -1);
    if (j >= 0 && j < order.length) move(c, order[j], right);
  };
  return (
    <thead>
      <tr>
        {order.map((c) => (
          <th key={c} className={[drag === c && 'dragging', over?.c === c && (over.after ? 'dropafter' : 'dropbefore')].filter(Boolean).join(' ')}
            data-col={c} tabIndex={0} aria-label={`${COLS[c].label}. Drag, or use arrow keys, to move. Alt and arrow keys to resize.`}
            onKeyDown={(e) => keys(c, e)}
            onPointerDown={(e) => grab(c, e)}>
            <span className="thl">{COLS[c].label}</span>
            <span className="colsize" aria-hidden="true" onPointerDown={(e) => resize(c, e)} onDoubleClick={() => onSave(order, { ...widths(), [c]: COLS[c].w })} />
          </th>
        ))}
        <th className="fill" aria-hidden="true" />
      </tr>
    </thead>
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
