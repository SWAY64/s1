import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';

// Notes on a person (no loan needed): add, edit, remove, private to their
// owner, and kept when two contacts are merged.
const env = process.env as Record<string, string>;
const WEB = env.WEB_ORIGIN;
let app: FastifyInstance;
const cookies: string[] = [];
const uids: string[] = [];

async function db(q: string, params: unknown[] = []) {
  const c = new pg.Client({ connectionString: env.DATABASE_URL_CORE });
  await c.connect();
  try { return await c.query(q, params); } finally { await c.end(); }
}
const req = (method: string, url: string, who: string, payload?: unknown) =>
  app.inject({ method: method as any, url, headers: { cookie: who, ...(method === 'GET' ? {} : { origin: WEB }) }, ...(payload !== undefined ? { payload: payload as any } : {}) });
const person = async (who: string, firstName: string) => {
  const r = await req('POST', '/api/contacts', who, { firstName, lastName: 'Notetest' + Date.now(), confirmNew: true });
  expect(r.statusCode).toBe(201);
  return r.json().id as string;
};

beforeAll(async () => {
  app = await buildServer();
  for (const email of ['cnotes-a@s1.test', 'cnotes-b@s1.test']) {
    const id: string = (await db(`insert into core.users (email, name) values ($1, 'Notes test') on conflict (email) do update set name = excluded.name returning id`, [email])).rows[0].id;
    uids.push(id);
    cookies.push('s1_session=' + encodeURIComponent(app.signCookie(JSON.stringify({ uid: id, exp: Date.now() + 600_000, su: 0 }))));
  }
});
afterAll(async () => {
  // Test users only: remove the people they made.
  for (const u of uids) for (const [url, table] of [[env.DATABASE_URL_PIPELINE, 'pipeline.record'], [env.DATABASE_URL_CONTACTS, 'contacts.contact']]) {
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    try { await c.query('begin'); await c.query("select set_config('app.user_id', $1, true)", [u]); await c.query(`delete from ${table}`); await c.query('commit'); } finally { await c.end(); }
  }
  await app.close(); await closeAll();
});

describe('notes on a person', () => {
  it('adds, edits and removes a note, and only the owner sees it', async () => {
    const [a, b] = cookies;
    const id = await person(a, 'Accountant');
    const add = await req('POST', `/api/contacts/${id}/notes`, a, { body: 'Prefers email' });
    expect(add.statusCode).toBe(201);
    const noteId = add.json().id;
    expect((await req('PATCH', `/api/contacts/${id}/notes/${noteId}`, a, { body: 'Prefers email, mornings' })).statusCode).toBe(200);
    const list = (await req('GET', `/api/contacts/${id}/notes`, a)).json();
    expect(list.map((n: any) => n.body)).toEqual(['Prefers email, mornings']);

    expect((await req('GET', `/api/contacts/${id}/notes`, b)).statusCode).toBe(404);
    expect((await req('POST', `/api/contacts/${id}/notes`, b, { body: 'x' })).statusCode).toBe(404);
    expect((await req('PATCH', `/api/contacts/${id}/notes/${noteId}`, b, { body: 'x' })).statusCode).toBe(404);
    expect((await req('DELETE', `/api/contacts/${id}/notes/${noteId}`, b)).statusCode).toBe(404);

    expect((await req('POST', `/api/contacts/${id}/notes`, a, { body: '   ' })).statusCode).toBe(400);
    expect((await req('DELETE', `/api/contacts/${id}/notes/${noteId}`, a)).statusCode).toBe(200);
    expect((await req('GET', `/api/contacts/${id}/notes`, a)).json()).toEqual([]);
  });

  it('keeps the duplicate’s notes when merging', async () => {
    const a = cookies[0];
    const keep = await person(a, 'Keeper'), dupe = await person(a, 'Dupe');
    await req('POST', `/api/contacts/${dupe}/notes`, a, { body: 'From the duplicate' });
    expect((await req('POST', `/api/contacts/${keep}/merge`, a, { from: dupe })).statusCode).toBe(200);
    expect((await req('GET', `/api/contacts/${keep}/notes`, a)).json().map((n: any) => n.body)).toEqual(['From the duplicate']);
  });

  it('keeps the values chosen in the merge box', async () => {
    const a = cookies[0];
    const keep = await person(a, 'Pickme'), dupe = await person(a, 'Other');
    await req('PATCH', `/api/contacts/${keep}`, a, { email: 'old@example.com', business: 'Keep Co' });
    await req('PATCH', `/api/contacts/${dupe}`, a, { email: 'new@example.com', business: 'Dupe Co' });
    expect((await req('POST', `/api/contacts/${keep}/merge`, a, { from: dupe, set: { email: 'new@example.com', firstName: 'Picked' } })).statusCode).toBe(200);
    const c = (await req('GET', `/api/contacts/${keep}`, a)).json();
    expect([c.first_name, c.email, c.business]).toEqual(['Picked', 'new@example.com', 'Keep Co']);
    expect((await req('POST', `/api/contacts/${keep}/merge`, a, { from: dupe, set: { notes: 'x' } })).statusCode).toBe(400);
  });

  it('deletes a contact only when no loans hang off them, and only your own', async () => {
    const [a, b] = cookies;
    const gone = await person(a, 'Deletable');
    await req('POST', `/api/contacts/${gone}/notes`, a, { body: 'Goes with them' });
    expect((await req('DELETE', `/api/contacts/${gone}`, b)).statusCode).toBe(404);
    expect((await req('DELETE', `/api/contacts/${gone}`, a)).statusCode).toBe(200);
    expect((await req('GET', `/api/contacts/${gone}`, a)).statusCode).toBe(404);

    const client = await person(a, 'Haslone');
    expect((await req('POST', '/api/pipeline/leads', a, { contactId: client })).statusCode).toBe(201);
    const r = await req('DELETE', `/api/contacts/${client}`, a);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ error: 'has_loans', own: 1, referred: 0 });
  });

  it('saves a birthday, and refuses one that isn’t a real date', async () => {
    const a = cookies[0];
    const id = await person(a, 'Birthday');
    expect((await req('PATCH', `/api/contacts/${id}`, a, { birthday: '1988-07-14' })).statusCode).toBe(200);
    expect((await req('GET', `/api/contacts/${id}`, a)).json().birthday).toBe('1988-07-14');
    expect((await req('PATCH', `/api/contacts/${id}`, a, { birthday: '14/07/1988' })).statusCode).toBe(400);
    expect((await req('PATCH', `/api/contacts/${id}`, a, { birthday: '2999-01-01' })).statusCode).toBe(400);
    expect((await req('PATCH', `/api/contacts/${id}`, a, { birthday: null })).statusCode).toBe(200);
  });

  it('saves contact card settings to the account, checked and private', async () => {
    const [a, b] = cookies;
    const details = { order: ['email', 'mobile', 'birthday'], hidden: ['industry'], hideEmpty: true };
    expect((await req('PUT', '/api/contacts/card-settings/details', a, details)).statusCode).toBe(200);
    expect((await req('GET', '/api/contacts/card-settings', a)).json().details).toEqual(details);
    expect((await req('GET', '/api/contacts/card-settings', b)).json().details).toBeUndefined();
    expect((await req('PUT', '/api/contacts/card-settings/details', a, { ...details, order: ['password'] })).statusCode).toBe(400);
    expect((await req('PUT', '/api/contacts/card-settings/other', a, details)).statusCode).toBe(400);
    expect((await req('DELETE', '/api/contacts/card-settings/details', a)).statusCode).toBe(200);
    expect((await req('GET', '/api/contacts/card-settings', a)).json().details).toBeUndefined();
  });
});
