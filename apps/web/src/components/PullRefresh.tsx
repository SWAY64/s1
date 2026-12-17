import { useEffect, useRef, useState } from 'react';
import { usePhone } from '../screen';

// A phone (Sam, 18 Dec): pull the page down from the very top and let go to reload the page, like Safari's own
// pull to refresh: you see it happen, and it always picks up the latest release. Where you were and what you typed
// come back, as they save as you go.
const PULL = 70;   // how far the finger travels before letting go refreshes
const GAP = 56;    // the room the page makes for the spinner: it follows the finger, then holds while the page reloads
const SKIP = 'input, textarea, select, [contenteditable="true"], .menu, .chat, .tabbar, .topbar, .pf-scrim, .modal, dialog';

// The nearest box that scrolls up and down around where the finger landed (or the page view itself).
function scroller(el: Element | null): Element | null {
  for (let e = el; e && e !== document.body; e = e.parentElement) {
    const s = getComputedStyle(e);
    if (/(auto|scroll)/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 1) return e;
  }
  return null;
}

export function PullRefresh() {
  const phone = usePhone();
  const [pull, setPull] = useState(0);
  const [busy, setBusy] = useState(false);
  const st = useRef<{ x: number; y: number; on: boolean | null } | null>(null);
  const pullRef = useRef(0);

  useEffect(() => {
    if (!phone) return;
    const start = (e: TouchEvent) => {
      const t = e.target as Element;
      if (busy || e.touches.length > 1 || t.closest(SKIP) || !t.closest('.main')) { st.current = null; return; }
      const sc = scroller(t);
      if (sc && sc.scrollTop > 0) { st.current = null; return; }
      st.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, on: null };
    };
    const move = (e: TouchEvent) => {
      const s = st.current; if (!s) return;
      const dx = e.touches[0].clientX - s.x, dy = e.touches[0].clientY - s.y;
      if (s.on === null) { if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return; s.on = dy > 0 && dy > Math.abs(dx); if (!s.on) { st.current = null; return; } }
      const d = Math.max(0, Math.min(200, dy));
      pullRef.current = d; setPull(d);
    };
    const end = () => {
      const go = pullRef.current >= PULL && st.current?.on;
      st.current = null; pullRef.current = 0; setPull(0);
      if (!go) return;
      setBusy(true);
      location.reload();
    };
    addEventListener('touchstart', start, { passive: true });
    addEventListener('touchmove', move, { passive: true });
    addEventListener('touchend', end);
    addEventListener('touchcancel', end);
    return () => { removeEventListener('touchstart', start); removeEventListener('touchmove', move); removeEventListener('touchend', end); removeEventListener('touchcancel', end); };
  }, [phone, busy]);

  // The page itself slides down to open a space for the spinner (--pullgap on .main), and slides back after.
  const gap = busy ? GAP : Math.min(GAP, pull * 0.7);
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--pullgap', gap + 'px');
    root.classList.toggle('pulling', pull > 0 && !busy);
  }, [gap, pull, busy]);

  if (!phone || (!pull && !busy)) return null;
  const ready = pull >= PULL;
  // The spinner follows the finger at a third of the pace, up to 18px, and turns blue once letting go will refresh.
  return (
    <div className={'pullr' + (busy ? ' busy' : '') + (ready ? ' ready' : '')} style={{ transform: `translate(-50%, ${Math.max(0, (gap - 36) / 2)}px)`, opacity: busy ? 1 : Math.min(1, pull / PULL) }} role="status" aria-label={busy ? 'Refreshing' : undefined}>
      {/* While it loads: just the turning arc, no arrow head (Sam, 18 Dec). */}
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={busy ? undefined : { transform: `rotate(${pull * 4}deg)` }}><path d="M20 12a8 8 0 1 1-2.3-5.7" />{!busy && <path d="M20 4v5h-5" />}</svg>
    </div>
  );
}
