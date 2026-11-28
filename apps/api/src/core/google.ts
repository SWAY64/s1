import type { FastifyInstance, FastifyReply } from 'fastify';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { config, isDev } from '../config.js';
import { poolFor, sql } from './db.js';
import { setSession, SESSION_TTL_MS, STEP_UP_MS } from './auth.js';

// "Sign in with Google" (OpenID Connect, authorisation code flow with PKCE).
// Protections:
//  - state + PKCE + nonce, kept in a short-lived signed cookie, stop forged or replayed sign-ins
//  - the ID token comes straight from Google's token endpoint over TLS, and its
//    issuer, audience, expiry and nonce are all checked
//  - only verified emails on ALLOWED_EMAILS get in, whatever Google says
//  - step-up ("check it's you"): owner actions send you through Google again.
//    You pick your account there, and Google confirms it to S1 afresh. Google
//    doesn't tell an ordinary app when you last typed a password or used a
//    passkey, so that part can't be demanded here; if it ever is sent, it is checked.
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const FLOW_COOKIE = 's1_oauth';
const FLOW_PATH = '/api/auth/google';

const b64url = (b: Buffer) => b.toString('base64url');
const sha256 = (s: string) => createHash('sha256').update(s).digest();
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export const googleEnabled = () => Boolean(config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET && config.ALLOWED_EMAILS.length);
const redirectUri = () => `${config.WEB_ORIGIN}${FLOW_PATH}/callback`;

type Flow = { state: string; verifier: string; nonce: string; stepUp: boolean; next?: 'backup'; exp: number };

function fail(reply: FastifyReply, reason: string) {
  reply.clearCookie(FLOW_COOKIE, { path: FLOW_PATH });
  // Back to the app with a short reason; nothing sensitive in the address.
  return reply.code(303).redirect(`${config.WEB_ORIGIN}/?signin=${encodeURIComponent(reason)}`);
}

export async function registerGoogle(app: FastifyInstance) {
  if (!googleEnabled()) {
    app.log.warn('Google sign-in is off: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET or ALLOWED_EMAILS missing');
    return;
  }
  const core = drizzle(poolFor('core', config.DATABASE_URL_CORE));

  app.get(FLOW_PATH, { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const stepUp = (req.query as Record<string, string>).stepup === '1';
    // After a passkey check, go back to where it was asked for. Only places on this short list.
    const next = (req.query as Record<string, string>).next === 'backup' ? 'backup' : undefined;
    const flow: Flow = { state: b64url(randomBytes(24)), verifier: b64url(randomBytes(48)), nonce: b64url(randomBytes(24)), stepUp, next, exp: Date.now() + 10 * 60_000 };
    // SameSite=Lax: Google sends you back with a top-level navigation, which Strict would block.
    reply.setCookie(FLOW_COOKIE, JSON.stringify(flow), { path: FLOW_PATH, httpOnly: true, sameSite: 'lax', secure: !isDev, signed: true, maxAge: 600 });
    const p = new URLSearchParams({
      client_id: config.GOOGLE_CLIENT_ID!,
      redirect_uri: redirectUri(),
      response_type: 'code',
      scope: 'openid email profile',
      state: flow.state,
      nonce: flow.nonce,
      code_challenge: b64url(sha256(flow.verifier)),
      code_challenge_method: 'S256',
      prompt: 'select_account',   // always ask which account: an explicit choice, never a silent pass-through
    });
    return reply.redirect(`${AUTH_URL}?${p}`);
  });

  app.get(`${FLOW_PATH}/callback`, { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    if (q.error) return fail(reply, 'cancelled');

    const raw = req.cookies[FLOW_COOKIE];
    const un = raw ? req.unsignCookie(raw) : null;
    if (!un?.valid || !un.value) return fail(reply, 'expired');
    let flow: Flow;
    try { flow = JSON.parse(un.value); } catch { return fail(reply, 'expired'); }
    reply.clearCookie(FLOW_COOKIE, { path: FLOW_PATH }); // one use only
    if (flow.exp < Date.now() || !q.state || !q.code || !same(q.state, flow.state)) return fail(reply, 'expired');

    // Swap the one-time code for tokens, directly with Google over TLS.
    let tokens: { id_token?: string };
    try {
      const res = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code: q.code, client_id: config.GOOGLE_CLIENT_ID!, client_secret: config.GOOGLE_CLIENT_SECRET!,
          redirect_uri: redirectUri(), grant_type: 'authorization_code', code_verifier: flow.verifier,
        }),
      });
      if (!res.ok) return fail(reply, 'google_error');
      tokens = await res.json();
    } catch { return fail(reply, 'google_error'); }

    const claims = decodeIdToken(tokens.id_token);
    const now = Math.floor(Date.now() / 1000);
    if (!claims
      || !ISSUERS.includes(claims.iss)
      || claims.aud !== config.GOOGLE_CLIENT_ID
      || typeof claims.exp !== 'number' || claims.exp < now
      || claims.nonce !== flow.nonce) return fail(reply, 'invalid');
    const email = String(claims.email ?? '').toLowerCase();
    if (claims.email_verified !== true || !config.ALLOWED_EMAILS.includes(email)) {
      req.log.warn({ reason: 'email_not_allowed' }, 'sign-in refused');
      return fail(reply, 'not_allowed');
    }
    // The "check it's you" step. Google does not tell an ordinary app WHEN the
    // person last proved who they are (the auth_time claim is an opt-in extra),
    // so the check that can always be made is this one: Google has just now
    // confirmed, in this browser, the allowed account. If Google does send
    // auth_time, it must be recent as well.
    if (flow.stepUp && typeof claims.auth_time === 'number' && now - claims.auth_time > STEP_UP_MS / 1000) return fail(reply, 'stepup_failed');

    const r = await core.execute(sql`
      insert into core.users (email, name) values (${email}, ${String(claims.name ?? email)})
      on conflict (email) do update set name = excluded.name
      returning id, disabled_at`);
    const user = r.rows[0] as { id: string; disabled_at: string | null };
    if (user.disabled_at) return fail(reply, 'not_allowed');

    // When the 5-minute window for owner actions starts: now, for a check that was asked for.
    const authAt = flow.stepUp || typeof claims.auth_time !== 'number' ? Date.now() : claims.auth_time * 1000;
    setSession(reply, { uid: user.id, exp: Date.now() + SESSION_TTL_MS, su: authAt });
    await core.execute(sql`insert into core.audit_log (user_id, module, action, ip, detail)
      values (${user.id}, 'core', ${flow.stepUp ? 'step_up' : 'sign_in'}, ${req.ip}, ${JSON.stringify({ method: 'google' })}::jsonb)`);
    return reply.redirect(`${config.WEB_ORIGIN}/${flow.next === 'backup' ? '#/import/backup' : ''}`);
  });
}

// The ID token arrived directly from Google's token endpoint over TLS, which
// OpenID Connect allows in place of checking the signature (Core 1.0, 3.1.3.7).
// The claims are still checked above.
function decodeIdToken(t?: string): Record<string, any> | null {
  if (!t) return null;
  const parts = t.split('.');
  if (parts.length !== 3) return null;
  try { return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return null; }
}
