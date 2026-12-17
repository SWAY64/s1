import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';

// Duplicates: new people can't be made over a likely match without saying
// so, and two contacts can be merged into one without losing anything.
const env = process.env as Record<string, string>;
const WEB = env.WEB_ORIGIN;
let app: FastifyInstance;
let cookie = '';
let uid = '';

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
const wipe = async () => {
  await db(env.DATABASE_URL_PIPELINE, uid, 'delete from pipeline.record');
  await db(env.DATABASE_URL_CONTACTS, uid, 'delete from contacts.contact');
};

beforeAll(async () => {
  app = await buildServer();
  uid = (await db(env.DATABASE_URL_CORE, null, `insert into core.users (email, name) values ('dupes@s1.test', 'Dupes test') on conflict (email) do update set name = excluded.name returning id`)).rows[0].id;
  cookie = 's1_session=' + encodeURIComponent(app.signCookie(JSON.stringify({ uid, exp: Date.now() + 600_000, su: 0 })));
  await wipe();
});
afterAll(async () => { await wipe(); await app.close(); await closeAll(); });

describe('catching duplicates', () => {
  it('stops a new contact with the same name, mobile or email, unless confirmed', async () => {
    const first = await req('POST', '/api/contacts', { firstName: 'Tqdup', lastName: 'Person', mobile: '0412 345 678', email: 'tq.dup@example.com' });
    expect(first.statusCode).toBe(201);
    const sameName = await req('POST', '/api/contacts', { firstName: 'tqdup ', lastName: ' PERSON' });
    expect(sameName.statusCode).toBe(409);
    expect(sameName.json().matches[0]).toMatchObject({ id: first.json().id, why: ['name'] });
    expect((await req('POST', '/api/contacts', { firstName: 'Other', mobile: '+61 412 345 678' })).json().matches[0].why).toEqual(['mobile']);
    expect((await req('POST', '/api/contacts', { firstName: 'Other', email: 'TQ.DUP@example.com' })).json().matches[0].why).toEqual(['email']);
    // Same name but a different mobile is a different person.
    expect((await req('POST', '/api/contacts', { firstName: 'Tqdup', lastName: 'Person', mobile: '0499 000 111' })).statusCode).toBe(201);
    expect((await req('POST', '/api/contacts', { firstName: 'Tqdup', lastName: 'Person', confirmNew: true })).statusCode).toBe(201);
  });

  it('counts everyone and each badge for the Contacts filters', async () => {
    await wipe();
    await req('POST', '/api/contacts', { firstName: 'Tqcount', lastName: 'One', badges: ['Referrer', 'Personal'], confirmNew: true });
    await req('POST', '/api/contacts', { firstName: 'Tqcount', lastName: 'Two', badges: ['Referrer'], confirmNew: true });
    await req('POST', '/api/contacts', { firstName: 'Tqcount', lastName: 'Three', confirmNew: true });
    const r = await req('GET', '/api/contacts/counts');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ total: 3, badges: { Referrer: 2, Personal: 1 } });
  });

  it('stops a new lead for someone already in S1, unless confirmed or picked', async () => {
    await req('POST', '/api/contacts', { firstName: 'Tqlead', lastName: 'Same' });
    const r = await req('POST', '/api/pipeline/leads', { firstName: 'Tqlead', lastName: 'Same' });
    expect(r.statusCode).toBe(409);
    const existing = r.json().matches[0].id;
    expect((await req('POST', '/api/pipeline/leads', { contactId: existing })).statusCode).toBe(201);
    expect((await req('POST', '/api/pipeline/leads', { firstName: 'Tqlead', lastName: 'Same', confirmNew: true })).statusCode).toBe(201);
  });

  it('merges two contacts: loans, badges, links and missing details move; the duplicate goes', async () => {
    const keep = (await req('POST', '/api/contacts', { firstName: 'Tqmerge', lastName: 'Keep', badges: ['Referrer'] })).json().id;
    const lead = (await req('POST', '/api/pipeline/leads', { firstName: 'Tqmerge', lastName: 'Keep', mobile: '0400 777 888', confirmNew: true })).json();
    const other = await req('POST', '/api/contacts', { firstName: 'Tqfriend', confirmNew: true });
    await req('POST', `/api/contacts/${lead.contactId}/relationships`, { toId: other.json().id, label: 'Partner' });
    expect((await req('GET', `/api/contacts/${keep}/duplicates`)).json().map((m: any) => m.id)).toContain(lead.contactId);
    expect((await req('GET', '/api/contacts/duplicates')).json()).toEqual(expect.arrayContaining([keep, lead.contactId]));

    const m = await req('POST', `/api/contacts/${keep}/merge`, { from: lead.contactId });
    expect(m.statusCode).toBe(200);
    expect(m.json().loans).toBe(1);
    const c = (await req('GET', `/api/contacts/${keep}`)).json();
    expect(c.badges).toEqual(expect.arrayContaining(['Referrer', 'Lead']));
    expect(c.mobile).toBe('0400 777 888');
    expect((await req('GET', `/api/pipeline?contact=${keep}`)).json().map((r: any) => r.id)).toContain(lead.id);
    expect((await req('GET', `/api/contacts/${lead.contactId}`)).statusCode).toBe(404);
    expect((await req('GET', `/api/contacts/${keep}/duplicates`)).json()).toEqual([]);
  });

  it('refuses to merge a contact into itself or someone unknown', async () => {
    const a = (await req('POST', '/api/contacts', { firstName: 'Tqsolo', confirmNew: true })).json().id;
    expect((await req('POST', `/api/contacts/${a}/merge`, { from: a })).statusCode).toBe(400);
    expect((await req('POST', `/api/contacts/${a}/merge`, { from: '00000000-0000-4000-8000-000000000000' })).statusCode).toBe(404);
  });
});
