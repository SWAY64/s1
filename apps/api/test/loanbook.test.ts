import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';

// Loan Book step 4: the Loan Book page's three tallies. Own made-up people and opportunity, removed afterwards.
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
  chris = await person('Bookchris'); mia = await person('Bookmia');
  rec = (await db(P(), uid, `insert into pipeline.record (owner_id, contact_id, grp, status, value, purpose, lender) values ($1, $2, 'Deal', 'Preparing Lodgement', 800000, 'Purchase', 'Westpac') returning id`, [uid, chris])).rows[0].id;
  await db(P(), uid, `insert into pipeline.co_applicant (record_id, contact_id) values ($1, $2)`, [rec, mia]);
});
afterAll(async () => {
  await db(P(), uid, 'delete from pipeline.record where id = $1', [rec]);
  await db(env.DATABASE_URL_CONTACTS, uid, 'delete from contacts.contact where id = any($1::uuid[])', [[chris, mia]]);
  await app.close(); await closeAll();
});

const book = async () => (await req('GET', '/api/loanbook')).json();

describe('the Loan Book', () => {
  it('lists a qualified opportunity and its lodgement, with both applicants in the name', async () => {
    await move('Lodged', 'Lodged');
    const b = await book();
    expect(b.qualified.find((x: any) => x.id === rec)).toMatchObject({ name: 'Zz Bookchris & Zz', date: today(), value: 800000, grp: 'Lodged' });
    const l = b.lodgements.find((x: any) => x.recordId === rec);
    expect(l).toMatchObject({ seq: 1, lender: 'Westpac', status: 'Lodged', lodgedFor: 800000, date: today(), approved: null });
    expect(l.splits).toHaveLength(1);
    expect(b.settlements.find((x: any) => x.recordId === rec)).toBeUndefined();
  });

  it('lists each settled split on its own, with its settled amount; Approved is the splits added up', async () => {
    const [l] = await lodgements();
    await req('PATCH', `/api/pipeline/splits/${l.splits[0].id}`, { approvedAmount: 500000, settledAmount: 495000 });
    const s2 = (await req('POST', `/api/pipeline/lodgements/${l.id}/splits`, { name: 'Top-up', borrowers: [chris] })).json();
    await req('PATCH', `/api/pipeline/splits/${s2.id}`, { approvedAmount: 300000, settledOn: '2026-11-03' });
    await req('PATCH', `/api/pipeline/lodgements/${l.id}`, { status: 'Settled', settledOn: '2026-11-02' });
    const b = await book();
    expect(b.lodgements.find((x: any) => x.recordId === rec)).toMatchObject({ approved: 800000, status: 'Settled' });
    const mine = b.settlements.filter((x: any) => x.recordId === rec);
    expect(mine).toHaveLength(2);
    expect(mine.find((x: any) => x.split === 'Loan 1')).toMatchObject({ amount: 495000, borrowers: ['Zz', 'Zz'] });
    expect(mine.find((x: any) => x.split === 'Top-up')).toMatchObject({ amount: null, approved: 300000, borrowers: ['Zz'] });
  });

  it('drops a removed lodgement (and its settlements), and shows nothing of another user', async () => {
    const [l] = await lodgements();
    await req('DELETE', `/api/pipeline/lodgements/${l.id}`);
    const b = await book();
    expect(b.lodgements.find((x: any) => x.recordId === rec)).toBeUndefined();
    expect(b.settlements.find((x: any) => x.recordId === rec)).toBeUndefined();
    expect(b.qualified.find((x: any) => x.id === rec)).toBeDefined();   // qualified for ever
    expect((await app.inject({ method: 'GET', url: '/api/loanbook' })).statusCode).toBe(401);
  });
});
