import { useSyncExternalStore } from 'react';
import type { AddKind } from './components/TopActions';

// Which "Create new" panel is open, and anything it should start with
// (e.g. "New lead" for the person whose page you're on). Any page can open one.
export type Preset = { draft?: string; person?: { id: string; name: string; recs?: { id: string; where: string }[] } };
type State = { kind: AddKind | null; preset?: Preset; n: number };
let state: State = { kind: null, n: 0 };
const subs = new Set<() => void>();
export const startCreate = (kind: AddKind | null, preset?: Preset) => { state = { kind, preset, n: state.n + 1 }; subs.forEach((f) => f()); };
export const useCreate = () => useSyncExternalStore((cb) => { subs.add(cb); return () => { subs.delete(cb); }; }, () => state);
