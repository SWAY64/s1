// Status wheel: the iOS-style picker that opens from a status pill.
//  - up/down picks the status, left/right switches group
//  - every group shows as a plain list (no rolling wheel, Sam 8 Dec); a list taller
//    than the screen scrolls normally
//  - keyboard works the whole time it is open: arrows, Home/End, Enter, Esc
// Ported from the approved mockup. Built with DOM calls (no innerHTML with
// data), so status names can never be treated as HTML.
export type WheelGroup = { key: string; label: string; statuses: { name: string; colour: string }[] };
export type Sel = { grp: string; status: string; attempts?: number };   // attempts: which Attempting (1, 2, 3…), set by hand
// "Attempting 2" in toasts and labels; every other status reads as itself.
export const statusText = (s: Sel) => (s.status === 'Attempting' && s.attempts ? `Attempting ${s.attempts}` : s.status);
type Opts = { anchor: HTMLElement; groups: WheelGroup[]; current: Sel; onPreview?: (s: Sel) => void; onDone: (s: Sel | null) => void };

const IH = 32, REP = 5, MID = 2, PAD = 96;
let closeActive: ((commit: boolean) => void) | null = null;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const chevron = (d: string) => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '2'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); s.appendChild(p);
  return s;
};

export function openWheel(o: Opts): void {
  closeActive?.(false);
  const groups = o.groups.filter((g) => g.statuses.length);
  if (!groups.length) return;

  let gi = Math.max(0, groups.findIndex((g) => g.key === o.current.grp));
  let list: WheelGroup['statuses'] = [], items: HTMLElement[] = [], n = 0, loop = false, idx = 0;
  let raf = 0, settle: ReturnType<typeof setTimeout> | undefined, tgt: number | null = null, tgtTimer: ReturnType<typeof setTimeout> | undefined;
  let sel: Sel = { ...o.current };

  const w = el('div', 'wheel'); w.setAttribute('role', 'dialog'); w.setAttribute('aria-label', 'Change status');
  const head = el('div', 'wheel-h');
  const prev = el('button', 'wg prev'); prev.type = 'button'; prev.setAttribute('aria-label', 'Previous group'); prev.appendChild(chevron('m15 6-6 6 6 6'));
  const next = el('button', 'wg next'); next.type = 'button'; next.setAttribute('aria-label', 'Next group'); next.appendChild(chevron('m9 6 6 6-6 6'));
  const mid = el('div', 'wg-mid'); const name = el('b', 'wg-name'); const dots = el('span', 'wg-dots');
  groups.forEach(() => dots.appendChild(el('i')));
  mid.append(name, dots); head.append(prev, mid, next);
  const body = el('div', 'wheel-body'); const band = el('div', 'wheel-band');
  const L = el('div', 'wheel-list'); L.tabIndex = 0; L.setAttribute('role', 'listbox');
  body.append(band, L);
  const foot = el('div', 'wheel-foot'); const hint = el('span', 'wf-hint'); hint.append(el('span', '', '↕ status'), el('span', '', '↔ group'));
  const done = el('button', 'btn sm primary', 'Done'); done.type = 'button';
  foot.append(hint, done);
  w.append(head, body, foot);
  document.body.appendChild(w);

  const kNow = () => Math.round(L.scrollTop / IH);
  const mod = (k: number) => ((k % n) + n) % n;

  const paint = () => {
    raf = 0;
    if (!loop) {
      items.forEach((it, i) => { const on = i === idx; it.classList.toggle('sel', on); it.setAttribute('aria-selected', String(on)); });
      const it = items[idx];   // keep the picked row in view when the list scrolls
      if (it) { if (it.offsetTop < L.scrollTop) L.scrollTop = it.offsetTop - 6; else if (it.offsetTop + IH > L.scrollTop + L.clientHeight) L.scrollTop = it.offsetTop + IH + 6 - L.clientHeight; }
      return;
    }
    const m = L.scrollTop / IH;
    items.forEach((it, k) => {
      const d = k - m; if (Math.abs(d) > 4) return;
      const a = Math.max(-1, Math.min(1, d / 3));
      const inner = it.firstElementChild as HTMLElement;
      inner.style.transform = `rotateX(${-a * 50}deg)`;
      inner.style.opacity = String(Math.max(0.2, 1 - Math.abs(d) * 0.2));
      const on = k === Math.round(m); it.classList.toggle('sel', on); it.setAttribute('aria-selected', String(on));
    });
  };

  const apply = () => {
    if (loop) {
      const k = kNow(); idx = mod(k);
      if (k < n || k >= (REP - 1) * n) { L.style.scrollSnapType = 'none'; L.scrollTop = (MID * n + idx) * IH; L.style.scrollSnapType = ''; paint(); }
    }
    sel = { grp: groups[gi].key, status: list[idx].name };
    o.onPreview?.(sel);
  };

  const setIdx = (i: number, smooth?: boolean) => {
    if (loop) L.scrollTo({ top: i * IH, behavior: smooth ? 'smooth' : 'auto' });
    else { idx = Math.max(0, Math.min(n - 1, i)); paint(); apply(); }
  };

  const build = (startStatus: string | null, dir?: number) => {
    const g = groups[gi];
    list = g.statuses; n = list.length; loop = false;   // the rolling wheel is retired; its code stays for now
    idx = Math.max(0, list.findIndex((s) => s.name === startStatus));
    name.textContent = g.label; L.setAttribute('aria-label', g.label + ' status');
    [...dots.children].forEach((d, i) => d.classList.toggle('on', i === gi));
    prev.disabled = gi === 0; next.disabled = gi === groups.length - 1;
    w.classList.toggle('static', !loop);
    L.replaceChildren();
    const reps = loop ? REP : 1;
    for (let r = 0; r < reps; r++) list.forEach((s, i) => {
      const it = el('div', 'wheel-item'); it.setAttribute('role', 'option');
      const inner = el('span'); const dot = el('i'); dot.style.background = s.colour;
      inner.append(dot, document.createTextNode(s.name)); it.appendChild(inner);
      const k = r * n + i;
      it.onclick = () => { if (loop) { tgt = k; setIdx(k, true); } else setIdx(i); };
      L.appendChild(it);
    });
    items = [...L.children] as HTMLElement[];
    L.style.height = loop ? '' : 'auto';
    if (loop) { band.style.top = PAD + 'px'; L.scrollTop = (MID * n + idx) * IH; } else L.scrollTop = 0;
    paint(); apply();
    if (dir) { L.classList.remove('in-l', 'in-r'); void L.offsetWidth; L.classList.add(dir > 0 ? 'in-r' : 'in-l'); }
  };

  const shift = (d: number) => { const g = gi + d; if (g < 0 || g >= groups.length) return; gi = g; tgt = null; build(null, d); };

  build(o.current.status);

  // Line the highlighted row up with the pill.
  const r = o.anchor.getBoundingClientRect(), H = w.offsetHeight, hh = head.offsetHeight;
  const bc = hh + (loop ? PAD : 6 + idx * IH) + IH / 2;
  w.style.left = Math.max(8, Math.min(innerWidth - w.offsetWidth - 8, r.left - 20)) + 'px';
  w.style.top = Math.max(8, Math.min(innerHeight - H - 8, r.top + r.height / 2 - bc)) + 'px';

  L.addEventListener('scroll', () => {
    if (!loop) return;
    if (!raf) raf = requestAnimationFrame(paint);
    clearTimeout(settle); settle = setTimeout(apply, 120);
    clearTimeout(tgtTimer); tgtTimer = setTimeout(() => { tgt = null; }, 160);
  });

  // Left / right: trackpad sideways swipe, touch swipe, arrow buttons.
  let acc = 0, lock: ReturnType<typeof setTimeout> | 0 = 0;
  w.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
    e.preventDefault(); if (lock) return;
    acc += e.deltaX;
    if (Math.abs(acc) > 40) { shift(acc > 0 ? 1 : -1); acc = 0; lock = setTimeout(() => { lock = 0; }, 450); }
  }, { passive: false });
  let tx = 0, ty = 0;
  w.addEventListener('touchstart', (e) => { tx = e.touches[0].clientX; ty = e.touches[0].clientY; }, { passive: true });
  w.addEventListener('touchend', (e) => {
    const dx = e.changedTouches[0].clientX - tx, dy = e.changedTouches[0].clientY - ty;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) shift(dx < 0 ? 1 : -1);
  }, { passive: true });
  prev.onclick = () => shift(-1); next.onclick = () => shift(1);

  const step = (d: number) => { if (loop) { const k = (tgt ?? kNow()) + d; tgt = k; setIdx(k, true); } else setIdx(idx + d); };
  const jump = (i: number) => { if (loop) { tgt = MID * n + i; setIdx(tgt, true); } else setIdx(i); };

  const close = (commit: boolean) => {
    if (closeActive !== close) return;
    closeActive = null;
    if (commit) {
      clearTimeout(settle);
      // If a key press or tap is still gliding to its row, commit where it is
      // heading, not where the animation happens to be right now.
      if (loop && tgt != null) { idx = mod(tgt); sel = { grp: groups[gi].key, status: list[idx].name }; }
      else apply();
    }
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('pointerdown', onOutside);
    clearTimeout(settle); clearTimeout(tgtTimer);
    w.remove();
    o.onDone(commit ? sel : null);
    o.anchor.focus?.();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    if (k === 'ArrowDown' || k === 'ArrowUp') step(k === 'ArrowDown' ? 1 : -1);
    else if (k === 'ArrowRight' || k === 'ArrowLeft') shift(k === 'ArrowRight' ? 1 : -1);
    else if (k === 'Home') jump(0);
    else if (k === 'End') jump(n - 1);
    else if (k === 'Enter' || (k === ' ' && !(e.target as HTMLElement)?.closest?.('button'))) close(true);
    else if (k === 'Escape') close(false);
    else return;
    e.preventDefault(); e.stopImmediatePropagation();
  };
  const onOutside = (e: PointerEvent) => { if (!w.contains(e.target as Node)) close(true); };

  closeActive = close;
  document.addEventListener('keydown', onKey, true);
  setTimeout(() => { if (closeActive === close) document.addEventListener('pointerdown', onOutside); }, 0);
  done.onclick = () => close(true);
  L.focus({ preventScroll: true });
}
