import type { FastifyInstance } from 'fastify';
import { promises as dns } from 'node:dns';
import { z } from 'zod';
import { requireUser } from './auth.js';

// Can this email domain receive mail? (Sam, 13 Dec.) Asks the internet's address book (DNS) for the domain's mail
// server. Only the part after the @ is asked about, never the whole address, and it goes in the request body so it
// never shows in the request log. Nothing is stored.
// yes: it has a mail server; no: the domain doesn't exist or says it takes no mail; null: couldn't tell (say nothing).
export type MailDomain = 'yes' | 'no' | null;
export const domainOk = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const seen = new Map<string, { at: number; ok: MailDomain }>();

export async function mailDomain(d: string, look: Pick<typeof dns, 'resolveMx' | 'resolve4'> = dns): Promise<MailDomain> {
  const gone = (e: unknown) => ['ENOTFOUND', 'ENODATA'].includes((e as { code?: string }).code ?? '');
  try {
    const mx = await look.resolveMx(d);
    return mx.some((m) => m.exchange && m.exchange !== '.') ? 'yes' : 'no';   // "." = says it takes no mail
  } catch (e) {
    if (!gone(e)) return null;
  }
  try { return (await look.resolve4(d)).length ? 'yes' : 'no'; }   // no mail server listed: mail goes to the site itself
  catch (e) { return gone(e) ? 'no' : null; }
}

export async function registerMailDomain(app: FastifyInstance) {
  app.post('/api/mail-domain', { preHandler: requireUser, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    const { d } = z.object({ d: z.string().trim().toLowerCase().max(253).regex(domainOk) }).strict().parse(req.body);
    const hit = seen.get(d);
    if (hit && Date.now() - hit.at < 6 * 3600_000) return { ok: hit.ok };
    const timeout = new Promise<MailDomain>((r) => setTimeout(() => r(null), 3000));
    const ok = await Promise.race([mailDomain(d), timeout]);
    if (ok) { if (seen.size > 2000) seen.clear(); seen.set(d, { at: Date.now(), ok }); }
    return { ok };
  });
}
