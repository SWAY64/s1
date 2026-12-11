// Australian mobiles always read 4-3-3 ("0400 111 222"), as the server saves them. Only a plain 04 / 05 number of
// 10 digits is touched; anything else (+61…, a landline) is kept as typed.
export function spaceMobile(t: string): string {
  const d = t.replace(/\s/g, '');
  return /^[\s\d]+$/.test(t) && /^0[45]\d{8}$/.test(d) ? `${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7)}` : t;
}
