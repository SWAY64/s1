import { useSyncExternalStore } from 'react';

// Preview only (the Fact Find mock): people "linked" or "created" in the mock show in
// the contact's Connections card, marked as not saved. Nothing is stored anywhere;
// it's cleared when you leave the contact or refresh.
// group: which Connections list (rel, pro), or 'co' for the Company card.
export type MockLink = { name: string; label: string; group: 'rel' | 'pro' | 'co' };
let links: Record<string, MockLink[]> = {};
const subs = new Set<() => void>();
const tell = () => subs.forEach((f) => f());

export function addMockLink(contactId: string, link: MockLink) {
  const cur = (links[contactId] ?? []).filter((x) => x.name.toLowerCase() !== link.name.toLowerCase());
  links = { ...links, [contactId]: [...cur, link] };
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
const empty: MockLink[] = [];
export function useMockLinks(contactId: string): MockLink[] {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => links[contactId] ?? empty);
}
