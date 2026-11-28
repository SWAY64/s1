import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config, isDev } from '../config.js';
import { poolFor, sql } from './db.js';
import { drizzle } from 'drizzle-orm/node-postgres';
import { registerGoogle, googleEnabled } from './google.js';

// Sessions: a signed, http-only cookie holding the user id and expiry.
// Sign-in is Google (see google.ts). The local dev sign-in exists only in
// development, only from this Mac, and only for the made-up workshop data.
const COOKIE = 's1_session';
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const TTL_MS = SESSION_TTL_MS;
export const STEP_UP_MS = 5 * 60 * 1000; // owner actions need a passkey check within 5 minutes

declare module 'fastify' {
  interface FastifyRequest { user?: { id: string; name: string; email: string; stepUpAt: number } }
}

type Session = { uid: string; exp: number; su: number };

export function setSession(reply: FastifyReply, s: Session) {
  reply.setCookie(COOKIE, JSON.stringify(s), {
    path: '/', httpOnly: true, sameSite: 'strict', secure: !isDev, signed: true, maxAge: TTL_MS / 1000,
  });
}

export async function registerAuth(app: FastifyInstance) {
  const core = drizzle(poolFor('core', config.DATABASE_URL_CORE));

  app.decorateRequest('user', undefined);
  app.addHook('preHandler', async (req) => {
    const raw = req.cookies[COOKIE];
    if (!raw) return;
    const un = req.unsignCookie(raw);
    if (!un.valid || !un.value) return;
    let s: Session;
    try { s = JSON.parse(un.value); } catch { return; }
    if (!s.uid || s.exp < Date.now()) return;
    const r = await core.execute(sql`select id, name, email from core.users where id = ${s.uid} and disabled_at is null`);
    const u = r.rows[0] as { id: string; name: string; email: string } | undefined;
    if (u) req.user = { ...u, stepUpAt: s.su ?? 0 };
  });

  app.post('/api/auth/logout', async (_req, reply) => {
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  // Tells the sign-in screen which buttons to show.
  // preview: this is a copy on Sam's Mac, not the live site (it may load a downloaded copy of the data).
  app.get('/api/auth/options', async () => ({ google: googleEnabled(), dev: isDev && !googleEnabled(), preview: isDev }));

  await registerGoogle(app);

  app.get('/api/auth/me', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'signed_out' });
    return { id: req.user.id, name: req.user.name, email: req.user.email };
  });

  if (isDev) {
    // DEVELOPMENT ONLY. Signs in as the local test user. Refuses unless the
    // request comes from this Mac. Not registered at all in production.
    app.post('/api/dev/login', async (req, reply) => {
      if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.ip)) return reply.code(403).send({ error: 'local_only' });
      const r = await core.execute(sql`
        insert into core.users (email, name) values ('dev@s1.local', 'Sam (dev)')
        on conflict (email) do update set name = excluded.name returning id`);
      const id = (r.rows[0] as { id: string }).id;
      setSession(reply, { uid: id, exp: Date.now() + TTL_MS, su: Date.now() });
      return { ok: true };
    });
  }
}

// Route guard: signed in.
export async function requireUser(req: FastifyRequest, reply: FastifyReply) {
  if (!req.user) return reply.code(401).send({ error: 'signed_out' });
}

// Route guard for owner-level actions (exports, settings, users, deletes):
// needs a fresh passkey check, because one Google login covers everything in the beta.
export async function requireStepUp(req: FastifyRequest, reply: FastifyReply) {
  if (!req.user) return reply.code(401).send({ error: 'signed_out' });
  if (Date.now() - req.user.stepUpAt > STEP_UP_MS) return reply.code(403).send({ error: 'step_up_required' });
}
