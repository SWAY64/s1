// What a contact is, as badges.
//  - Stage, as a client, set by their opportunities: Lead → Deal → Client. Never picked.
//  - Contact Type, picked (any that apply; none = a plain contact):
//      Personal (friends, family), Industry (property and finance people; stored as Business), Network (other good
//      business people), Service (someone clients are sent to), and one step at most on the partner ladder:
//      Target Partner → Referral Partner (they're paid for referrals) → JV Partner (companies).
//    A referrer who isn't paid stays as they are: their Referrals card shows who they've sent.
export const PARTNER = ['Target', 'Referrer', 'JV'] as const;
const NAMES: Record<string, string> = { Business: 'Industry', Target: 'Target Partner', Referrer: 'Referral Partner', JV: 'JV Partner' };
export const badgeName = (b: string) => NAMES[b] ?? b;
export const partnerOf = (badges: string[]) => badges.find((b) => (PARTNER as readonly string[]).includes(b)) ?? '';
// The partner stages a contact can be given (JV only for companies).
export const partnerChoices = (company: boolean) => PARTNER.filter((b) => company || b !== 'JV');
// Contact Type chips, in order (Personal only for people, JV only for companies).
export const TYPE_CHIPS = (company: boolean) => [...(company ? [] : ['Personal']), 'Business', 'Network', 'Service', ...partnerChoices(company)];
export const TYPE_HELP: Record<string, string> = {
  Personal: 'Friends and family',
  Business: 'In property or finance: agents, conveyancers, builders, valuers…',
  Network: 'Other good business people to know',
  Service: 'Someone you send clients to',
  Target: 'Someone you’d like as a paid Referral Partner',
  Referrer: 'Paid for the clients they refer (shows Referral fee and In EFFI)',
  JV: 'A Joint Venture partnership with the company',
};
// Badges shown in order: stage first, then Contact Type.
const ORDER = ['Lead', 'Deal', 'Client', 'Personal', 'Business', 'Network', 'Service', 'Target', 'Referrer', 'JV'];
export const inOrder = (badges: string[]) => [...badges].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
// Industries that make someone Industry (involved in property deals), for suggesting the chip.
export const PROPERTY_INDUSTRIES = new Set(['Real Estate', 'Property', 'Finance', 'Legal', 'Building & Trades']);
