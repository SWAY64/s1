import { useEffect } from 'react';
import { usePhone } from '../screen';

// A phone (Sam, 18 Dec): a box that scrolls both ways (a list too wide for the screen) moves along one line at a
// time, never diagonally. The first few pixels of a swipe pick the direction; the other direction is switched off
// until that swipe, and its glide, have finished. Safari has no setting for this, so it's done here.
function bothWays(el: Element | null): HTMLElement | null {
  for (let e = el; e && e !== document.body; e = e.parentElement) {
    if (!(e instanceof HTMLElement)) continue;
    const s = getComputedStyle(e);
    const x = /(auto|scroll)/.test(s.overflowX) && e.scrollWidth > e.clientWidth + 1;
    const y = /(auto|scroll)/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 1;
    if (x && y) return e;
    if (x || y) return null;   // the nearest scroller only goes one way: nothing to lock
  }
  return null;
}

export function AxisLock() {
  const phone = usePhone();
  useEffect(() => {
    if (!phone) return;
    let box: HTMLElement | null = null, x0 = 0, y0 = 0, picked = false, idle = 0;
    let watch: (() => void) | null = null;   // the glide watcher on the box, while one runs
    const free = () => {
      clearTimeout(idle);
      if (box) { if (watch) box.removeEventListener('scroll', watch); box.style.overflowX = ''; box.style.overflowY = ''; }
      box = null; watch = null;
    };
    const start = (e: TouchEvent) => {
      if (e.touches.length > 1) return;
      free();
      box = bothWays(e.target as Element);
      x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; picked = false;
    };
    const move = (e: TouchEvent) => {
      if (!box || picked) return;
      const dx = Math.abs(e.touches[0].clientX - x0), dy = Math.abs(e.touches[0].clientY - y0);
      if (dx < 6 && dy < 6) return;
      picked = true;
      if (dy >= dx) box.style.overflowX = 'hidden'; else box.style.overflowY = 'hidden';
    };
    // Let go: wait for the glide to stop (no scrolling for 150ms) before both ways are back.
    const end = () => {
      if (!box) return;
      const wait = () => { clearTimeout(idle); idle = window.setTimeout(free, 150); };
      watch = wait;
      box.addEventListener('scroll', wait, { passive: true });
      wait();
    };
    addEventListener('touchstart', start, { passive: true, capture: true });
    addEventListener('touchmove', move, { passive: true, capture: true });
    addEventListener('touchend', end, { capture: true });
    addEventListener('touchcancel', end, { capture: true });
    return () => {
      free();
      removeEventListener('touchstart', start, { capture: true }); removeEventListener('touchmove', move, { capture: true });
      removeEventListener('touchend', end, { capture: true }); removeEventListener('touchcancel', end, { capture: true });
    };
  }, [phone]);
  return null;
}
