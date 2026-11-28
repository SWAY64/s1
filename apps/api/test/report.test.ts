import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';

// Reports: month-by-month numbers for a financial year. Built from made-up
// loans brought in through the importer; removed afterwards.
const env = process.env as Record<string, string>;
const WEB = env.WEB_ORIGIN;
let app: FastifyInstance;
let cookie = '';
let otherCookie = '';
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
const req = (method: string, url: string, payload?: unknown, who = cookie) =>
  app.inject({ method: method as any, url, headers: { cookie: who, ...(method === 'GET' ? {} : { origin: WEB }) }, ...(payload !== undefined ? { payload: payload as any } : {}) });
const wipe = async () => {
  await db(env.DATABASE_URL_PIPELINE, uid, 'delete from pipeline.record');
  await db(env.DATABASE_URL_CONTACTS, uid, 'delete from contacts.contact');
};
const load = async (kind: string, to: string, lines: string[]) => expect((await req('POST', `/api/${to}/import`, { kind, csv: lines.join('\n'), dryRun: false })).statusCode).toBe(200);

beforeAll(async () => {
  app = await buildServer();
  const user = async (email: string) => {
    const id = (await db(env.DATABASE_URL_CORE, null, `insert into core.users (email, name) values ($1, 'Report test') on conflict (email) do update set name = excluded.name returning id`, [email])).rows[0].id;
    return { id, cookie: 's1_session=' + encodeURIComponent(app.signCookie(JSON.stringify({ uid: id, exp: Date.now() + 600_000, su: 0 }))) };
  };
  const me = await user('report-test@s1.local');
  uid = me.id; cookie = me.cookie;
  otherCookie = (await user('other-test@s1.local')).cookie;
  await wipe();

  // Financial year 2025–26 runs 1 July 2025 to 30 June 2026.
  await load('referrers', 'contacts', ['Business,First Name,Last Name', 'Vq Realty,Vqref,Pct', 'Vq Legal,Vqref,Flat']);
  const pct = (await db(env.DATABASE_URL_CONTACTS, uid, `select id from contacts.contact where last_name = 'Pct'`)).rows[0].id;
  const flat = (await db(env.DATABASE_URL_CONTACTS, uid, `select id from contacts.contact where last_name = 'Flat'`)).rows[0].id;
  await db(env.DATABASE_URL_CONTACTS, uid, `insert into contacts.referral_terms (contact_id, fee_type, rate_pct, amount) values ($1, 'pct', 0.2, null), ($2, 'flat', null, 500)`, [pct, flat]);
  await load('leads', 'pipeline', [
    'Date,Client Name,Referrer,Deal Status',
    '30/06/2025,Vq Before,,TBC',              // the day before the year starts
    '01/07/2025,Vqa One,Vqref Pct,TBC',
    '15/07/2025,Vqb Two,Vqref Pct,Follow Up',
    '03/09/2025,Vqc Three,Vqref Flat,TBC',
    '20/12/2025,Vqd Four,,TBC',
    '30/06/2026,Vqe Five,,TBC',               // the last day of the year
    '01/07/2026,Vq After,,TBC',               // the day after it ends
  ]);
  await load('deals', 'pipeline', ['Date,Client Name,Deal Status', '20/08/2025,Vqf Six,Docs Missing']);
  await load('lodgements', 'pipeline', [
    'Client Name,Loan Amount,Lodgement Date,Referrer',
    'Vqa One,"$800,000",10/08/2025,Vqref Pct',
    'Vqb Two,"$1,200,000",25/09/2025,Vqref Pct',
    'Vqc Three,"$500,000",05/10/2025,Vqref Flat',
  ]);
  await load('settlements', 'pipeline', [
    'Client Name,Loan Amount,Settlement Date,Referrer,Referral Fee,Referral Paid Date',
    'Vqa One,800000,12/09/2025,Vqref Pct,,',
    'Vqb Two,1200000,30/10/2025,Vqref Pct,"$2,000",15/11/2025',
    'Vqc Three,500000,14/11/2025,Vqref Flat,,',
  ]);
});
afterAll(async () => { await wipe(); await app.close(); await closeAll(); });

describe('reports', () => {
  const report = async (fy?: number, who = cookie) => (await req('GET', `/api/pipeline/report${fy ? `?fy=${fy}` : ''}`, undefined, who)).json();
  //                   Jul Aug Sep Oct Nov Dec Jan Feb Mar Apr May Jun
  it('counts each month of the financial year, July to June', async () => {
    const r = await report(2025);
    expect(r.label).toBe('FY 2025–26');
    expect(r.months[0]).toBe('2025-07');
    expect(r.months[11]).toBe('2026-06');
    expect(r.rows.leads).toEqual([2, 1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1]);          // six in the year: the 30 June 2025 and 1 July 2026 ones fall outside
    expect(r.rows.deals).toEqual([0, 2, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0]);          // Six became a deal in Aug; One, Two, Three went past Leads when lodged
    expect(r.rows.lodgements).toEqual([0, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(r.rows.lodgedVolume).toEqual([0, 800000, 1200000, 500000, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(r.rows.settlements).toEqual([0, 0, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0]);
    expect(r.rows.settledVolume).toEqual([0, 0, 800000, 1200000, 500000, 0, 0, 0, 0, 0, 0, 0]);
  });

  it('neighbouring years hold only their own months', async () => {
    const before = await report(2024);
    expect(before.rows.leads).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);     // 30 June 2025
    expect(before.rows.settlements.reduce((a: number, b: number) => a + b, 0)).toBe(0);
    const after = await report(2026);
    expect(after.rows.leads[0]).toBe(1);                                         // 1 July 2026
    expect(after.years).toContain(2024);
    expect(after.years[0]).toBeGreaterThanOrEqual(2026);
  });

  it('works out referral fees owed and paid, from the record or the referrer’s terms', async () => {
    const r = await report(2025);
    // Owed: One (0.2% of $800,000 = $1,600) and Three ($500 flat). Paid: Two ($2,000, typed on the record).
    expect(r.fees).toEqual({ owedCount: 2, owed: 2100, paidCount: 1, paid: 2000 });
    const one = (await db(env.DATABASE_URL_PIPELINE, uid, `select id from pipeline.record where value = 800000`)).rows[0].id;
    await req('PATCH', `/api/pipeline/${one}`, { referralFeePayable: false });
    expect((await report(2025)).fees).toMatchObject({ owedCount: 1, owed: 500 });
  });

  it('ranks referrers by what settled', async () => {
    const r = await report(2025);
    expect(r.referrers).toEqual([
      { id: expect.any(String), name: 'Vqref Pct', leads: 2, settled: 2, volume: 2000000 },
      { id: expect.any(String), name: 'Vqref Flat', leads: 1, settled: 1, volume: 500000 },
    ]);
  });

  it('lists the records behind a number', async () => {
    const list = async (metric: string, from: string, to: string, who = cookie) => (await req('GET', `/api/pipeline/report/records?metric=${metric}&from=${from}&to=${to}`, undefined, who)).json();
    expect((await list('leads', '2025-07-01', '2025-08-01')).map((x: any) => [x.name, x.date])).toEqual([['Vqa One', '2025-07-01'], ['Vqb Two', '2025-07-15']]);
    expect((await list('deals', '2025-08-01', '2025-09-01')).map((x: any) => x.name).sort()).toEqual(['Vqa One', 'Vqf Six']);
    expect((await list('lodgements', '2025-07-01', '2025-10-01')).map((x: any) => [x.name, x.value, x.date])).toEqual([['Vqa One', '800000.00', '2025-08-10'], ['Vqb Two', '1200000.00', '2025-09-25']]);
    expect((await list('settlements', '2025-07-01', '2026-07-01')).map((x: any) => x.name)).toEqual(['Vqa One', 'Vqb Two', 'Vqc Three']);
    expect(await list('settlements', '2025-07-01', '2026-07-01', otherCookie)).toEqual([]);
    expect((await req('GET', '/api/pipeline/report/records?metric=secrets&from=2025-07-01&to=2025-08-01')).statusCode).toBe(400);
    expect((await req('GET', "/api/pipeline/report/records?metric=leads&from=2025-07-01'--&to=2025-08-01")).statusCode).toBe(400);
  });

  it('is private, and defaults to the current year', async () => {
    expect((await app.inject({ url: '/api/pipeline/report' })).statusCode).toBe(401);
    const other = await report(2025, otherCookie);
    expect(other.rows.leads.reduce((a: number, b: number) => a + b, 0)).toBe(0);
    expect(other.referrers).toEqual([]);
    const now = await report();
    expect(now.months).toHaveLength(12);
    expect(now.months).toContain(now.thisMonth);
    expect((await req('GET', '/api/pipeline/report?fy=abc')).statusCode).toBe(400);
  });
});
