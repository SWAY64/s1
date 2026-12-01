import { useSyncExternalStore } from 'react';

// Preview only (the Fact Find mock): people "linked" or "created" in the mock show in
// the contact's Connections card, marked as not saved. Nothing is stored anywhere;
// it's cleared when you leave the contact or refresh.
// group: which Connections list (rel, pro), or 'co' for the Company card.
// note: a line under their name (a spouse's employer, say).
export type MockLink = { name: string; label: string; group: 'rel' | 'pro' | 'co'; note?: string };
let links: Record<string, MockLink[]> = {};
const subs = new Set<() => void>();
const tell = () => subs.forEach((f) => f());

export function addMockLink(contactId: string, link: MockLink) {
  const cur = (links[contactId] ?? []).filter((x) => x.name.toLowerCase() !== link.name.toLowerCase());
  links = { ...links, [contactId]: [...cur, link] };
  tell();
}
export function noteMockLink(contactId: string, name: string, note: string | undefined) {
  const cur = links[contactId] ?? [];
  if (!cur.some((x) => x.name.toLowerCase() === name.toLowerCase())) return;
  links = { ...links, [contactId]: cur.map((x) => (x.name.toLowerCase() === name.toLowerCase() ? { ...x, note } : x)) };
  tell();
}
export function dropMockLink(contactId: string, name: string) {
  links = { ...links, [contactId]: (links[contactId] ?? []).filter((x) => x.name.toLowerCase() !== name.toLowerCase()) };
  tell();
}
export function clearMockLinks(contactId: string) {
  if (!links[contactId]) return;
  const { [contactId]: _, ...rest } = links;
  links = rest;
  tell();
}
// A contact's page holds its previews while open; they're cleared once you've really left
// (checked a moment later, so the dev build's mount-twice check doesn't wipe them on opening).
const open: Record<string, number> = {};
export function holdMockLinks(contactId: string) {
  open[contactId] = (open[contactId] ?? 0) + 1;
  return () => {
    open[contactId] -= 1;
    setTimeout(() => { if (!open[contactId]) clearMockLinks(contactId); }, 0);
  };
}
const empty: MockLink[] = [];
export function useMockLinks(contactId: string): MockLink[] {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => links[contactId] ?? empty);
}
