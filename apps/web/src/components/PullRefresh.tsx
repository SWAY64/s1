import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { usePhone } from '../screen';

// A phone (Sam, 18 Dec): pull the page down from the very top and let go to reload everything on screen.
// Only the data is fetched again (no page reload), so open boxes, the stage you're on and typing all stay.
const PULL = 70;   // how far the finger travels before letting go refreshes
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
  const qc = useQueryClient();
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
    const end = async () => {
      const go = pullRef.current >= PULL && st.current?.on;
      st.current = null; pullRef.current = 0; setPull(0);
      if (!go) return;
      setBusy(true);
      try { await qc.refetchQueries({ type: 'active' }); } finally { setBusy(false); }
    };
    addEventListener('touchstart', start, { passive: true });
    addEventListener('touchmove', move, { passive: true });
    addEventListener('touchend', end);
    addEventListener('touchcancel', end);
    return () => { removeEventListener('touchstart', start); removeEventListener('touchmove', move); removeEventListener('touchend', end); removeEventListener('touchcancel', end); };
  }, [phone, busy, qc]);

  if (!phone || (!pull && !busy)) return null;
  const ready = pull >= PULL;
  // The spinner follows the finger at a third of the pace, up to 18px, and turns blue once letting go will refresh.
  return (
    <div className={'pullr' + (busy ? ' busy' : '') + (ready ? ' ready' : '')} style={{ transform: `translate(-50%, ${busy ? 18 : Math.min(18, pull / 3)}px)`, opacity: busy ? 1 : Math.min(1, pull / PULL) }} role="status" aria-label={busy ? 'Refreshing' : undefined}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={busy ? undefined : { transform: `rotate(${pull * 4}deg)` }}><path d="M20 12a8 8 0 1 1-2.3-5.7" /><path d="M20 4v5h-5" /></svg>
    </div>
  );
}
