import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';

// An edit to a note is a draft until Save: the note keeps its text, the draft sits beside it (cleaned), Save
// makes the edit the note and clears the draft, and a draft can be thrown away. Person and opportunity notes alike.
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
  uid = (await db(env.DATABASE_URL_CORE, null, `insert into core.users (email, name) values ('drafts-test@s1.local', 'Drafts test') on conflict (email) do update set name = excluded.name returning id`)).rows[0].id;
  cookie = 's1_session=' + encodeURIComponent(app.signCookie(JSON.stringify({ uid, exp: Date.now() + 600_000, su: 0 })));
  await wipe();
});
afterAll(async () => { await wipe(); await app.close(); await closeAll(); });

describe('note drafts', () => {
  it('on a person: the draft sits beside the note until Save', async () => {
    const a = (await req('POST', '/api/contacts', { firstName: 'Dana', lastName: 'Zzdraft' })).json().id;
    const n = (await req('POST', `/api/contacts/${a}/notes`, { body: '<p>First</p>' })).json().id;
    expect((await req('PUT', `/api/contacts/${a}/notes/${n}/draft`, { draft: '<p>First, edited</p><script>x()</script>' })).statusCode).toBe(200);
    let note = (await req('GET', `/api/contacts/${a}/notes`)).json()[0];
    expect(note).toMatchObject({ body: '<p>First</p>', draft: '<p>First, edited</p>' });
    await req('PATCH', `/api/contacts/${a}/notes/${n}`, { body: '<p>First, edited</p>' });
    note = (await req('GET', `/api/contacts/${a}/notes`)).json()[0];
    expect(note).toMatchObject({ body: '<p>First, edited</p>', draft: null });
  });

  it('on an opportunity: a draft can be thrown away', async () => {
    const a = (await req('POST', '/api/contacts', { firstName: 'Ola', lastName: 'Zzdraft' })).json().id;
    const rec = (await req('POST', '/api/pipeline/leads', { contactId: a })).json().id;
    const n = (await req('POST', `/api/pipeline/${rec}/activity`, { body: '<p>Called</p>' })).json().id;
    await req('PUT', `/api/pipeline/${rec}/activity/${n}/draft`, { draft: '<p>Called twice</p>' });
    let note = (await req('GET', `/api/pipeline/${rec}/activity`)).json().find((x: any) => x.id === n);
    expect(note).toMatchObject({ body: '<p>Called</p>', draft: '<p>Called twice</p>' });
    await req('PUT', `/api/pipeline/${rec}/activity/${n}/draft`, { draft: null });
    note = (await req('GET', `/api/pipeline/${rec}/activity`)).json().find((x: any) => x.id === n);
    expect(note).toMatchObject({ body: '<p>Called</p>', draft: null });
  });

  it('changing a note’s type (from its label) keeps its draft', async () => {
    const a = (await req('POST', '/api/contacts', { firstName: 'Tia', lastName: 'Zzdraft' })).json().id;
    const n = (await req('POST', `/api/contacts/${a}/notes`, { body: '<p>Rang</p>' })).json().id;
    await req('PUT', `/api/contacts/${a}/notes/${n}/draft`, { draft: '<p>Rang back</p>' });
    expect((await req('PUT', `/api/contacts/${a}/notes/${n}/type`, { type: 'call' })).statusCode).toBe(200);
    expect((await req('PUT', `/api/contacts/${a}/notes/${n}/type`, { type: 'fax' })).statusCode).toBe(400);
    const note = (await req('GET', `/api/contacts/${a}/notes`)).json()[0];
    expect(note).toMatchObject({ type: 'call', body: '<p>Rang</p>', draft: '<p>Rang back</p>' });
    const rec = (await req('POST', '/api/pipeline/leads', { contactId: a })).json().id;
    const pn = (await req('POST', `/api/pipeline/${rec}/activity`, { body: '<p>Texted</p>' })).json().id;
    await req('PUT', `/api/pipeline/${rec}/activity/${pn}/type`, { type: 'sms' });
    expect((await req('GET', `/api/pipeline/${rec}/activity`)).json().find((x: any) => x.id === pn)).toMatchObject({ type: 'sms' });
  });
});
