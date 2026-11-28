import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';

// Pipeline column layouts: saved per stage, per person, and only sensible
// values are accepted.
const env = process.env as Record<string, string>;
const WEB = env.WEB_ORIGIN;
let app: FastifyInstance;
const cookies: string[] = [];

async function db(q: string, params: unknown[] = []) {
  const c = new pg.Client({ connectionString: env.DATABASE_URL_CORE });
  await c.connect();
  try { return await c.query(q, params); } finally { await c.end(); }
}
const req = (method: string, url: string, who: string, payload?: unknown) =>
  app.inject({ method: method as any, url, headers: { cookie: who, ...(method === 'GET' ? {} : { origin: WEB }) }, ...(payload !== undefined ? { payload: payload as any } : {}) });

beforeAll(async () => {
  app = await buildServer();
  for (const email of ['layout-a@s1.test', 'layout-b@s1.test']) {
    const id = (await db(`insert into core.users (email, name) values ($1, 'Layout test') on conflict (email) do update set name = excluded.name returning id`, [email])).rows[0].id;
    cookies.push('s1_session=' + encodeURIComponent(app.signCookie(JSON.stringify({ uid: id, exp: Date.now() + 600_000, su: 0 }))));
  }
});
afterAll(async () => {
  for (const k of ['Lead', 'Deal', 'all']) for (const c of cookies) await req('DELETE', `/api/pipeline/layouts/${k}`, c);
  await app.close(); await closeAll();
});

describe('pipeline column layouts', () => {
  const lead = { order: ['client', 'received', 'status', 'bucket', 'value', 'referrer', 'next'], widths: { client: 240 } };

  it('saves a layout for one stage only, and only for that person', async () => {
    const [a, b] = cookies;
    expect((await req('PUT', '/api/pipeline/layouts/Lead', a, lead)).statusCode).toBe(200);
    const mine = (await req('GET', '/api/pipeline/layouts', a)).json();
    expect(mine.Lead).toEqual(lead);
    expect(mine.Deal).toBeUndefined();
    expect((await req('GET', '/api/pipeline/layouts', b)).json().Lead).toBeUndefined();
    expect((await req('DELETE', '/api/pipeline/layouts/Lead', a)).statusCode).toBe(200);
    expect((await req('GET', '/api/pipeline/layouts', a)).json().Lead).toBeUndefined();
  });

  it('refuses unknown columns, repeats, silly widths and odd stage names', async () => {
    const a = cookies[0];
    expect((await req('PUT', '/api/pipeline/layouts/Lead', a, { order: ['client', 'secret'], widths: {} })).statusCode).toBe(400);
    expect((await req('PUT', '/api/pipeline/layouts/Lead', a, { order: ['client', 'client'], widths: {} })).statusCode).toBe(400);
    expect((await req('PUT', '/api/pipeline/layouts/Lead', a, { order: [], widths: { client: 99999 } })).statusCode).toBe(400);
    expect((await req('PUT', '/api/pipeline/layouts/Lead', a, { order: [], widths: {}, extra: 1 })).statusCode).toBe(400);
    expect((await req('PUT', '/api/pipeline/layouts/..%2Fx', a, { order: [], widths: {} })).statusCode).toBe(400);
  });

  it('needs a signed-in user', async () => {
    expect((await req('GET', '/api/pipeline/layouts', '')).statusCode).toBe(401);
  });
});
