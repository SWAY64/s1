import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';

// Links between two contacts never repeat a label, whichever way round they're made (De facto from either
// side is one link; Co-applicant one way is Primary applicant the other). Different labels are fine.
// Made-up people only, removed afterwards.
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
let n = 0;   // every made-up person has a name of their own (S1 stops two contacts with the same name)
const person = async (firstName: string) => (await req('POST', '/api/contacts', { firstName: `${firstName}${++n}`, lastName: 'Zzlink' })).json().id as string;
const link = async (from: string, to: string, label: string) => (await req('POST', `/api/contacts/${from}/relationships`, { toId: to, label })).json() as { id: string; existed?: boolean };
const rels = async (id: string) => (await req('GET', `/api/contacts/${id}/relationships`)).json() as { id: string; label: string; direction: string; contact_id: string }[];

beforeAll(async () => {
  app = await buildServer();
  uid = (await db(env.DATABASE_URL_CORE, null, `insert into core.users (email, name) values ('links-test@s1.local', 'Links test') on conflict (email) do update set name = excluded.name returning id`)).rows[0].id;
  cookie = 's1_session=' + encodeURIComponent(app.signCookie(JSON.stringify({ uid, exp: Date.now() + 600_000, su: 0 })));
  await db(env.DATABASE_URL_CONTACTS, uid, 'delete from contacts.contact');
});
afterAll(async () => { await db(env.DATABASE_URL_CONTACTS, uid, 'delete from contacts.contact'); await app.close(); await closeAll(); });

describe('Notes box', () => {
  it('rich text is cleaned; plain text is kept as typed', async () => {
    const a = await person('Notes');
    await req('PATCH', `/api/contacts/${a}`, { notes: '<p onclick="x()">hi <b>there</b></p><script>bad()</script>' });
    expect((await req('GET', `/api/contacts/${a}`)).json().notes).toBe('<p>hi <b>there</b></p>');
    await req('PATCH', `/api/contacts/${a}`, { notes: 'line one\n<3 line two' });
    expect((await req('GET', `/api/contacts/${a}`)).json().notes).toBe('line one\n<3 line two');
  });

  it('merging keeps both Notes, as rich text when either is', async () => {
    const a = await person('Keep'), b = await person('Gone');
    await req('PATCH', `/api/contacts/${a}`, { notes: '<p><b>Kept</b></p>' });
    await req('PATCH', `/api/contacts/${b}`, { notes: 'From the other\nrecord' });
    await req('POST', `/api/contacts/${a}/merge`, { from: b });
    expect((await req('GET', `/api/contacts/${a}`)).json().notes).toBe('<p><b>Kept</b></p><p>From the other</p><p>record</p>');
  });
});

describe('one label per pair', () => {
  it('the same label made from the other side is the same link', async () => {
    const a = await person('Chris'), b = await person('Mia');
    const first = await link(a, b, 'De facto');
    const again = await link(b, a, 'De facto');
    expect(again.id).toBe(first.id);
    expect(again.existed).toBe(true);
    expect(await rels(a)).toHaveLength(1);
  });

  it('Co-applicant one way is Primary applicant the other', async () => {
    const a = await person('Chris'), b = await person('Mia');
    const first = await link(a, b, 'Co-applicant');
    expect((await link(b, a, 'Primary applicant')).id).toBe(first.id);
  });

  it('different labels between the same two people are kept', async () => {
    const a = await person('Chris'), b = await person('Mia');
    await link(a, b, 'Co-applicant');
    await link(a, b, 'De facto');
    expect((await rels(a)).map((r) => r.label).sort()).toEqual(['Co-applicant', 'De facto']);
  });

  it('changing a label to one they already have makes the two one', async () => {
    const a = await person('Chris'), b = await person('Mia');
    const co = await link(a, b, 'Co-applicant'), df = await link(b, a, 'De facto');
    const r = await req('PATCH', `/api/contacts/${a}/relationships/${co.id}`, { label: 'De facto' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ id: df.id, merged: true });
    expect((await rels(a)).map((x) => x.label)).toEqual(['De facto']);
  });

  it('merging two contacts never doubles a link', async () => {
    const a = await person('Chris'), b = await person('Mia'), dup = await person('Mia2');
    await link(a, b, 'De facto');
    await link(dup, a, 'De facto');
    expect((await req('POST', `/api/contacts/${b}/merge`, { from: dup })).statusCode).toBe(200);
    expect((await rels(a)).filter((r) => r.contact_id === b)).toHaveLength(1);
  });
});
