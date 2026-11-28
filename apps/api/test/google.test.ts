import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';
import { config } from '../src/config.js';
import { googleEnabled } from '../src/core/google.js';

// Attacks on "Sign in with Google". Google's token endpoint is replaced with a
// fake reply, so nothing here talks to Google.
let app: FastifyInstance;
const realFetch = globalThis.fetch;
const fakeJwt = (claims: Record<string, unknown>) =>
  ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.');

function googleReplies(claims: Record<string, unknown>) {
  globalThis.fetch = vi.fn(async (url: any, init?: any) => {
    if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ id_token: fakeJwt(claims) }), { status: 200 });
    }
    return realFetch(url, init);
  }) as typeof fetch;
}

async function start(stepUp = false, next = '') {
  const r = await app.inject({ url: `/api/auth/google${stepUp ? '?stepup=1' : ''}${next ? `&next=${next}` : ''}` });
  expect(r.statusCode).toBe(302);
  const to = new URL(String(r.headers.location));
  expect(to.origin).toBe('https://accounts.google.com');
  expect(to.searchParams.get('code_challenge_method')).toBe('S256');
  const cookie = String(r.headers['set-cookie']).split(';')[0];
  return { state: to.searchParams.get('state')!, nonce: to.searchParams.get('nonce')!, cookie };
}

const goodClaims = (nonce: string, extra: Record<string, unknown> = {}) => ({
  iss: 'https://accounts.google.com', aud: config.GOOGLE_CLIENT_ID, exp: Math.floor(Date.now() / 1000) + 300,
  nonce, email: config.ALLOWED_EMAILS[0], email_verified: true, name: 'Test', ...extra,   // like the real thing: no auth_time
});

async function finish(f: { state: string; cookie: string }, state = f.state) {
  const r = await app.inject({ url: `/api/auth/google/callback?state=${encodeURIComponent(state)}&code=abc`, headers: { cookie: f.cookie } });
  const set = [r.headers['set-cookie'] ?? []].flat().map(String);
  return { location: String(r.headers.location ?? ''), session: /s1_session=[^;]{20,}/.test(set.join(';')), cookie: set.find((c) => c.startsWith('s1_session='))?.split(';')[0] ?? '' };
}

beforeAll(async () => { app = await buildServer(); });
afterEach(() => { globalThis.fetch = realFetch; });
afterAll(async () => { await app.close(); await closeAll(); });

describe.skipIf(!googleEnabled())('Google sign-in', () => {
  it('lets in a verified email on the allowed list', async () => {
    const f = await start();
    googleReplies(goodClaims(f.nonce));
    const r = await finish(f);
    expect(r.location).toBe(`${config.WEB_ORIGIN}/`);
    expect(r.session).toBe(true);
  });

  it('refuses an email that is not on the allowed list', async () => {
    const f = await start();
    googleReplies(goodClaims(f.nonce, { email: 'someone.else@example.com' }));
    const r = await finish(f);
    expect(r.location).toContain('signin=not_allowed');
    expect(r.session).toBe(false);
  });

  it('refuses an unverified email', async () => {
    const f = await start();
    googleReplies(goodClaims(f.nonce, { email_verified: false }));
    expect((await finish(f)).location).toContain('signin=not_allowed');
  });

  it('refuses a forged state (cross-site sign-in attempt)', async () => {
    const f = await start();
    googleReplies(goodClaims(f.nonce));
    const r = await finish(f, 'forged-state-value-0000000000');
    expect(r.location).toContain('signin=expired');
    expect(r.session).toBe(false);
  });

  it('refuses a token meant for another app, or with the wrong nonce', async () => {
    let f = await start();
    googleReplies(goodClaims(f.nonce, { aud: 'other-app.apps.googleusercontent.com' }));
    expect((await finish(f)).location).toContain('signin=invalid');
    f = await start();
    googleReplies(goodClaims('replayed-nonce'));
    expect((await finish(f)).location).toContain('signin=invalid');
  });

  it('refuses a callback with no sign-in in progress', async () => {
    googleReplies(goodClaims('x'));
    const r = await app.inject({ url: '/api/auth/google/callback?state=x&code=abc' });
    expect(String(r.headers.location)).toContain('signin=expired');
  });

  it('the "check it is you" step works with what Google really sends, and returns to where it was asked for', async () => {
    const f = await start(true, 'backup');
    googleReplies(goodClaims(f.nonce));                       // no auth_time, as Google sends it
    const done = await finish(f);
    expect(done.location).toBe(`${config.WEB_ORIGIN}/#/import/backup`);
    expect(done.session).toBe(true);
    // The fresh check opens the 5-minute window for owner actions such as downloading a copy.
    expect((await app.inject({ url: '/api/backup/ready', headers: { cookie: done.cookie } })).statusCode).toBe(200);
  });

  it('only returns to places on its own short list', async () => {
    const f = await start(true, 'https://evil.example');
    googleReplies(goodClaims(f.nonce));
    expect((await finish(f)).location).toBe(`${config.WEB_ORIGIN}/`);
  });

  it('if Google does say when the person last signed in, an old sign-in fails the check', async () => {
    const f = await start(true);
    googleReplies(goodClaims(f.nonce, { auth_time: Math.floor(Date.now() / 1000) - 3600 }));
    expect((await finish(f)).location).toContain('signin=stepup_failed');
  });
});
