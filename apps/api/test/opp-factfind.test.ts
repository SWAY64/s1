import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';
import { swapPrimary } from '../src/core/factfindDoc.js';

// The Fact Find belongs to the opportunity: one per Lead or Deal, shared by its applicants. Made from the
// people's own Fact Finds the first time it's opened, copied for a later loan, and re-ordered by
// "Make primary". Made-up people only, removed afterwards.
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

  it('Make primary swaps the two people’s places, answers and all', async () => {
    const a = await person('Zzqa', 'Was'), b = await person('Zzqa', 'Now');
    const rec = await lead(a);
    await req('POST', `/api/pipeline/${rec}/applicants`, { contactId: b });
    await req('PUT', `/api/pipeline/${rec}/fact-find`, { doc: doc({ 'app.status': 'Married', 'app.joint': 'Yes', 'app.p_name': 'Zzqa Now', 'app.p_name#id': b, 'emp.0.base': '1', 'emp.1.base': '2', 'prop.list.0.title': 'a0' }) });
    expect((await req('POST', `/api/pipeline/${rec}/applicants/${b}/primary`)).statusCode).toBe(200);
    const v = (await ff(rec)).doc!.vals;
    expect(v['emp.0.base']).toBe('2');
    expect(v['emp.1.base']).toBe('1');
    expect(v['app.p_name']).toBe('Zzqa Was');
    expect(v['app.p_name#id']).toBe(a);
    expect(v['prop.list.0.title']).toBe('a1');
  });
});

describe('swapPrimary', () => {
  it('relationships and households follow the people', () => {
    const v = swapPrimary({ 'app.p_name': 'Faith', 'app.p_name#id': 'f', 'app.rs.0': 'Married:1', 'app.rs.1': 'Married:0', 'app.more#': '1', 'app.more.0.name': 'Mum', 'app.rs.2': 'Single', 'app.hh.2': '2' },
      { id: 'f', name: 'Faith' }, { id: 'm', name: 'Mitch' }, 'r');
    expect(v['app.p_name']).toBe('Mitch');
    expect(v['app.rs.0']).toBe('Married:1');
    expect(v['app.rs.1']).toBe('Married:0');
    expect(v['app.hh.2']).toBe('2');
  });

  it('citizenship, notes and dependants follow the people', () => {
    const v = swapPrimary({ 'app.p_name': 'Faith', 'app.p_name#id': 'f', 'app.cit.0': 'Australian', 'app.citopen.1': '1', 'app.cit.1': 'NZ', 'app.pn.1': '<p>hi</p>', 'app.kids#': '2', 'app.kids.0.of': '0', 'app.kids.1.of': '1' },
      { id: 'f', name: 'Faith' }, { id: 'm', name: 'Mitch' }, 'r');
    expect(v['app.cit.0']).toBe('NZ');
    expect(v['app.cit.1']).toBe('Australian');
    expect(v['app.citopen.0']).toBe('1');
    expect(v['app.pn.0']).toBe('<p>hi</p>');
    expect(v['app.kids.0.of']).toBe('1');
    expect(v['app.kids.1.of']).toBe('0');
  });

  it('someone not named in the Fact Find: the old primary goes under More applicants', () => {
    const v = swapPrimary({ 'emp.0.base': '1', 'app.more#': '1', 'app.more.0.name': 'Kid', 'emp.2.base': '3' }, { id: 'n', name: 'New One' }, { id: 'o', name: 'Old One' }, 'r');
    expect(v['app.more#']).toBe('2');
    expect(v['app.more.1.name']).toBe('Old One');
    expect(v['app.more.1.name#co']).toBe('r');
    expect(v['emp.3.base']).toBe('1');
    expect(v['emp.0.base']).toBeUndefined();
    expect(v['emp.2.base']).toBe('3');
  });
});
