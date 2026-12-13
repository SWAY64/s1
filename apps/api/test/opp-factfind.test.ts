import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';
import { addNotes, notesOf } from '../src/core/factfindDoc.js';

// The Fact Find belongs to the opportunity: one per Lead or Deal, shared by its applicants. Made from the
// people's own Fact Finds the first time it's opened, copied for a later loan.
// Made-up people only, removed afterwards.
const env = process.env as Record<string, string>;
const WEB = env.WEB_ORIGIN;
let app: FastifyInstance;
let cookie = '', otherCookie = '', uid = '';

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
const req = (method: string, url: string, payload?: unknown, who = cookie) =>
  app.inject({ method: method as any, url, headers: { cookie: who, ...(method === 'GET' ? {} : { origin: WEB }) }, ...(payload !== undefined ? { payload: payload as any } : {}) });
const wipe = async () => {
  await db(env.DATABASE_URL_PIPELINE, uid, 'delete from pipeline.record');
  await db(env.DATABASE_URL_CONTACTS, uid, 'delete from contacts.contact');
};
const person = async (firstName: string, lastName: string) => (await req('POST', '/api/contacts', { firstName, lastName })).json().id as string;
const lead = async (contactId: string) => (await req('POST', '/api/pipeline/leads', { contactId })).json().id as string;
const ff = async (rec: string) => (await req('GET', `/api/pipeline/${rec}/fact-find`)).json() as { html: string; doc: { vals: Record<string, string> } | null; rev: number };
const doc = (vals: Record<string, string>) => ({ ff: 2, vals });

beforeAll(async () => {
  app = await buildServer();
  const user = async (email: string) => {
    const id = (await db(env.DATABASE_URL_CORE, null, `insert into core.users (email, name) values ($1, 'Opp FF test') on conflict (email) do update set name = excluded.name returning id`, [email])).rows[0].id;
    return { id, cookie: 's1_session=' + encodeURIComponent(app.signCookie(JSON.stringify({ uid: id, exp: Date.now() + 600_000, su: 0 }))) };
  };
  const me = await user('oppff-test@s1.local');
  uid = me.id; cookie = me.cookie;
  otherCookie = (await user('oppff-other@s1.local')).cookie;
  await wipe();
});
afterAll(async () => { await wipe(); await app.close(); await closeAll(); });

describe('Fact Find per opportunity', () => {
  it('starts empty, saves, and refuses a save from an older copy', async () => {
    const rec = await lead(await person('Zzqa', 'Empty'));
    expect(await ff(rec)).toMatchObject({ html: '', doc: null, rev: 0 });
    const s = await req('PUT', `/api/pipeline/${rec}/fact-find`, { doc: doc({ 'call.text': '<p>First call</p>' }), rev: 0 });
    expect(s.statusCode).toBe(200);
    expect(s.json().rev).toBe(1);
    expect((await ff(rec)).doc?.vals['call.text']).toBe('<p>First call</p>');
    expect((await req('PUT', `/api/pipeline/${rec}/fact-find`, { doc: doc({}), rev: 0 })).statusCode).toBe(409);
  });

  it('is someone else’s: not found', async () => {
    const rec = await lead(await person('Zzqa', 'Private'));
    expect((await req('GET', `/api/pipeline/${rec}/fact-find`, undefined, otherCookie)).statusCode).toBe(404);
    expect((await req('PUT', `/api/pipeline/${rec}/fact-find`, { doc: doc({ x: '1' }) }, otherCookie)).statusCode).toBe(404);
  });

  it('is made from the people’s own Fact Finds, a co-applicant’s notes under their name', async () => {
    const a = await person('Zzqa', 'Primary'), b = await person('Zzqa', 'Partner');
    await req('PUT', `/api/contacts/${a}/fact-find`, { doc: doc({ 'call.text': '<p>Primary notes</p>', 'emp.0.base': '120,000' }) });
    await req('PUT', `/api/contacts/${b}/fact-find`, { doc: doc({ 'call.text': '<p>Partner notes</p>', 'emp.0.base': '90,000' }) });
    const rec = await lead(a);
    await req('POST', `/api/pipeline/${rec}/applicants`, { contactId: b });
    const got = await ff(rec);
    expect(got.rev).toBe(1);
    expect(got.doc?.vals['emp.0.base']).toBe('120,000');                       // the primary's answers, as they were
    expect(got.doc?.vals['call.text']).toContain('Primary notes');
    expect(got.doc?.vals['call.text']).toContain('From Zzqa Partner’s Fact Find');
    expect(got.doc?.vals['call.text']).toContain('Partner notes');
    expect((await ff(rec)).rev).toBe(1);                                        // made once only
  });

  it('a later loan starts as a copy; each keeps its own from then on', async () => {
    const a = await person('Zzqa', 'Repeat'), b = await person('Zzqa', 'Spouse');
    const first = await lead(a);
    await req('POST', `/api/pipeline/${first}/applicants`, { contactId: b });
    await req('PUT', `/api/pipeline/${first}/fact-find`, { doc: doc({ 'emp.0.base': '150,000', 'app.p_name': 'Zzqa Spouse', 'app.p_name#id': b, 'app.p_name#co': first }) });
    const later = await lead(a);
    const copy = await ff(later);
    expect(copy.doc?.vals['emp.0.base']).toBe('150,000');
    expect(copy.doc?.vals['app.p_name#co']).toBeUndefined();                   // the spouse isn't on the later loan (yet)
    await req('PUT', `/api/pipeline/${later}/fact-find`, { doc: doc({ ...copy.doc!.vals, 'emp.0.base': '200,000' }), rev: copy.rev });
    expect((await ff(first)).doc?.vals['emp.0.base']).toBe('150,000');         // the earlier deal is as it stood
  });
});

describe('notes added from elsewhere', () => {
  const stored = (vals: Record<string, string>) => JSON.stringify({ ff: 2, vals });
  it('go to the Call Notes until the Summary box is written in, then to the Summary box', () => {
    const before = JSON.parse(addNotes(stored({ 'call.text': '<p>a</p>' }), [{ html: '<p>b</p>', from: 'X' }])).vals;
    expect(before['call.text']).toContain('<p>b</p>');
    const after = JSON.parse(addNotes(stored({ 'call.text': '<p>a</p>', 'deal.text': '<p><b>Deal Summary</b></p>' }), [{ html: '<p>b</p>', from: 'X' }])).vals;
    expect(after['deal.text']).toContain('<p>b</p>');
    expect(after['call.text']).toBe('<p>a</p>');
  });
  it('are read from the box shown', () => {
    expect(notesOf(stored({ 'call.text': '<p>old</p>', 'deal.text': '<p>new</p>' }))).toBe('<p>new</p>');
    expect(notesOf(stored({ 'call.text': '<p>old</p>' }))).toBe('<p>old</p>');
  });
});
