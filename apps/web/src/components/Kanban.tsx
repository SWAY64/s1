import { useRef, useState } from 'react';
import type { Group, Rec } from '../api';
import { go, opens } from '../router';
import type { Sel } from '../wheel';
import { haptic } from '../haptic';

const money = (v: string | null) => (v == null ? '' : '$' + Number(v).toLocaleString('en-AU', { maximumFractionDigits: 0 }));
const short = (n: number) => (n >= 999_500 ? `$${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}k` : n ? `$${n}` : '');

// Kanban view of Pipeline. On a stage, one column per status; on All Stages,
// one column per stage. Drag a card to another column to move it (with Undo,
// like the list). Click a card to open the record; wheel click opens a new tab.
// Dropping on a stage (All Stages) puts it in that stage's first status.
export function Kanban({ rows, groups, stage, onMove }: { rows: Rec[]; groups: Group[]; stage: string | null; onMove: (r: Rec, to: Sel, from: Sel) => void }) {
  const g = groups.find((x) => x.key === stage);
  const cols = stage
    ? (g?.statuses ?? []).map((s) => ({ id: s.name, label: s.name, colour: s.colour as string | undefined, to: (_r: Rec): Sel => ({ grp: stage, status: s.name }), has: (r: Rec) => r.status === s.name }))
    : groups.map((x) => ({ id: x.key, label: x.label, colour: undefined, to: (r: Rec): Sel => (r.grp === x.key ? { grp: r.grp, status: r.status } : { grp: x.key, status: x.statuses[0]?.name ?? '' }), has: (r: Rec) => r.grp === x.key }));
  const colourOf = (r: Rec) => groups.find((x) => x.key === r.grp)?.statuses.find((s) => s.name === r.status)?.colour;

  const [drag, setDrag] = useState<{ id: string; x: number; y: number; dx: number; dy: number; w: number } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const moved = useRef(false);

  const grab = (r: Rec, e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || r.now) return;   // a qualified lead that moved on stays put here (it's moved where it is now)
    const card = e.currentTarget, box = card.getBoundingClientRect(), x0 = e.clientX, y0 = e.clientY;
    const board = card.closest('.kanban')!;
    let on = false, target: string | null = null;
    moved.current = false;
    // A finger (Sam, 18 Dec): hold the card still for a moment to pick it up (with a tap felt in the hand); move
    // before then and it's an ordinary swipe through the board. Once held, the page stays still while it's dragged.
    const touch = e.pointerType === 'touch';
    let held = !touch, timer = 0;
    const still = (ev: TouchEvent) => { if (on) ev.preventDefault(); };
    const lift = () => { on = true; moved.current = true; document.body.classList.add('cardmoving'); };
    if (touch) {
      timer = window.setTimeout(() => { held = true; lift(); haptic(); setDrag({ id: r.id, x: x0, y: y0, dx: x0 - box.left, dy: y0 - box.top, w: box.width }); }, 350);
      document.addEventListener('touchmove', still, { passive: false });
    } else card.setPointerCapture(e.pointerId);
    const mv = (ev: PointerEvent) => {
      if (!held) { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > 8) up(); return; }   // moved first: a swipe, not a pick-up
      if (!on && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
      if (!on) lift();
      setDrag({ id: r.id, x: ev.clientX, y: ev.clientY, dx: x0 - box.left, dy: y0 - box.top, w: box.width });
      const col = [...board.querySelectorAll<HTMLElement>('.kcol')].find((c) => { const b = c.getBoundingClientRect(); return ev.clientX >= b.left && ev.clientX < b.right; });
      target = col?.dataset.col ?? null;
      setOver(target);
      // Near the board's edge, scroll it sideways.
      const bb = board.getBoundingClientRect();
      if (ev.clientX > bb.right - 40) board.scrollLeft += 16; else if (ev.clientX < bb.left + 40) board.scrollLeft -= 16;
    };
    const up = () => {
      clearTimeout(timer); document.removeEventListener('touchmove', still);
      card.removeEventListener('pointermove', mv); card.removeEventListener('pointerup', up); card.removeEventListener('pointercancel', up);
      document.body.classList.remove('cardmoving');
      setDrag(null); setOver(null);
      if (!on || !target) return;
      const c = cols.find((x) => x.id === target);
      if (!c || c.has(r)) return;
      if (touch) haptic();
      onMove(r, c.to(r), { grp: r.grp, status: r.status });
    };
    card.addEventListener('pointermove', mv); card.addEventListener('pointerup', up); card.addEventListener('pointercancel', up);
  };

  const dragged = drag && rows.find((r) => r.id === drag.id);
  return (
    <div className="kanban" aria-label="Kanban board">
      {cols.map((c) => {
        const mine = rows.filter(c.has);
        const sum = mine.reduce((a, r) => a + (r.value ? Number(r.value) : 0), 0);
        return (
          <section key={c.id} data-col={c.id} className={'kcol' + (over === c.id ? ' over' : '')} aria-label={`${c.label}, ${mine.length}`}>
            <header className="kcol-h">
              {c.colour && <i className="dot" style={{ background: c.colour }} />}
              <b>{c.label}</b><span className="n num">{mine.length || ''}</span>
              <span className="sum num">{short(sum)}</span>
            </header>
            <div className="kcol-b" onScroll={(e) => e.currentTarget.parentElement?.classList.toggle('scrolled', e.currentTarget.scrollTop > 0)}>   {/* scrolled: the heading shows its line (Sam, 18 Dec) */}
              {mine.map((r) => (
                <article key={r.id} className={'kcard' + (drag?.id === r.id ? ' ghost' : '')} tabIndex={0}
                  onPointerDown={(e) => grab(r, e)}
                  {...opens('record/' + r.id, () => { if (!moved.current) go('record/' + r.id); })}
                  onKeyDown={(e) => { if (e.key === 'Enter') go('record/' + r.id); }}>
                  <Card r={r} showStatus={!stage} colour={colourOf(r)} />
                </article>
              ))}
              {!mine.length && <p className="kempty">Drop here</p>}
            </div>
          </section>
        );
      })}
      {dragged && drag && (
        <article className="kcard lifted" style={{ left: drag.x - drag.dx, top: drag.y - drag.dy, width: drag.w }} aria-hidden="true">
          <Card r={dragged} showStatus={!stage} colour={colourOf(dragged)} />
        </article>
      )}
    </div>
  );
}

function Card({ r, showStatus, colour }: { r: Rec; showStatus: boolean; colour?: string }) {
  return (
    <>
      <div className="kc-top"><b>{r.name}</b><span className="num">{money(r.value)}</span></div>
      {showStatus && <div className="kc-st"><i className="dot" style={{ background: colour }} />{r.status}</div>}
      {r.now && <div className="kc-st nowat-to">Now {r.now.grp === 'Lodged' ? 'Lodgement' : r.now.grp === 'Settled' ? 'Settlement' : r.now.grp} · {r.now.status}</div>}
      <div className="kc-meta">
        {r.bucket && <span className={'chip ' + (r.bucket === 'Fast-Track' ? 'ft' : 'ghost')}>{r.bucket}</span>}
        <span className="muted">{r.referrer ?? 'No referrer'}</span>
      </div>
      {r.next_step && <div className="kc-next">{r.next_step}</div>}
    </>
  );
}
