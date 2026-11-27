import { useSyncExternalStore } from 'react';

// The contact panel: slides in over whatever you're doing, so opening a
// person never takes you away from your place. Opening another person from
// inside it stacks, with a Back arrow.
let stack: string[] = [];
const subs = new Set<() => void>();
const set = (next: string[]) => { stack = next; subs.forEach((f) => f()); };

export const openContact = (id: string) => { if (stack[stack.length - 1] !== id) set([...stack, id]); };
export const sheetBack = () => set(stack.slice(0, -1));
export const closeSheet = () => { if (stack.length) set([]); };
export const useSheet = () => useSyncExternalStore((cb) => { subs.add(cb); return () => { subs.delete(cb); }; }, () => stack);
