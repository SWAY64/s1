import { useLayoutEffect, useState } from 'react';

// Remembering where you were in each module, for this browser tab
// (sessionStorage): close the tab or refresh and it starts fresh.
const get = <T,>(key: string): T | undefined => { try { const v = sessionStorage.getItem(key); return v === null ? undefined : JSON.parse(v); } catch { return undefined; } };
const put = (key: string, v: unknown) => { try { sessionStorage.setItem(key, JSON.stringify(v)); } catch { /* private window: fine */ } };

// useState that survives going to another module and back.
export function usePlace<T>(key: string, initial: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => get<T>(key) ?? initial);
  return [v, (n: T) => { put(key, n); setV(n); }];
}

// The page's own scroll position, kept per page and put back on return.
// Content may still be loading, so it keeps trying for a second until the page is tall enough.
export function useViewScroll(el: React.RefObject<HTMLElement | null>, page: string) {
  // Layout effect: the old page's listener must be gone before the browser reports the scroll
  // that the shorter new page causes, or that would overwrite the old page's position.
  useLayoutEffect(() => {
    const node = el.current;
    if (!node) return;
    const key = `s1.scroll.${page}`;
    const want = get<number>(key) ?? 0;
    let tries = 0, frame = 0;
    const restore = () => {
      if (node.scrollHeight - node.clientHeight >= want || tries++ > 60) { node.scrollTop = want; return; }
      frame = requestAnimationFrame(restore);
    };
    node.scrollTop = 0;
    if (want) frame = requestAnimationFrame(restore);
    const save = () => put(key, node.scrollTop);
    node.addEventListener('scroll', save, { passive: true });
    return () => { cancelAnimationFrame(frame); node.removeEventListener('scroll', save); };
  }, [el, page]);
}
