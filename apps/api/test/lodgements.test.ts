import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { asUser, closeAll, poolFor, sql } from '../src/core/db.js';
import { firstLodgementFromRecord } from '../src/modules/pipeline/lodgements.js';
import { call } from '../src/core/services.js';

// Lodgements and loan splits (Loan Book step 1). Own made-up people and opportunity, removed afterwards.
const env = process.env as Record<string, string>;
const WEB = env.WEB_ORIGIN;
let app: FastifyInstance;
let cookie = '', otherCookie = '', uid = '', other = '';
let chris = '', mia = '', stranger = '', recordId = '';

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
const person = async (first: string, last: string) =>
  (await db(env.DATABASE_URL_CONTACTS, uid, `insert into contacts.contact (owner_id, first_name, last_name) values ($1, $2, $3) returning id`, [uid, first, last])).rows[0].id as string;
const list = async () => (await req('GET', `/api/pipeline/${recordId}/lodgements`)).json();

beforeAll(async () => {
  app = await buildServer();
  const r = await app.inject({ method: 'POST', url: '/api/dev/login', remoteAddress: '127.0.0.1' });
  cookie = String(r.headers['set-cookie']).split(';')[0];
  uid = (await req('GET', '/api/auth/me')).json().id;
  chris = await person('Zz', 'Lodgechris'); mia = await person('Zz', 'Lodgemia'); stranger = await person('Zz', 'Lodgestranger');
  recordId = (await db(env.DATABASE_URL_PIPELINE, uid, `insert into pipeline.record (owner_id, contact_id, grp, status, value, purpose, lender)
    values ($1, $2, 'Deal', 'Preparing Lodgement', 1145000, 'Purchase', 'CBA') returning id`, [uid, chris])).rows[0].id;
  await db(env.DATABASE_URL_PIPELINE, uid, `insert into pipeline.co_applicant (record_id, contact_id) values ($1, $2)`, [recordId, mia]);
  other = (await db(env.DATABASE_URL_CORE, null, `insert into core.users (email, name) values ('other-test@s1.local', 'Other') on conflict (email) do update set name = excluded.name returning id`)).rows[0].id;
  otherCookie = 's1_session=' + encodeURIComponent(app.signCookie(JSON.stringify({ uid: other, exp: Date.now() + 600_000, su: 0 })));
});

afterAll(async () => {
  await db(env.DATABASE_URL_PIPELINE, uid, 'delete from pipeline.record where id = $1', [recordId]);
  await db(env.DATABASE_URL_CONTACTS, uid, 'delete from contacts.contact where id = any($1::uuid[])', [[chris, mia, stranger]]);
  await app.close(); await closeAll();
});

describe('lodgements and splits', () => {
  let lid = '';
  it('a new lodgement starts with one split everyone borrows on', async () => {
    const r = await req('POST', `/api/pipeline/${recordId}/lodgements`, { lender: 'CBA', lodgedFor: 1350000, lodgedOn: '2026-11-12' });
    expect(r.statusCode).toBe(201);
    lid = r.json().id;
    const [l] = await list();
    expect(l).toMatchObject({ seq: 1, lender: 'CBA', status: 'Lodged', lodged_on: '2026-11-12' });
    expect(Number(l.lodged_for)).toBe(1350000);
    expect(l.splits).toHaveLength(1);
    expect(l.splits[0]).toMatchObject({ name: 'Loan 1', purpose: 'Purchase', borrowers: [chris, mia] });
  });

  it('a date on the lodgement line goes to every split, own dates included', async () => {
    const two = await req('POST', `/api/pipeline/lodgements/${lid}/splits`, { name: "Chris's investment", purpose: 'Refinance', borrowers: [chris], approvedAmount: 420000 });
    expect(two.statusCode).toBe(201);
    // One split gets its own settlement date.
    expect((await req('PATCH', `/api/pipeline/splits/${two.json().id}`, { settledOn: '2026-12-09' })).statusCode).toBe(200);
    let [l] = await list();
    expect(l.splits.map((s: any) => s.settled_on)).toEqual([null, '2026-12-09']);
    expect(l.splits[1]).toMatchObject({ name: "Chris's investment", borrowers: [chris] });
    // The lodgement line changes them all.
    expect((await req('PATCH', `/api/pipeline/lodgements/${lid}`, { bookedOn: '2026-12-16', settledOn: '2026-12-16', status: 'Settlement Booked' })).statusCode).toBe(200);
    [l] = await list();
    expect(l.splits.map((s: any) => [s.booked_on, s.settled_on])).toEqual([['2026-12-16', '2026-12-16'], ['2026-12-16', '2026-12-16']]);
    // Lodgement-only dates stay on the lodgement.
    expect((await req('PATCH', `/api/pipeline/lodgements/${lid}`, { mirOn: '2026-11-14', mirClearedOn: '2026-11-15' })).statusCode).toBe(200);
    expect((await list())[0]).toMatchObject({ mir_on: '2026-11-14', mir_cleared_on: '2026-11-15' });
  });

  it('borrowers must be on the opportunity', async () => {
    expect((await req('POST', `/api/pipeline/lodgements/${lid}/splits`, { borrowers: [stranger] })).statusCode).toBe(400);
    const sid = (await list())[0].splits[0].id;
    expect((await req('PATCH', `/api/pipeline/splits/${sid}`, { borrowers: [mia, stranger] })).statusCode).toBe(400);
    expect((await req('PATCH', `/api/pipeline/splits/${sid}`, { borrowers: [] })).statusCode).toBe(400);
  });

  it('someone taken off the opportunity drops out of its splits, and comes back with it', async () => {
    await db(env.DATABASE_URL_PIPELINE, uid, 'delete from pipeline.co_applicant where record_id = $1 and contact_id = $2', [recordId, mia]);
    expect((await list())[0].splits[0].borrowers).toEqual([chris]);
    await db(env.DATABASE_URL_PIPELINE, uid, 'insert into pipeline.co_applicant (record_id, contact_id) values ($1, $2)', [recordId, mia]);
    expect((await list())[0].splits[0].borrowers).toEqual([chris, mia]);
  });

  it('a second lodgement takes the next number; a removed one comes back with Undo', async () => {
    const r = await req('POST', `/api/pipeline/${recordId}/lodgements`, { lender: 'ANZ', status: 'Declined', declinedOn: '2026-11-03' });
    expect(r.json().seq).toBe(2);
    expect((await req('DELETE', `/api/pipeline/lodgements/${r.json().id}`)).statusCode).toBe(200);
    expect((await list()).map((l: any) => l.seq)).toEqual([1]);
    expect((await req('POST', `/api/pipeline/${recordId}/lodgements`, {})).json().seq).toBe(3);   // numbers aren't reused
    expect((await req('POST', `/api/pipeline/lodgements/${r.json().id}/restore`)).statusCode).toBe(200);
    expect((await list()).map((l: any) => [l.seq, l.status])).toEqual([[1, 'Settlement Booked'], [2, 'Declined'], [3, 'Lodged']]);
  });

  it('refuses bad values and other people', async () => {
    expect((await req('PATCH', `/api/pipeline/lodgements/${lid}`, { status: 'Approved-ish' })).statusCode).toBe(400);
    expect((await req('PATCH', `/api/pipeline/lodgements/${lid}`, { lodgedFor: -5 })).statusCode).toBe(400);
    expect((await req('PATCH', `/api/pipeline/lodgements/${lid}`, { lodgedOn: '12/11/2026' })).statusCode).toBe(400);
    expect((await req('GET', `/api/pipeline/${recordId}/lodgements`, undefined, otherCookie)).statusCode).toBe(404);
    expect((await req('PATCH', `/api/pipeline/lodgements/${lid}`, { lender: 'X' }, otherCookie)).statusCode).toBe(404);
    expect((await req('POST', `/api/pipeline/${recordId}/lodgements`, {}, otherCookie)).statusCode).toBe(404);
  });

  it('becoming a Deal stamps the qualified date once', async () => {
    await db(env.DATABASE_URL_PIPELINE, uid, `update pipeline.record set grp = 'Lead', status = 'TBC', qualified_on = null where id = $1`, [recordId]);
    expect((await req('PATCH', `/api/pipeline/${recordId}/status`, { grp: 'Deal', status: 'Docs Missing' })).statusCode).toBe(200);
    const q = (await db(env.DATABASE_URL_PIPELINE, uid, 'select qualified_on::text as d from pipeline.record where id = $1', [recordId])).rows[0].d;
    expect(q).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await db(env.DATABASE_URL_PIPELINE, uid, `update pipeline.record set qualified_on = '2026-01-02' where id = $1`, [recordId]);
    await req('PATCH', `/api/pipeline/${recordId}/status`, { grp: 'Lead', status: 'TBC' });
    await req('PATCH', `/api/pipeline/${recordId}/status`, { grp: 'Deal', status: 'Docs Missing' });
    expect((await db(env.DATABASE_URL_PIPELINE, uid, 'select qualified_on::text as d from pipeline.record where id = $1', [recordId])).rows[0].d).toBe('2026-01-02');
  });

  it('set to Qualified is qualified; moving on to Deal keeps that one date (no second qualified lead)', async () => {
    const qd = async () => (await db(env.DATABASE_URL_PIPELINE, uid, 'select qualified_on::text as d from pipeline.record where id = $1', [recordId])).rows[0].d;
    await db(env.DATABASE_URL_PIPELINE, uid, `update pipeline.record set grp = 'Lead', status = 'TBC', qualified_on = null where id = $1`, [recordId]);
    await req('PATCH', `/api/pipeline/${recordId}/status`, { grp: 'Lead', status: 'Nurture' });
    expect(await qd()).toBeNull();
    expect((await req('PATCH', `/api/pipeline/${recordId}/status`, { grp: 'Lead', status: 'Qualified' })).statusCode).toBe(200);
    expect(await qd()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await db(env.DATABASE_URL_PIPELINE, uid, `update pipeline.record set qualified_on = '2026-03-04' where id = $1`, [recordId]);
    await req('PATCH', `/api/pipeline/${recordId}/status`, { grp: 'Deal', status: 'Docs Missing' });
    expect(await qd()).toBe('2026-03-04');
    const n = (await db(env.DATABASE_URL_PIPELINE, uid, 'select count(*)::int n from pipeline.record where id = $1', [recordId])).rows[0].n;
    expect(n).toBe(1);
  });

  it('an opportunity arriving already settled gets Lodgement 1 from its record (once)', async () => {
    const rid = (await db(env.DATABASE_URL_PIPELINE, uid, `insert into pipeline.record (owner_id, contact_id, grp, status, value, purpose, lender, loan_id, lodged_on, settled_on)
      values ($1, $2, 'Settled', 'Settled', 640000, 'Refinance', 'Macquarie', 'M-77', '2026-09-02', '2026-10-22') returning id`, [uid, chris])).rows[0].id;
    try {
      const pool = poolFor('pipeline', env.DATABASE_URL_PIPELINE);
      await asUser(pool, uid, (tx) => firstLodgementFromRecord(tx, uid, rid));
      await asUser(pool, uid, (tx) => firstLodgementFromRecord(tx, uid, rid));
      const ls = (await req('GET', `/api/pipeline/${rid}/lodgements`)).json();
      expect(ls).toHaveLength(1);
      expect(ls[0]).toMatchObject({ seq: 1, lender: 'Macquarie', status: 'Settled', lodged_on: '2026-09-02', settled_on: '2026-10-22' });
      expect(ls[0].splits[0]).toMatchObject({ name: 'Loan 1', purpose: 'Refinance', loan_id: 'M-77', borrowers: [chris], settled_on: '2026-10-22' });
      expect(Number(ls[0].splits[0].settled_amount)).toBe(640000);
    } finally {
      await db(env.DATABASE_URL_PIPELINE, uid, 'delete from pipeline.record where id = $1', [rid]);
    }
  });
  it('merging two people keeps the borrowers in order, once each', async () => {
    const dup = await person('Zz', 'Lodgechris2');
    const sid = (await list())[0].splits[0].id;
    await db(env.DATABASE_URL_PIPELINE, uid, 'update pipeline.loan_split set borrowers = $2::uuid[] where id = $1', [sid, `{${dup},${mia},${chris}}`]);
    await call('pipeline.reassignContact', uid, { from: dup, to: chris }, 0);
    expect((await db(env.DATABASE_URL_PIPELINE, uid, 'select borrowers::text[] as b from pipeline.loan_split where id = $1', [sid])).rows[0].b).toEqual([chris, mia]);
    await db(env.DATABASE_URL_CONTACTS, uid, 'delete from contacts.contact where id = $1', [dup]);
  });

  it('restoring a copy made before lodgements existed builds Lodgement 1', async () => {
    // Restore replaces the whole pipeline of whoever runs it, so this runs as the throwaway second user.
    const old = { id: '00000000-0000-4000-8000-000000000001', owner_id: other, contact_id: chris, grp: 'Settled', status: 'Settled', value: 510000, purpose: 'Purchase', lender: 'NAB', settled_on: '2026-10-01' };
    const records = await call<Record<string, string> | null>('pipeline.restore', other, { data: { record: [old] }, people: { [chris]: chris } }, null);
    try {
      expect(records).not.toBeNull();
      const ls = (await req('GET', `/api/pipeline/${records![old.id]}/lodgements`, undefined, otherCookie)).json();
      expect(ls).toHaveLength(1);
      expect(ls[0]).toMatchObject({ lender: 'NAB', status: 'Settled', settled_on: '2026-10-01' });
      expect(ls[0].splits[0].borrowers).toEqual([chris]);
    } finally {
      await db(env.DATABASE_URL_PIPELINE, other, 'delete from pipeline.record where owner_id = $1', [other]);
    }
  });
});

void sql;
