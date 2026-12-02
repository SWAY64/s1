import type { Rec } from './api';

// A person's latest opportunity: one of their own first, then one they're co-applying on.
export const latestFor = (recs: Rec[] | undefined, id: string) =>
  [...(recs ?? [])].sort((x, y) => Number(y.contact_id === id) - Number(x.contact_id === id) || +new Date(y.received_on) - +new Date(x.received_on))[0];
