import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type ContactDetail, type Rec, type RecDetail } from '../api';
import { latestFor } from '../latest';
import { cleanHtml, pasteRich, tidyLists } from '../notes';
import { clipboardImage, imgSrc, uploadImage } from '../images';
import { go, useTitle } from '../router';
import { toast } from '../toast';

// Workshop: an open board for working a deal out. Add text, sticky notes,
// checklists and calculators, and lay them out however you like. Drag empty
// space to move around; there is no edge. Saved as it changes, encrypted.
// h: a height the card was pulled to (left out, it fits what's in it).
type At = { id: number; x: number; y: number; w: number; h?: number };
type Card =
  | (At & { t: 'text' | 'note'; body: string })
  | (At & { t: 'check'; items: [string, boolean][] })
  | (At & { t: 'repay'; loan: number; rate: number; yrs: number })
  | (At & { t: 'lvr'; price: number; dep: number })
  | (At & { t: 'image'; img: string });
type Board = { x: number; y: number; z: number; cards: Card[] };
type Kind = Exclude<Card['t'], 'image'>;
type Status = { state: 'loading' | 'idle' | 'saving' | 'saved' | 'error' | 'conflict'; at?: Date };

const EMPTY: Board = { x: 40, y: 30, z: 1, cards: [] };
const money = (v: number) => '$' + Math.round(v).toLocaleString('en-AU');
const clock = (d: Date) => d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }).replace(' ', '').toLowerCase();
const snap = (v: number) => Math.round(v / 10) * 10;
const clampZ = (z: number) => Math.max(0.4, Math.min(2, Math.round(z * 100) / 100));
// Monthly repayment, principal and interest.
const pmt = (loan: number, rate: number, yrs: number) => { const i = rate / 1200, n = yrs * 12; return !n ? 0 : i ? (loan * i) / (1 - Math.pow(1 + i, -n)) : loan / n; };

// embedded: shown in the middle column of their contact page, with a close button instead of Back.
// wide / onWide: on the contact page, the board spread across the whole page (the corner button), and how to change it.
export function WorkshopPage({ id, embedded, wide, onWide }: { id: string; embedded?: boolean; wide?: boolean; onWide?: (wide: boolean) => void }) {
  // id: the person. Their board carries across every loan; a new loan calculator starts from their latest opportunity's value.
  const contact = useQuery({ queryKey: ['contact', id], queryFn: () => api<ContactDetail>(`/api/contacts/${id}`), retry: false });
  const own = useQuery({ queryKey: ['pipeline', { contact: id }], queryFn: () => api<Rec[]>(`/api/pipeline?contact=${id}`) });
  const latest = latestFor(own.data, id);
  const name = contact.data ? `${contact.data.first_name} ${contact.data.last_name}`.trim() : '';
  // An old address (#/workshop/<opportunity>) goes to that person's board.
  useEffect(() => {
    if (!contact.isError) return;
    api<RecDetail>(`/api/pipeline/${id}`).then((r) => go('workshop/' + r.contact_id)).catch(() => {});
  }, [contact.isError, id]);
  const url = `/api/workshop/${id}`;
  const qc = useQueryClient();
  useTitle(!embedded && name ? `${name} · Workshop` : null);
  const [board, setBoard] = useState<Board>(EMPTY);
  const [status, setStatus] = useState<Status>({ state: 'loading' });
  const [gen, setGen] = useState(0);                   // bumps when the board is replaced, so text cards redraw
  const s = useRef({ rev: 0, dirty: false, saving: false, loaded: false, latest: EMPTY, timer: 0 as ReturnType<typeof setTimeout> | 0, conflict: false });
  const canvas = useRef<HTMLDivElement>(null);

  const show = (b: Board | null, rev: number) => {
    const next = b ?? EMPTY;
    Object.assign(s.current, { rev, dirty: false, loaded: true, latest: next, conflict: false });
    setBoard(next); setGen((g) => g + 1);
    setStatus({ state: rev ? 'saved' : 'idle' });
  };
  const save = useCallback(async (force = false) => {
    const c = s.current;
    if (!c.loaded || c.saving) return;
    c.saving = true; c.dirty = false;
    setStatus({ state: 'saving' });
    try {
      const r = await api<{ rev: number; filled: boolean }>(url, { method: 'PUT', json: { board: c.latest, ...(force ? {} : { rev: c.rev }) } });
      c.rev = r.rev; c.conflict = false;
      qc.setQueryData(['workshop-filled', id], { filled: r.filled });   // its button on the tools row
      setStatus({ state: 'saved', at: new Date() });
    } catch (e) {
      c.dirty = true; c.saving = false;
      if (e instanceof ApiError && e.status === 409) { c.conflict = true; setStatus({ state: 'conflict' }); return; }
      setStatus({ state: 'error' });
      c.timer = setTimeout(() => void save(), 5000);
      return;
    }
    c.saving = false;
    if (c.dirty) void save();
  }, [url]);

  // Every change goes through here: draw it, remember it, save shortly after.
  const change = useCallback((fn: (b: Board) => Board, wait = 800) => {
    const c = s.current;
    if (!c.loaded) return;
    c.latest = fn(c.latest); c.dirty = true;
    setBoard(c.latest);
    clearTimeout(c.timer as number);
    if (!c.conflict) c.timer = setTimeout(() => void save(), wait);
  }, [save]);
  const edit = (cardId: number, patch: Partial<Card>) => change((b) => ({ ...b, cards: b.cards.map((k) => (k.id === cardId ? ({ ...k, ...patch } as Card) : k)) }));

  useEffect(() => {
    let gone = false;
    const c = s.current;
    api<{ board: Board | null; rev: number }>(url).then((r) => { if (!gone) show(r.board, r.rev); }).catch(() => { if (!gone) setStatus({ state: 'error' }); });
    // Tab hidden or another page: a normal save whose reply is read (the page keeps the newest save number; a save
    // already on its way sends the rest straight after). Tab or window closing: one last send that outlives the page.
    const now = () => { if (!c.dirty || !c.loaded || c.conflict) return; clearTimeout(c.timer as number); void save(); };
    const closing = () => {
      if (!c.dirty || !c.loaded || c.conflict || c.saving) return;
      const body = JSON.stringify({ board: c.latest, rev: c.rev });
      c.dirty = false; clearTimeout(c.timer as number);
      void fetch(url, { method: 'PUT', keepalive: body.length < 60_000, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body }).catch(() => {});
    };
    const focus = () => { if (c.loaded && !c.dirty && !c.saving) api<{ board: Board | null; rev: number }>(url).then((r) => { if (!gone && !c.dirty && !c.saving && r.rev !== c.rev) show(r.board, r.rev); }).catch(() => {}); };
    const hidden = () => { if (document.visibilityState === 'hidden') now(); };
    addEventListener('pagehide', closing); addEventListener('focus', focus); document.addEventListener('visibilitychange', hidden);
    return () => { gone = true; now(); removeEventListener('pagehide', closing); removeEventListener('focus', focus); document.removeEventListener('visibilitychange', hidden); };
  }, [url]); // eslint-disable-line react-hooks/exhaustive-deps

  // Moving around: drag empty space to pan; drag a card from anywhere on it except where you type or click
  // (text, boxes, buttons). Its very outer edge resizes it.
  // Resizing: drag an edge (wider or taller) or a corner (both). edge: which sides move.
  const drag = useRef<{ mode: 'pan' | 'card' | 'size'; sx: number; sy: number; ox: number; oy: number; card?: number; edge?: string; ow?: number; oh?: number } | null>(null);
  const down = (e: React.PointerEvent) => {
    const t = e.target as HTMLElement;
    const onCard = t.closest<HTMLElement>('[data-card]');
    const handle = onCard && !t.closest('[contenteditable], input, textarea, select, button, a, [data-size]') ? onCard : null;
    const grip = t.closest<HTMLElement>('[data-size]');
    const b = s.current.latest;
    if (grip) {
      const k = b.cards.find((x) => x.id === Number(grip.dataset.card));
      if (!k) return;
      const el = canvas.current?.querySelector<HTMLElement>(`[data-card="${k.id}"]`);
      drag.current = { mode: 'size', sx: e.clientX, sy: e.clientY, ox: k.x, oy: k.y, card: k.id, edge: grip.dataset.size, ow: k.w, oh: k.h ?? el?.offsetHeight ?? 120 };
    } else if (handle && !t.closest('button')) {
      const k = b.cards.find((x) => x.id === Number(handle.dataset.card));
      if (!k) return;
      drag.current = { mode: 'card', sx: e.clientX, sy: e.clientY, ox: k.x, oy: k.y, card: k.id };
    } else if (!t.closest('.ws-card')) {
      drag.current = { mode: 'pan', sx: e.clientX, sy: e.clientY, ox: b.x, oy: b.y };
      canvas.current?.classList.add('panning');
    } else return;
    try { canvas.current?.setPointerCapture(e.pointerId); } catch { /* the pointer has already gone: dragging still works */ }
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur?.();
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.sx, dy = e.clientY - d.sy;
    if (d.mode === 'pan') change((b) => ({ ...b, x: d.ox + dx, y: d.oy + dy }), 1500);
    else if (d.mode === 'size') change((b) => {
      const ex = dx / b.z, ey = dy / b.z, edge = d.edge ?? '';
      let { ox: x, oy: y } = d, w = d.ow ?? 200, h = d.oh ?? 120;
      if (edge.includes('r')) w = d.ow! + ex;
      if (edge.includes('l')) { w = d.ow! - ex; x = d.ox + ex; }
      if (edge.includes('b')) h = d.oh! + ey;
      if (edge.includes('t')) { h = d.oh! - ey; y = d.oy + ey; }
      // Not smaller than a card can be; the far side stays put when the near one moves.
      const W2 = Math.min(2400, Math.max(160, snap(w))), H2 = Math.min(4000, Math.max(60, snap(h)));
      if (edge.includes('l')) x = d.ox + d.ow! - W2;
      if (edge.includes('t')) y = d.oy + d.oh! - H2;
      const sized = edge.includes('t') || edge.includes('b');
      return { ...b, cards: b.cards.map((k) => (k.id === d.card ? { ...k, x, y, w: W2, ...(sized ? { h: H2 } : {}) } : k)) };
    });
    else change((b) => ({ ...b, cards: b.cards.map((k) => (k.id === d.card ? { ...k, x: snap(d.ox + dx / b.z), y: snap(d.oy + dy / b.z) } : k)) }));
  };
  const up = () => { drag.current = null; canvas.current?.classList.remove('panning'); };

  // Scroll to move; hold ⌘ (or pinch) to zoom towards the pointer.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('.ws-text') && !e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const r = el.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
        change((b) => { const z = clampZ(b.z * (1 - e.deltaY * 0.01)); return { ...b, z, x: px - (px - b.x) * (z / b.z), y: py - (py - b.y) * (z / b.z) }; }, 1500);
      } else change((b) => ({ ...b, x: b.x - e.deltaX, y: b.y - e.deltaY }), 1500);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [change]);

  const zoom = (to: (z: number) => number) => {
    const r = canvas.current?.getBoundingClientRect();
    const px = (r?.width ?? 800) / 2, py = (r?.height ?? 500) / 2;
    change((b) => { const z = clampZ(to(b.z)); return { ...b, z, x: px - (px - b.x) * (z / b.z), y: py - (py - b.y) * (z / b.z) }; }, 1500);
  };
  const add = (t: Kind) => {
    const r = canvas.current?.getBoundingClientRect();
    const value = Number(latest?.value) || 0;
    change((b) => {
      const w = t === 'text' ? 360 : t === 'note' ? 240 : 280;
      const h = { text: 110, note: 80, check: 120, repay: 260, lvr: 220 }[t];
      // Put it in the first clear spot in view, reading left to right, top to bottom,
      // so new cards land beside the others instead of on top of them.
      const vw = (r?.width ?? 800) / b.z, vh = (r?.height ?? 500) / b.z, left = -b.x / b.z, top = -b.y / b.z;
      const taken = b.cards.map((k) => ({ x: k.x, y: k.y, w: k.w, h: canvas.current?.querySelector<HTMLElement>(`[data-card="${k.id}"]`)?.offsetHeight ?? 200 }));
      const clear = (x: number, y: number) => !taken.some((c) => x < c.x + c.w + 20 && x + w + 20 > c.x && y < c.y + c.h + 20 && y + h + 20 > c.y);
      let spot: { x: number; y: number } | null = null;
      for (let y = snap(top + 20); !spot && y + h <= top + vh; y += 20) for (let x = snap(left + 20); x + w <= left + vw - 10; x += 20) if (clear(x, y)) { spot = { x, y }; break; }
      const at: At = { id: Math.max(0, ...b.cards.map((k) => k.id)) + 1, w, ...(spot ?? { x: snap(left + vw / 2 - w / 2), y: snap(top + vh / 2 - h / 2) }) };
      const card: Card = t === 'text' ? { ...at, t, body: '<h3>Heading</h3><p>Type here</p>' } : t === 'note' ? { ...at, t, body: 'Note' }
        : t === 'check' ? { ...at, t, items: [['', false]] }
        : t === 'repay' ? { ...at, t, loan: value || 800000, rate: 6, yrs: 30 }
        : { ...at, t, price: value ? Math.round(value / 0.8 / 1000) * 1000 : 1000000, dep: value ? Math.round(value / 0.8 / 1000) * 1000 - value : 200000 };
      return { ...b, cards: [...b.cards, card] };
    }, 300);
  };
  // A pasted picture becomes its own card (shrunk, stored encrypted with the person), in the middle of what's in view.
  const pasteImage = (file: File) => {
    uploadImage(id, file).then(({ id: img, w: pw, h: ph }) => {
      const r = canvas.current?.getBoundingClientRect();
      change((b) => {
        const vw = (r?.width ?? 800) / b.z, vh = (r?.height ?? 500) / b.z;
        const w = snap(Math.max(160, Math.min(480, pw, vw - 40))), h = (w * ph) / pw;   // fits in view to start with
        const card: Card = { id: Math.max(0, ...b.cards.map((k) => k.id)) + 1, t: 'image', img, w, x: snap(-b.x / b.z + vw / 2 - w / 2), y: snap(-b.y / b.z + vh / 2 - h / 2) };
        return { ...b, cards: [...b.cards, card] };
      }, 300);
    }).catch((err) => toast(String(err?.message) === 'too big' ? 'That picture is too big, even shrunk. Try a smaller one.' : 'Couldn’t add the picture. Try again.'));
  };
  // Pasting a picture anywhere on the Workshop (the board, a text card, or nothing in particular).
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const file = clipboardImage(e.clipboardData);
      if (!file || !s.current.loaded) return;
      const t = document.activeElement;
      if (t && t !== document.body && !t.closest?.('.ws')) return;   // typing somewhere else on the page
      e.preventDefault(); e.stopPropagation();
      pasteImage(file);
    };
    document.addEventListener('paste', onPaste, true);
    return () => document.removeEventListener('paste', onPaste, true);
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  // Escape puts a spread-out board back.
  useEffect(() => {
    if (!wide || !onWide) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !(e.target as HTMLElement).closest?.('[contenteditable], input, textarea')) onWide(false); };
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, [wide, onWide]);
  const remove = (k: Card) => {
    change((b) => ({ ...b, cards: b.cards.filter((x) => x.id !== k.id) }), 300);
    toast('Removed from Workshop', () => { change((b) => ({ ...b, cards: [...b.cards, k] }), 300); setGen((g) => g + 1); });
  };

  if (contact.isLoading) return null;
  if (contact.error || !contact.data) return <div className="empty">That person isn’t here. <button className="linkbtn dark" onClick={() => go('contacts')}>Back to Contacts</button></div>;
  const loadTheirs = () => { setStatus({ state: 'loading' }); api<{ board: Board | null; rev: number }>(url).then((r) => show(r.board, r.rev)).catch(() => setStatus({ state: 'error' })); };
  const x = (k: Card) => <button type="button" className="ws-x" aria-label="Remove" onClick={() => remove(k)}>×</button>;

  // How saving is going: in the bar at the top (or at the end of the tools when on the contact page).
  const saved = (
    <span className={'saved ' + (status.state === 'error' || status.state === 'conflict' ? 'error' : status.state)} role="status" aria-live="polite">
      {status.state === 'loading' ? 'Opening…' : status.state === 'idle' ? 'Saves as you go' : <><i />{
        status.state === 'saving' ? 'Saving…' : status.state === 'error' ? 'Not saved yet. Trying again…' : status.state === 'conflict' ? 'Not saved' : `Saved${status.at ? ' ' + clock(status.at) : ''}${embedded ? '' : ' · on all your devices'}`}</>}
    </span>
  );

  return (
    <div className={'ws' + (embedded ? ' embedded' : '')}>
      {!embedded && (
      <div className="callbar">
        <button type="button" className="back" onClick={() => go('contact/' + id)}>← {name}</button>
        <span className="callmeta">Workshop</span>
        <span className="spacer" />
        {saved}
      </div>
      )}
      {status.state === 'conflict' && (
        <div className="imp-problem conflict" role="alert">
          This board was changed on another device since you opened it.
          <button type="button" className="btn sm" onClick={loadTheirs}>Show that version</button>
          <button type="button" className="btn sm" onClick={() => void save(true)}>Keep what’s here</button>
        </div>
      )}
      <div className="ws-tools">
        <button type="button" className="btn sm" onClick={() => add('text')}>+ Text</button>
        <button type="button" className="btn sm" onClick={() => add('note')}>+ Note</button>
        <button type="button" className="btn sm" onClick={() => add('check')}>+ Checklist</button>
        <span className="ws-sep" /><span className="muted ws-lab">Calculators</span>
        <button type="button" className="btn sm" onClick={() => add('repay')}>+ Repayments</button>
        <button type="button" className="btn sm" onClick={() => add('lvr')}>+ Deposit &amp; LVR</button>
        <span className="spacer" />
        <div className="ws-zoom" role="group" aria-label="Zoom">
          <button type="button" aria-label="Zoom out" onClick={() => zoom((z) => z - 0.1)}>−</button>
          <button type="button" aria-label="Back to 100%" onClick={() => zoom(() => 1)} className="num">{Math.round(board.z * 100)}%</button>
          <button type="button" aria-label="Zoom in" onClick={() => zoom((z) => z + 0.1)}>+</button>
        </div>
        {embedded && saved}
      </div>
      <div ref={canvas} className="ws-canvas" tabIndex={0} aria-label="Workshop board. Drag empty space to move around."
        style={{ backgroundPosition: `${board.x}px ${board.y}px`, backgroundSize: `${20 * board.z}px ${20 * board.z}px` }}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        <div className="ws-board" style={{ transform: `translate(${board.x}px, ${board.y}px) scale(${board.z})` }}>
          {board.cards.map((k) => (
            <div key={k.id} data-card={k.id} className={'ws-card ws-' + k.t + (k.h ? ' sized' : '')} style={{ left: k.x, top: k.y, width: k.w, ...(k.h ? { height: k.h } : {}) }}>
              {/* Pull an edge to widen or heighten it, or a corner to do both. */}
              {['l', 'r', 't', 'b', 'tl', 'tr', 'bl', 'br'].map((g) => <span key={g} className={'ws-grip ' + g} data-size={g} data-card={k.id} aria-hidden="true" />)}
              {(k.t === 'text' || k.t === 'note') && <>
                <div className="ws-h ws-h-min" data-drag={k.id}>{x(k)}</div>
                {/* The words are the typing area; the margin around them moves the card. */}
                <div className="ws-body"><RichCard key={gen} html={k.body} label={k.t === 'note' ? 'Note' : 'Text'} onChange={(body) => edit(k.id, { body })} /></div>
              </>}
              {k.t === 'check' && <>
                <div className="ws-h" data-drag={k.id}><span>Checklist</span>{x(k)}</div>
                <ul className="ws-check">
                  {k.items.map(([text, done], i) => (
                    <li key={i}>
                      <input type="checkbox" checked={done} aria-label={`Done: ${text || 'item'}`} onChange={(e) => edit(k.id, { items: k.items.map((it, j) => (j === i ? [it[0], e.target.checked] : it)) as [string, boolean][] })} />
                      <input className={'ws-item' + (done ? ' done' : '')} value={text} placeholder="Item" maxLength={300} aria-label="Checklist item"
                        onChange={(e) => edit(k.id, { items: k.items.map((it, j) => (j === i ? [e.target.value, it[1]] : it)) as [string, boolean][] })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') { e.preventDefault(); edit(k.id, { items: [...k.items.slice(0, i + 1), ['', false], ...k.items.slice(i + 1)] as [string, boolean][] }); requestAnimationFrame(() => (e.target as HTMLElement).closest('ul')?.querySelectorAll<HTMLInputElement>('.ws-item')[i + 1]?.focus()); }
                          if (e.key === 'Backspace' && !text && k.items.length > 1) { e.preventDefault(); edit(k.id, { items: k.items.filter((_, j) => j !== i) }); }
                        }} />
                    </li>
                  ))}
                  <li className="add"><button type="button" onClick={() => edit(k.id, { items: [...k.items, ['', false]] })}>+ Item</button></li>
                </ul>
              </>}
              {k.t === 'repay' && (() => { const m = pmt(k.loan, k.rate, k.yrs); return <>
                <div className="ws-h" data-drag={k.id}><span>Repayments</span>{x(k)}</div>
                <div className="calc">
                  <label>Loan<span>$<Num label="Loan" value={k.loan} money onChange={(loan) => edit(k.id, { loan })} /></span></label>
                  <label>Rate<span><Num label="Rate" value={k.rate} onChange={(rate) => edit(k.id, { rate: Math.min(rate, 100) })} />%</span></label>
                  <label>Term<span><Num label="Term" value={k.yrs} onChange={(yrs) => edit(k.id, { yrs: Math.min(yrs, 60) })} /> yrs</span></label>
                  <div className="out"><span>Monthly, P&amp;I</span><b className="num">{money(m)}</b></div>
                  <div className="out sub"><span>Fortnightly</span><span className="num">{money(m * 12 / 26)}</span></div>
                  <div className="out sub"><span>Weekly</span><span className="num">{money(m * 12 / 52)}</span></div>
                </div>
              </>; })()}
              {k.t === 'image' && <>
                <div className="ws-h ws-h-min" data-drag={k.id}>{x(k)}</div>
                <img className="ws-img" src={imgSrc(k.img)} alt="Pasted picture" draggable={false} />
              </>}
              {k.t === 'lvr' && (() => { const loan = Math.max(0, k.price - k.dep), l = k.price ? (loan / k.price) * 100 : 0; return <>
                <div className="ws-h" data-drag={k.id}><span>Deposit &amp; LVR</span>{x(k)}</div>
                <div className="calc">
                  <label>Price<span>$<Num label="Price" value={k.price} money onChange={(price) => edit(k.id, { price })} /></span></label>
                  <label>Deposit<span>$<Num label="Deposit" value={k.dep} money onChange={(dep) => edit(k.id, { dep })} /></span></label>
                  <div className="out"><span>Loan</span><b className="num">{money(loan)}</b></div>
                  <div className="out sub"><span>LVR</span><span className={'num' + (l > 80 ? ' over' : '')}>{l.toFixed(1)}%{l > 80 ? ' · LMI likely' : ''}</span></div>
                </div>
              </>; })()}
            </div>
          ))}
        </div>
        {/* Top right: spread the board across the whole contact page, or back to normal. The corners open out on hover. */}
        {onWide && (
          <button type="button" className={'ws-spread' + (wide ? ' on' : '')} aria-pressed={!!wide} aria-label={wide ? 'Back to normal size' : 'Spread the board across the page'}
            title={wide ? 'Back to normal size (Esc)' : 'Spread across the page'} onPointerDown={(e) => e.stopPropagation()} onClick={() => onWide(!wide)}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {wide
                ? <><path className="c tl" d="M9 4v5H4" /><path className="c tr" d="M15 4v5h5" /><path className="c br" d="M20 15h-5v5" /><path className="c bl" d="M4 15h5v5" /></>
                : <><path className="c tl" d="M4 9V4h5" /><path className="c tr" d="M15 4h5v5" /><path className="c br" d="M20 15v5h-5" /><path className="c bl" d="M9 20H4v-5" /></>}
            </svg>
          </button>
        )}
        {status.state !== 'loading' && board.cards.length === 0 && (
          <p className="ws-hint">Add text, a note, a checklist or a calculator from the bar above, or paste a picture.<br />Drag empty space to move around. There’s no edge.</p>
        )}
      </div>
    </div>
  );
}

// A number box that shows thousands separators when you're not typing in it.
function Num({ value, onChange, money: asMoney, label }: { value: number; onChange: (n: number) => void; money?: boolean; label: string }) {
  const fmt = (n: number) => (asMoney ? Math.round(n).toLocaleString('en-AU') : String(n));
  const [text, setText] = useState(fmt(value));
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setText(fmt(value)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <input inputMode="decimal" aria-label={label} value={text}
      onFocus={(e) => { focused.current = true; e.target.select(); }}
      onBlur={() => { focused.current = false; setText(fmt(value)); }}
      onChange={(e) => { setText(e.target.value); const n = parseFloat(e.target.value.replace(/[^0-9.]/g, '')); onChange(Number.isFinite(n) ? Math.min(n, 1e10) : 0); }} />
  );
}

// Text you can type straight into. Its content is set once, when the card is drawn.
function RichCard({ html, label, onChange }: { html: string; label: string; onChange: (html: string) => void }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => { if (el.current) { el.current.innerHTML = cleanHtml(html); tidyLists(el.current); } }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div ref={el} className="ws-text" contentEditable suppressContentEditableWarning role="textbox" aria-multiline="true" aria-label={label} spellCheck
      onInput={() => onChange(el.current?.innerHTML ?? '')}
      onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'x') { e.preventDefault(); document.execCommand('styleWithCSS', false, 'false'); document.execCommand('strikeThrough', false); onChange(el.current?.innerHTML ?? ''); } }}   // ⌘⇧X: strikethrough
      onPaste={(e) => { pasteRich(e); onChange(el.current?.innerHTML ?? ''); }} />
  );
}
