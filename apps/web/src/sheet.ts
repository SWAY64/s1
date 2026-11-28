import { useSyncExternalStore } from 'react';
import { go } from './router';

// Opening a person goes to their contact page (Sam, 28 Nov: names open the
// real page, not the side panel). Browser Back returns to where you were.
// The side panel below is kept, unused, in case it's wanted again.
let stack: string[] = [];
const subs = new Set<() => void>();
const set = (next: string[]) => { stack = next; subs.forEach((f) => f()); };

export const openContact = (id: string) => { if (stack.length) set([]); go('contact/' + id); };
export const peekContact = (id: string) => { if (stack[stack.length - 1] !== id) set([...stack, id]); };
export const sheetBack = () => set(stack.slice(0, -1));
export const closeSheet = () => { if (stack.length) set([]); };
export const useSheet = () => useSyncExternalStore((cb) => { subs.add(cb); return () => { subs.delete(cb); }; }, () => stack);
