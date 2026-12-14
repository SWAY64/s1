import { useLayoutEffect, type DependencyList, type RefObject } from 'react';

// Pop-ups stay inside the Fact Find (Sam, 15 Dec: Work Out Base Pay opened half outside it, cut off). On opening, a
// pop-up is moved sideways just enough to sit inside the panel it belongs to (the Fact Find's scrolling panel, else
// the Fact Find, else the screen), 8px clear of its edges; with `flip`, it opens upwards (class "up") when it would run
// past the panel's bottom and there's more room above. Measured again when the window is resized.
export function useKeepInside(ref: RefObject<HTMLElement | null>, deps: DependencyList, opts: { within?: () => Element | null; flip?: boolean } = {}) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      el.style.removeProperty('translate');
      if (opts.flip) el.classList.remove('up');
      const host = opts.within?.() ?? el;
      const panel = host.closest('.pf-ff') ?? host.closest('.ffm');
      const pr = panel?.getBoundingClientRect();
      const b = pr && pr.width > 40 && pr.height > 40 ? pr : new DOMRect(0, 0, innerWidth, innerHeight);   // a panel not laid out yet: the screen
      const lo = Math.max(b.left, 0) + 8, hi = Math.min(b.right, innerWidth) - 8;
      const top = Math.max(b.top, 0) + 8, bottom = Math.min(b.bottom, innerHeight) - 8;
      let r = el.getBoundingClientRect();
      if (opts.flip && r.bottom > bottom) {
        const below = bottom - r.top;
        el.classList.add('up');
        const u = el.getBoundingClientRect();
        if (u.top < top && u.bottom - top < below) el.classList.remove('up');   // less room above: stays below
        r = el.getBoundingClientRect();
      }
      const dx = r.left < lo ? lo - r.left : r.right > hi ? Math.max(lo - r.left, hi - r.right) : 0;
      if (Math.abs(dx) > 0.5) el.style.translate = `${Math.round(dx)}px 0`;
    };
    fit();
    addEventListener('resize', fit);
    return () => removeEventListener('resize', fit);
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
}
