import { useEffect, useRef, useState } from 'react';
import { ApiError } from './api';

// Auto-save for the "Create new" panels. The rules:
//  1. Everything typed is kept as a draft on this device straight away, so
//     nothing is lost by closing the panel, changing module or refreshing.
//  2. As soon as the minimum is there, it becomes a real record and every
//     further change saves into it as you type (like editing anywhere else).
//       Lead: a first name plus a last name, mobile or email (or someone
//         already in S1). A first name alone saves only when Done is pressed,
//         so a half-typed name can't be saved and turn out to be a duplicate.
//       Contact: a first name plus a last name, mobile, email or company.
//       Company: the company name plus a phone, email or category.
//       (Done saves with just the name.)
//     If it matches someone already in S1, nothing is saved until you choose:
//     Merge into them, or "No, this is someone new". Discard throws it away.
//       Call / Note: a client chosen, and some text.
//  3. Below the minimum it stays a draft on this device only. Reopening that
//     kind from the + menu picks it up again; Discard throws it away.
export type Status = { state: 'draft' | 'saving' | 'saved' | 'error'; at?: Date; why?: string };
const KEY = (kind: string) => `s1.draft.${kind}`;
export const hasDraft = (kind: string) => { try { return !!localStorage.getItem(KEY(kind)); } catch { return false; } };

export function useDraft<F extends object, I extends object>(kind: string, init: F) {
  const [state] = useState(() => { try { return JSON.parse(localStorage.getItem(KEY(kind)) ?? 'null') as { f: F; ids: I | null } | null; } catch { return null; } });
  const [f, setF] = useState<F>(state?.f ?? init);
  const [ids, setIds] = useState<I | null>(state?.ids ?? null);
  const empty = JSON.stringify(f) === JSON.stringify(init);
  useEffect(() => {
    try { if (empty && !ids) localStorage.removeItem(KEY(kind)); else localStorage.setItem(KEY(kind), JSON.stringify({ f, ids })); } catch { /* fine */ }
  }, [f, ids]); // eslint-disable-line react-hooks/exhaustive-deps
  const clear = () => { try { localStorage.removeItem(KEY(kind)); } catch { /* fine */ } };
  return { f, setF, ids, setIds, clear, resumed: !!state, empty };
}

// Runs `save` shortly after the fields stop changing; one save at a time; a
// change made during a save is saved straight after.
export function useAutoSave(deps: unknown[], save: () => Promise<'draft' | 'saved' | void>) {
  const [status, setStatus] = useState<Status>({ state: 'draft' });
  const busy = useRef(false), again = useRef(false), first = useRef(true);
  const run = async () => {
    if (busy.current) { again.current = true; return; }
    busy.current = true;
    try {
      setStatus((s) => (s.state === 'draft' ? s : { state: 'saving' }));
      const r = await save();
      setStatus(r === 'draft' ? { state: 'draft' } : { state: 'saved', at: new Date() });
    } catch (e) {
      setStatus({ state: 'error', why: e instanceof ApiError && e.status === 400 ? 'Check the email address: it doesn’t look right.' : 'Couldn’t save. Check your connection; it will try again.' });
      if (!(e instanceof ApiError && e.status === 400)) setTimeout(() => void run(), 5000);   // a typo waits for the next change; a lost connection retries
    } finally {
      busy.current = false;
      if (again.current) { again.current = false; void run(); }
    }
  };
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const t = setTimeout(() => void run(), 700);
    return () => clearTimeout(t);
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return { status, setStatus, flush: run };
}

export const clock = (d: Date) => d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }).replace(' ', '').toLowerCase();
export const looksLikeEmail = (s: string) => !s.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());
