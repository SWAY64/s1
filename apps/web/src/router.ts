import { useEffect, useSyncExternalStore } from 'react';

// Tiny hash router: #/pipeline, #/contacts, #/record/<id>. Each client has
// their own address, so reload and back/forward keep your place.
const subscribe = (cb: () => void) => { addEventListener('hashchange', cb); return () => removeEventListener('hashchange', cb); };
const read = () => location.hash.replace(/^#\/?/, '') || 'pipeline';

export function useRoute() {
  const path = useSyncExternalStore(subscribe, read);
  const [page, id] = path.split('/');
  return { page: page || 'pipeline', id };
}
export const go = (path: string) => { location.hash = '#/' + path; };
// Opening an opportunity with its card unfolded on the person's page (only from the Loan Book and a newly made
// lead, Sam; everywhere else cards start folded). Good for the page that opens next, within a few seconds.
let unfold: { id: string; at: number } | null = null;
export const goUnfolded = (recordId: string) => { unfold = { id: recordId, at: Date.now() }; go('record/' + recordId); };
export const opensUnfolded = (recordId: string | undefined) => !!recordId && unfold?.id === recordId && Date.now() - unfold.at < 5000;
export const unfoldUsed = () => { unfold = null; };   // once that page has opened

// Opening something in a new browser tab: the wheel (middle) click, or ⌘/Ctrl-click,
// on anything that has a page of its own. A normal click does what it always did.
export const newTab = (path: string) => { window.open(`${location.origin}${location.pathname}#/${path}`, '_blank', 'noopener'); };
export function opens(path: string, normal: () => void) {
  return {
    onClick: (e: React.MouseEvent) => { if (e.metaKey || e.ctrlKey) { e.preventDefault(); e.stopPropagation(); newTab(path); } else normal(); },
    onAuxClick: (e: React.MouseEvent) => { if (e.button === 1) { e.preventDefault(); e.stopPropagation(); newTab(path); } },
    onMouseDown: (e: React.MouseEvent) => { if (e.button === 1) e.preventDefault(); },   // no auto-scroll cursor on a wheel click
  };
}

// Where you came from inside S1, so a Back button can say where it goes.
// Going back pops the trail; going somewhere new adds to it.
const trail: string[] = [read()];
let swapping = false;
addEventListener('hashchange', () => {
  const now = read();
  if (swapping) { swapping = false; trail[trail.length - 1] = now; return; }
  if (trail.length > 1 && trail[trail.length - 2] === now) trail.pop();
  else if (trail[trail.length - 1] !== now) trail.push(now);
  if (trail.length > 50) trail.shift();
});
// Change the view in place (open or close a person's Fact Find): same place in
// history and in the trail, so Back still goes where you came from.
export const swapTo = (path: string) => { swapping = true; history.replaceState(null, '', '#/' + path); dispatchEvent(new HashChangeEvent('hashchange')); };
export const cameFrom = () => (trail.length > 1 ? trail[trail.length - 2] : null);
export const goBack = (fallback: string) => { if (cameFrom()) history.back(); else go(fallback); };

// The browser tab's title: the contact's name, the stage you're on, or the page.
export const useTitle = (t: string | null | undefined) => { useEffect(() => { if (t) document.title = t; }, [t]); };
