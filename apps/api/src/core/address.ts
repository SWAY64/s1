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
export type AddressOption = { label: string; main: string; sub: string };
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

export async function registerAddress(app: FastifyInstance) {
  app.post('/api/address', { preHandler: requireUser, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { q } = z.object({ q: z.string().trim().min(3).max(200) }).strict().parse(req.body);
    const p = parse(q);
    const text = p.num ? `${p.num} ${p.rest}` : p.rest;
    const url = 'https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/suggest?f=json&countryCode=AUS&category=Address&maxSuggestions=8&text=' + encodeURIComponent(text);
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
      const d = (await r.json()) as { suggestions?: { text?: string }[] };
      return { options: shape((d.suggestions ?? []).map((s) => String(s.text ?? '')), p) };
    } catch {
      return reply.code(503).send({ error: 'address_lookup_unavailable' });   // the page lets you keep what you typed
    }
  });
}
