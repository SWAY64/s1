import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from './auth.js';

// Address confirmation: as you type, real Australian addresses to pick from.
// Uses Esri's free ArcGIS "suggest" (as the website's property report does).
// The lookup runs here, not in the browser, so Esri sees only the words typed:
// not who is searching or from where. Nothing is stored or logged here, and the
// address travels in the request body, so it never shows in the server's request log.
const STATES: Record<string, string> = {
  Victoria: 'VIC', 'New South Wales': 'NSW', Queensland: 'QLD', 'South Australia': 'SA', 'Western Australia': 'WA',
  Tasmania: 'TAS', 'Northern Territory': 'NT', 'Australian Capital Territory': 'ACT',
};
// place: for a suburb (which comes without a postcode), Esri's own words and key, so its postcode can be found once it's picked.
export type AddressOption = { label: string; main: string; sub: string; place?: string; key?: string };
type Parsed = { unit: string; num: string; rest: string };

// "3/10 Smith St" → unit 3, number 10. Esri returns the building number only, so units are put back from what was typed.
export function parse(q: string): Parsed {
  const t = q.trim().replace(/\s+/g, ' ');
  let m = t.match(/^(?:(?:unit|u|apt|apartment|flat|shop|suite)\s*)?(\d+[a-z]?)\s*\/\s*(\d+[a-z]?)[\s,]+(.+)$/i);
  if (m) return { unit: m[1], num: m[2], rest: m[3] };
  m = t.match(/^(?:unit|u|apt|apartment|flat|shop|suite)\s*(\d+[a-z]?)[\s,]+(\d+[a-z]?)[\s,]+(.+)$/i);
  if (m) return { unit: m[1], num: m[2], rest: m[3] };
  m = t.match(/^((?:lot\s*)?\d+[a-z]?(?:\s*-\s*\d+[a-z]?)?)[\s,]+(.+)$/i);
  if (m) return { unit: '', num: m[1], rest: m[2] };
  return { unit: '', num: '', rest: t };
}
function withNumber(main: string, p: Parsed): string | null {
  if (!p.num) return main;
  const prefix = p.unit ? `${p.unit}/${p.num}` : p.num;
  if (!/^\d/.test(main) && !/^lot\b/i.test(main)) return `${prefix} ${main}`;
  if (main.toLowerCase().startsWith(p.num.toLowerCase() + ' ')) return p.unit ? `${p.unit}/${main}` : main;
  return null;   // a different house number from the one typed
}
// Esri's "10 Smith St, Richmond, Victoria, 3121, AUS" → main "10 Smith St", sub "Richmond VIC 3121".
export function shape(texts: string[], p: Parsed): AddressOption[] {
  const out: AddressOption[] = [];
  const seen = new Set<string>();
  for (const text of texts) {
    const parts = text.split(',').map((x) => x.trim()).filter(Boolean);
    if (parts[parts.length - 1] === 'AUS') parts.pop();
    if (parts.length < 2) continue;
    const pc = parts.find((x) => /^\d{4}$/.test(x)) ?? '';
    const st = parts.find((x) => STATES[x]) ?? '';
    const suburb = parts[1] !== st && parts[1] !== pc ? parts[1] : '';
    const main = withNumber(parts[0], p);
    if (!main) continue;
    const sub = [suburb, [STATES[st] ?? st, pc].filter(Boolean).join(' ')].filter(Boolean).join(' ');
    const label = sub ? `${main}, ${sub}` : main;
    if (seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    out.push({ label, main, sub });
  }
  return out.slice(0, 6);
}

// Suburbs and postcodes (for where they're looking, before they've found a place):
// "Newtown, Geelong, Victoria, AUS" → "Newtown VIC" (Geelong shown beside it in the list, to tell Newtowns apart);
// "2204, Marrickville, Sydney, New South Wales, AUS" → "Marrickville NSW 2204"; "2204, Sydney, …" → "2204 NSW".
export function shapeAreas(texts: string[], keys: string[] = []): AddressOption[] {
  const out: AddressOption[] = [];
  const seen = new Set<string>();
  for (const [i, text] of texts.entries()) {
    const parts = text.split(',').map((x) => x.trim()).filter(Boolean);
    if (parts[parts.length - 1] === 'AUS') parts.pop();
    const stName = parts.find((x) => STATES[x]);
    if (!stName || parts.length < 2) continue;
    const st = STATES[stName];
    const rest = parts.filter((x) => x !== stName);
    let main: string, label: string, sub: string;
    if (/^\d{4}$/.test(rest[0])) {
      const pc = rest[0], suburb = rest.length > 2 ? rest[1] : '';
      main = suburb ? `${suburb} ${st} ${pc}` : `${pc} ${st}`;
      label = main;
      sub = suburb ? 'Postcode' : rest[1] ? `Postcode, ${rest[1]}` : 'Postcode';
    } else {
      main = `${rest[0]} ${st}`;
      label = main;
      sub = rest[1] ? `${rest[1]} ${st}` : 'Suburb';
    }
    if (seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    const suburb = !/^\d{4}$/.test(rest[0]);
    out.push({ label, main, sub, ...(suburb ? { place: parts.join(', '), ...(keys[i] ? { key: keys[i] } : {}) } : {}) });
  }
  return out.slice(0, 6);
}

// A suburb's postcode: Esri gives the suburb's point, and the address at that point has the postcode.
const ESRI = 'https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer';
export async function postcodeOf(place: string, key?: string): Promise<string> {
  const find = `${ESRI}/findAddressCandidates?f=json&countryCode=AUS&maxLocations=1&SingleLine=${encodeURIComponent(place)}${key ? '&magicKey=' + encodeURIComponent(key) : ''}`;
  const c = (await (await fetch(find, { signal: AbortSignal.timeout(4000) })).json()) as { candidates?: { location?: { x: number; y: number } }[] };
  const at = c.candidates?.[0]?.location;
  if (!at) return '';
  const rev = `${ESRI}/reverseGeocode?f=json&location=${at.x},${at.y}`;
  const a = (await (await fetch(rev, { signal: AbortSignal.timeout(4000) })).json()) as { address?: { Postal?: string } };
  const pc = String(a.address?.Postal ?? '');
  return /^\d{4}$/.test(pc) ? pc : '';
}

export async function registerAddress(app: FastifyInstance) {
  app.post('/api/address', { preHandler: requireUser, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    // areas: suburbs and postcodes instead of street addresses.
    const { q, areas } = z.object({ q: z.string().trim().min(3).max(200), areas: z.boolean().optional() }).strict().parse(req.body);
    const p = parse(q);
    const text = areas ? q : p.num ? `${p.num} ${p.rest}` : p.rest;
    const url = 'https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/suggest?f=json&countryCode=AUS&category='
      + (areas ? 'Postal,Populated%20Place' : 'Address') + '&maxSuggestions=8&text=' + encodeURIComponent(text);
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
      const d = (await r.json()) as { suggestions?: { text?: string; magicKey?: string }[] };
      const texts = (d.suggestions ?? []).map((s) => String(s.text ?? ''));
      return { options: areas ? shapeAreas(texts, (d.suggestions ?? []).map((s) => String(s.magicKey ?? ''))) : shape(texts, p) };
    } catch {
      return reply.code(503).send({ error: 'address_lookup_unavailable' });   // the page lets you keep what you typed
    }
  });
  // A picked suburb's postcode ('' when Esri can't say; the page keeps the suburb and state).
  app.post('/api/address/postcode', { preHandler: requireUser, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { place, key } = z.object({ place: z.string().trim().min(3).max(200), key: z.string().max(1000).optional() }).strict().parse(req.body);
    try { return { postcode: await postcodeOf(place, key) }; }
    catch { return reply.code(503).send({ error: 'address_lookup_unavailable' }); }
  });
}
