// What a contact is, as badges. Two ladders, so one person can be on both:
//  - As a client, set by their opportunities: Contact → Lead → Deal → Client.
//  - As a partner, set by hand: Business Contact → Target Partner → Referral Partner (S1 sets this the first
//    time they're "Referred by") → JV Referral Partner (companies). One at most.
// Tags beside them: Network (good business people outside the industry) and Service (someone clients are sent to).
export const PARTNER = ['Business', 'Target', 'Referrer', 'JV'] as const;
const NAMES: Record<string, string> = { Business: 'Business Contact', Target: 'Target Partner', Referrer: 'Referral Partner', JV: 'JV Referral Partner' };
export const badgeName = (b: string) => NAMES[b] ?? b;
export const partnerOf = (badges: string[]) => badges.find((b) => (PARTNER as readonly string[]).includes(b)) ?? '';
// The partner stages a contact can be given (JV only for companies).
export const partnerChoices = (company: boolean) => PARTNER.filter((b) => company || b !== 'JV');
export const PARTNER_HELP: Record<string, string> = {
  '': 'Someone you know. As a client they become a Lead, then a Deal, then a Client through their opportunities.',
  Business: 'Someone you know through business',
  Target: 'A business person you’d like to refer to you (the goal: a Joint Venture)',
  Referrer: 'Refers to you. S1 sets this the first time they’re “Referred by” on an opportunity.',
  JV: 'A Joint Venture partnership with the company; its people show it through the company',
};
