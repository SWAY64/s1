// Save to Contacts: a vCard (.vcf) the Mac or iPhone Contacts app opens as a new card (Sam, 14 Dec 2026).
// First name gets 🏡 after it; Company is who referred them: "Jane - Smith Realty" (their first name, the
// company they work at), else just "Jane", else the person's own company.

export type VPerson = {
  first: string; last: string; mobile?: string | null; phone?: string | null; email?: string | null;
  extra?: { kind: 'email' | 'phone'; value: string }[];
  business?: string | null; position?: string | null; birthday?: string | null;
  suburb?: string | null; state?: string | null; url?: string | null;
};
export type VReferrer = { first: string; business?: string | null } | null;

export const HOME_EMOJI = '🏡';

// Text inside a vCard value: backslash, comma, semicolon and line breaks are escaped.
const v = (s: string) => s.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');

export function vCompany(ref: VReferrer, own?: string | null) {
  const first = ref?.first.trim(), biz = ref?.business?.trim();
  if (first) return biz ? `${first} - ${biz}` : first;
  return own?.trim() || '';
}

// An Australian mobile in both forms, "0412 345 678" and "+61 412 345 678", so it matches calls and
// messages either way (Sam, 15 Dec 2026). Anything that isn't an AU mobile comes back as it was.
export function auMobiles(raw: string): string[] {
  const s = raw.trim(), d = s.replace(/\D/g, '');
  const n = /^04\d{8}$/.test(d) ? d.slice(1) : /^614\d{8}$/.test(d) ? d.slice(2) : '';
  if (!n) return s ? [s] : [];
  const sp = `${n.slice(0, 3)} ${n.slice(3, 6)} ${n.slice(6)}`;
  return [`0${sp}`, `+61 ${sp}`];
}

export function vcard(p: VPerson, ref: VReferrer) {
  const first = [p.first.trim(), HOME_EMOJI].filter(Boolean).join(' ');
  const last = p.last.trim();
  const org = vCompany(ref, p.business);
  const lines = ['BEGIN:VCARD', 'VERSION:3.0', `N:${v(last)};${v(first)};;;`, `FN:${v([first, last].filter(Boolean).join(' '))}`];
  if (org) lines.push(`ORG:${v(org)}`);
  if (p.position?.trim()) lines.push(`TITLE:${v(p.position.trim())}`);
  const seen = new Set<string>();
  const add = (line: string, key: string) => { if (!seen.has(key)) { seen.add(key); lines.push(line); } };
  const digits = (s: string) => s.replace(/[^\d+]/g, '');
  const cell = (m: string) => { for (const n of auMobiles(m)) add(`TEL;TYPE=CELL:${v(n)}`, 't' + digits(n)); };
  if (p.mobile?.trim()) cell(p.mobile);
  if (p.phone?.trim()) add(`TEL;TYPE=VOICE:${v(p.phone.trim())}`, 't' + digits(p.phone));
  if (p.email?.trim()) add(`EMAIL;TYPE=INTERNET:${v(p.email.trim())}`, 'e' + p.email.trim().toLowerCase());
  for (const x of p.extra ?? []) {
    const val = x.value.trim();
    if (!val) continue;
    if (x.kind === 'email') add(`EMAIL;TYPE=INTERNET:${v(val)}`, 'e' + val.toLowerCase());
    else if (auMobiles(val).length > 1) cell(val);
    else add(`TEL;TYPE=VOICE:${v(val)}`, 't' + digits(val));
  }
  if (p.suburb?.trim() || p.state?.trim()) lines.push(`ADR;TYPE=HOME:;;;${v(p.suburb?.trim() ?? '')};${v(p.state?.trim() ?? '')};;Australia`);
  if (p.birthday && /^\d{4}-\d{2}-\d{2}/.test(p.birthday)) lines.push(`BDAY:${p.birthday.slice(0, 10)}`);
  if (p.url) lines.push(`URL:${p.url}`);
  lines.push('END:VCARD');
  return lines.join('\r\n') + '\r\n';
}

// "Belinda Condon.vcf" (nothing a file name can't hold).
export const vcardName = (first: string, last: string) =>
  ([first, last].map((s) => s.trim()).filter(Boolean).join(' ').replace(/[\\/:*?"<>|]/g, '') || 'Contact') + '.vcf';
