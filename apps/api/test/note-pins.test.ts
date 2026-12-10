import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';

// Pinning a note from its ⋯ menu: pinned_at set (kept on a second pin), cleared on unpin. Person and opportunity notes;
// only the note's own person or opportunity can pin it.
const env = process.env as Record<string, string>;
const WEB = env.WEB_ORIGIN;
let app: FastifyInstance;
let cookie = '', uid = '';
async function db(url: string, userId: string | null, q: string, params: unknown[] = []) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query('begin');
    if (userId) await c.query("select set_config('app.user_id', $1, true)", [userId]);
    const r = await c.query(q, params);
    await c.query('commit');
    return r;
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { await c.end(); }
}
const req = (method: string, url: string, payload?: unknown) =>
  app.inject({ method: method as any, url, headers: { cookie, ...(method === 'GET' ? {} : { origin: WEB }) }, ...(payload !== undefined ? { payload: payload as any } : {}) });
const wipe = async () => { await db(env.DATABASE_URL_PIPELINE, uid, 'delete from pipeline.record'); await db(env.DATABASE_URL_CONTACTS, uid, 'delete from contacts.contact'); };

beforeAll(async () => {
  app = await buildServer();
  uid = (await db(env.DATABASE_URL_CORE, null, `insert into core.users (email, name) values ('pins-test@s1.local', 'Pins test') on conflict (email) do update set name = excluded.name returning id`)).rows[0].id;
  cookie = 's1_session=' + encodeURIComponent(app.signCookie(JSON.stringify({ uid, exp: Date.now() + 600_000, su: 0 })));
  await wipe();
});
afterAll(async () => { await wipe(); await app.close(); await closeAll(); });

describe('note pins', () => {
  it('on a person: pin, pin again keeps the first time, unpin', async () => {
    const a = (await req('POST', '/api/contacts', { firstName: 'Pia', lastName: 'Zzpin' })).json().id;
    const n = (await req('POST', `/api/contacts/${a}/notes`, { body: '<p>Pin me</p>' })).json().id;
    expect((await req('GET', `/api/contacts/${a}/notes`)).json()[0].pinned_at).toBeNull();
    expect((await req('PUT', `/api/contacts/${a}/notes/${n}/pin`, { pinned: true })).statusCode).toBe(200);
    const first = (await req('GET', `/api/contacts/${a}/notes`)).json()[0].pinned_at;
    expect(first).toBeTruthy();
    await req('PUT', `/api/contacts/${a}/notes/${n}/pin`, { pinned: true });
    expect((await req('GET', `/api/contacts/${a}/notes`)).json()[0].pinned_at).toBe(first);
    await req('PUT', `/api/contacts/${a}/notes/${n}/pin`, { pinned: false });
    expect((await req('GET', `/api/contacts/${a}/notes`)).json()[0].pinned_at).toBeNull();
    expect((await req('PUT', `/api/contacts/${a}/notes/${n}/pin`, { pinned: 'yes' })).statusCode).toBe(400);
  });

  it('on an opportunity: pinned in the activity and in tagged notes; another opportunity can’t pin it', async () => {
    const a = (await req('POST', '/api/contacts', { firstName: 'Pat', lastName: 'Zzpin' })).json().id;
    const rec = (await req('POST', '/api/pipeline/leads', { contactId: a })).json().id;
    const other = (await req('POST', '/api/pipeline/leads', { contactId: a })).json().id;
    const n = (await req('POST', `/api/pipeline/${rec}/activity`, { body: `<p><span data-s1-at="c:${a}">@Pat</span> called</p>` })).json().id;
    expect((await req('PUT', `/api/pipeline/${other}/activity/${n}/pin`, { pinned: true })).statusCode).toBe(404);
    expect((await req('PUT', `/api/pipeline/${rec}/activity/${n}/pin`, { pinned: true })).statusCode).toBe(200);
    expect((await req('GET', `/api/pipeline/${rec}/activity`)).json().find((x: any) => x.id === n).pinned_at).toBeTruthy();
    expect((await req('GET', `/api/pipeline/mentions?contact=${a}`)).json().find((x: any) => x.id === n).pinned_at).toBeTruthy();
  });
});
