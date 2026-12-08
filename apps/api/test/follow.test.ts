import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';

// Loan Book step 3: the board and the lodgements follow each other. Own made-up people and opportunity, removed afterwards.
const env = process.env as Record<string, string>;
const WEB = env.WEB_ORIGIN;
let app: FastifyInstance;
let cookie = '', uid = '';
let chris = '', mia = '', rec = '';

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
const P = () => env.DATABASE_URL_PIPELINE;
const record = async () => (await db(P(), uid, `select grp, status, lender, lodged_on::text, settled_on::text, qualified_on::text from pipeline.record where id = $1`, [rec])).rows[0];
const lodgements = async () => (await req('GET', `/api/pipeline/${rec}/lodgements`)).json();
const move = (grp: string, status: string) => req('PATCH', `/api/pipeline/${rec}/status`, { grp, status });
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Australia/Sydney' });

beforeAll(async () => {
  app = await buildServer();
  const r = await app.inject({ method: 'POST', url: '/api/dev/login', remoteAddress: '127.0.0.1' });
  cookie = String(r.headers['set-cookie']).split(';')[0];
  uid = (await req('GET', '/api/auth/me')).json().id;
  const person = async (last: string) => (await db(env.DATABASE_URL_CONTACTS, uid, `insert into contacts.contact (owner_id, first_name, last_name) values ($1, 'Zz', $2) returning id`, [uid, last])).rows[0].id as string;
  chris = await person('Followchris'); mia = await person('Followmia');
  rec = (await db(P(), uid, `insert into pipeline.record (owner_id, contact_id, grp, status, value, purpose, lender) values ($1, $2, 'Deal', 'Preparing Lodgement', 800000, 'Purchase', 'Westpac') returning id`, [uid, chris])).rows[0].id;
  await db(P(), uid, `insert into pipeline.co_applicant (record_id, contact_id) values ($1, $2)`, [rec, mia]);
});
afterAll(async () => {
  await db(P(), uid, 'delete from pipeline.record where id = $1', [rec]);
  await db(env.DATABASE_URL_CONTACTS, uid, 'delete from contacts.contact where id = any($1::uuid[])', [[chris, mia]]);
  await app.close(); await closeAll();
});

describe('the board and the lodgements follow each other', () => {
  it('moving a Deal into Lodgements opens Lodgement 1 for its value and lender, everyone borrowing', async () => {
    expect((await move('Lodged', 'Lodged')).statusCode).toBe(200);
    const [l, ...more] = await lodgements();
    expect(more).toHaveLength(0);
    expect(l).toMatchObject({ seq: 1, status: 'Lodged', lender: 'Westpac', lodged_on: today() });
    expect(Number(l.lodged_for)).toBe(800000);
    expect(l.splits[0]).toMatchObject({ name: 'Loan 1', purpose: 'Purchase', borrowers: [chris, mia] });
  });

  it('moving on the board moves the lodgement and dates the step on it and its splits', async () => {
    await move('Lodged', 'MIR');
    expect((await lodgements())[0]).toMatchObject({ status: 'MIR', mir_on: today() });
    await move('Lodged', 'Formal Approval');
    const [l] = await lodgements();
    expect(l).toMatchObject({ status: 'Formal Approval', formal_on: today() });
    expect(l.splits[0].formal_on).toBe(today());
  });

  it('changing the lodgement moves the board, logged like any status change', async () => {
    const [l] = await lodgements();
    expect((await req('PATCH', `/api/pipeline/lodgements/${l.id}`, { status: 'Settlement Booked', bookedOn: '2026-12-20' })).statusCode).toBe(200);
    expect(await record()).toMatchObject({ grp: 'Settled', status: 'Settlement Booked' });
    const log = (await db(P(), uid, `select to_grp, to_status from pipeline.status_change where record_id = $1 order by at desc limit 1`, [rec])).rows[0];
    expect(log).toEqual({ to_grp: 'Settled', to_status: 'Settlement Booked' });
  });

  it("the card's Lender and Settled follow the lodgement, and editing them on the card edits the lodgement", async () => {
    const [l] = await lodgements();
    await req('PATCH', `/api/pipeline/lodgements/${l.id}`, { lender: 'NAB', settledOn: '2026-12-21' });
    expect(await record()).toMatchObject({ lender: 'NAB', settled_on: '2026-12-21', grp: 'Settled', status: 'Settlement Booked' });   // dates alone don't move it
    await req('PATCH', `/api/pipeline/${rec}`, { lender: 'ANZ', settledOn: '2026-12-22' });
    const [after] = await lodgements();
    expect(after).toMatchObject({ lender: 'ANZ', settled_on: '2026-12-22' });
    expect(after.splits[0].settled_on).toBe('2026-12-22');
  });

  it('a declined lodgement keeps it in Lodgements as Declined; going live again starts Lodgement 2', async () => {
    const [l] = await lodgements();
    await req('PATCH', `/api/pipeline/lodgements/${l.id}`, { status: 'Declined', declinedOn: '2026-12-10' });
    expect(await record()).toMatchObject({ grp: 'Lodged', status: 'Declined' });
    await move('Lodged', 'Lodged');
    const ls = await lodgements();
    expect(ls.map((x: any) => [x.seq, x.status])).toEqual([[1, 'Declined'], [2, 'Lodged']]);
    expect(ls[1].lender).toBe('ANZ');
  });

  it('a deal moved back to Deals by hand stays there while an old lodgement gets a date', async () => {
    await move('Deal', 'On Hold');
    const [one] = await lodgements();
    await req('PATCH', `/api/pipeline/lodgements/${one.id}`, { mirOn: '2026-11-01' });
    expect(await record()).toMatchObject({ grp: 'Deal', status: 'On Hold' });
  });

  it('withdrawing the leading lodgement hands the lead to the one before it; Active Clients stay put', async () => {
    const [one, two] = await lodgements();
    await req('PATCH', `/api/pipeline/lodgements/${two.id}`, { status: 'Withdrawn' });
    expect(await record()).toMatchObject({ grp: 'Lodged', status: 'Declined' });   // Lodgement 1 leads again
    await db(P(), uid, `update pipeline.record set grp = 'Client', status = 'Up to Date' where id = $1`, [rec]);
    await req('PATCH', `/api/pipeline/lodgements/${one.id}`, { status: 'Settled' });
    expect(await record()).toMatchObject({ grp: 'Client', status: 'Up to Date' });
  });

  it('a qualified lead stays on the Leads board, marked with where it is now, counted once overall', async () => {
    await db(P(), uid, `update pipeline.record set grp = 'Deal', status = 'Docs Missing' where id = $1`, [rec]);
    const leads = (await req('GET', '/api/pipeline?grp=Lead')).json();
    expect(leads.find((r: any) => r.id === rec)).toMatchObject({ grp: 'Lead', status: 'Qualified', now: { grp: 'Deal', status: 'Docs Missing' } });
    const q = (await req('GET', '/api/pipeline?grp=Lead&status=Qualified')).json();
    expect(q.some((r: any) => r.id === rec)).toBe(true);
    expect((await req('GET', '/api/pipeline?grp=Lead&status=TBC')).json().some((r: any) => r.id === rec)).toBe(false);
    const all = (await req('GET', '/api/pipeline')).json().filter((r: any) => r.id === rec);
    expect(all).toHaveLength(1);
    expect(all[0].now).toBeUndefined();
    const groups = (await req('GET', '/api/pipeline/groups')).json();
    const st = groups.find((g: any) => g.key === 'Lead').statuses.find((s: any) => s.name === 'Qualified');
    expect(st.copies).toBeGreaterThanOrEqual(1);
    expect(groups.find((g: any) => g.key === 'Lodged').statuses.map((s: any) => s.name)).toEqual(['Lodged', 'MIR', 'Pre-Approved', 'Formal Approval', 'Declined']);
  });
});
