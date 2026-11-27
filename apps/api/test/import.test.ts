import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';
import { parseCsv } from '../src/core/csv.js';
import { parseDate, parseMoney, parseBool, splitName, mobileKey, readSheet } from '../src/core/importing.js';

// Importing spreadsheet tabs. Every name here is made up. The tests run as
// their own user, whose rows are removed afterwards, so the workshop data is
// left as it was.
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
const post = (url: string, payload: unknown, who = cookie, origin = WEB) =>
  app.inject({ method: 'POST', url, headers: { cookie: who, origin }, payload: payload as any });
const contacts = (q: string, p: unknown[] = []) => db(env.DATABASE_URL_CONTACTS, uid, q, p).then((r) => r.rows);
const pipeline = (q: string, p: unknown[] = []) => db(env.DATABASE_URL_PIPELINE, uid, q, p).then((r) => r.rows);
const total = (r: any, label: RegExp) => r.totals.find((t: any) => label.test(t.label))?.n;
const wipe = async () => {
  await db(env.DATABASE_URL_PIPELINE, uid, 'delete from pipeline.record');
  await db(env.DATABASE_URL_CONTACTS, uid, 'delete from contacts.contact');
};

beforeAll(async () => {
  app = await buildServer();
  const user = async (email: string) => {
    const id = (await db(env.DATABASE_URL_CORE, null, `insert into core.users (email, name) values ($1, 'Import test') on conflict (email) do update set name = excluded.name returning id`, [email])).rows[0].id;
    return { id, cookie: 's1_session=' + encodeURIComponent(app.signCookie(JSON.stringify({ uid: id, exp: Date.now() + 600_000, su: 0 }))) };
  };
  const me = await user('import-test@s1.local');
  uid = me.id; cookie = me.cookie;
  otherCookie = (await user('other-test@s1.local')).cookie;
  await wipe();
});
afterAll(async () => { await wipe(); await app.close(); await closeAll(); });

describe('reading a sheet', () => {
  it('reads quoted cells, commas and line breaks inside cells, and doubled quotes', () => {
    expect(parseCsv('﻿a,b,c\r\n"1, one","two\nlines","say ""hi"""\r\n,,\r\nlast,,x')).toEqual([
      ['a', 'b', 'c'], ['1, one', 'two\nlines', 'say "hi"'], ['', '', ''], ['last', '', 'x']]);
    expect(parseCsv('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseCsv('a;b\n1;2')).toEqual([['a', 'b'], ['1', '2']]);
  });

  it('finds the heading row even under a title row, and keeps sheet row numbers', () => {
    const s = readSheet('My leads,,\n,,\nDate,Client Name,Deal Status\n1/2/2026,Zq One,TBC\n,,\n2/2/2026,Zq Two,', [
      { key: 'received', label: 'Date received', aliases: ['Date'] }, { key: 'clientName', label: 'Client name', aliases: [] }, { key: 'status', label: 'Status', aliases: ['Deal Status'] }]);
    expect(s.headerLine).toBe(3);
    expect(s.mapping).toEqual(['received', 'clientName', 'status']);
    expect(s.rows.map((r) => r.line)).toEqual([4, 6]);
    expect(s.rows[1].v).toEqual({ received: '2/2/2026', clientName: 'Zq Two' });
  });

  it('reads dates the Australian way, and refuses dates that do not exist', () => {
    const today = new Date(2026, 10, 27);
    const d = (s: string, dayFirst = true) => parseDate(s, dayFirst, today).iso;
    expect(d('12/11/2026')).toBe('2026-11-12');
    expect(d('12/11/2026', false)).toBe('2026-12-11');
    expect(d('25/12/26')).toBe('2026-12-25');
    expect(d('12/25/2026')).toBe('2026-12-25');          // only one order is possible
    expect(d('3-Nov-2025')).toBe('2025-11-03');
    expect(d('3 November 2025')).toBe('2025-11-03');
    expect(d('Nov 3, 2025')).toBe('2025-11-03');
    expect(d('Tue, 3 Nov 2025')).toBe('2025-11-03');
    expect(d('2026-01-05')).toBe('2026-01-05');
    expect(d('5/1/2026 14:30:00')).toBe('2026-01-05');
    expect(d('45658')).toBe('2025-01-01');               // how a sheet stores a date
    expect(d('31/02/2026')).toBeNull();
    expect(d('soon')).toBeNull();
    expect(d('')).toBeNull();
    // No year in the sheet: the most recent one that isn't in the future.
    expect(parseDate('12 Nov', true, today)).toEqual({ iso: '2026-11-12', assumedYear: true });
    expect(parseDate('5-Dec', true, today)).toEqual({ iso: '2025-12-05', assumedYear: true });
    expect(parseDate('27/11', true, today)).toEqual({ iso: '2026-11-27', assumedYear: true });
  });

  it('reads amounts, ticks, names and phone numbers as people type them', () => {
    expect(parseMoney('$1,060,000')).toBe(1060000);
    expect(parseMoney('1.06M')).toBe(1060000);
    expect(parseMoney('850k')).toBe(850000);
    expect(parseMoney(' 1200.50 ')).toBe(1200.5);
    expect(parseMoney('TBC')).toBeNull();
    expect(parseMoney('-500')).toBeNull();
    expect([parseBool('Yes'), parseBool('TRUE'), parseBool('x'), parseBool(''), parseBool('No'), parseBool('15% of upfront')]).toEqual([true, true, true, false, false, null]);
    expect(splitName('Zqa Alpha')).toEqual({ first: 'Zqa', last: 'Alpha' });
    expect(splitName('Zqb & Zqc Beta')).toEqual({ first: 'Zqb & Zqc', last: 'Beta' });
    expect(splitName('Beta, Zqb')).toEqual({ first: 'Zqb', last: 'Beta' });
    expect(splitName('Cher')).toEqual({ first: 'Cher', last: '' });
    expect([mobileKey('0412 345 678'), mobileKey('+61 412 345 678'), mobileKey('412345678')]).toEqual(['0412345678', '0412345678', '0412345678']);
  });
});

const REFERRERS = [
  'Business,State,Suburb,In Effi,First Name,Last Name,Mobile,Email,Ref. Fee Conf.,Status,Notes,Industry,Category',
  'Zq Realty,NSW,Manly,Yes,Zqref,One,412345678,ZQREF.ONE@example.test,Yes,Active,"Met at an open home, keen",Real estate,Sales agent',
  'Zq Conveyancing,VIC,Carlton,No,Zqref,Two,0400 111 222,not-an-email,,Prospect,,Legal,Conveyancer',
  'Zq Accounting,QLD,,,,,,,15% of upfront,,,Accounting,',
  ',,,,,,,,,,only a note,,',
].join('\n');

describe('importing contacts (Referrers, Services, Network)', () => {
  it('needs a signed-in user, the right origin and a known kind', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/contacts/import', headers: { origin: WEB }, payload: { kind: 'referrers', csv: REFERRERS } })).statusCode).toBe(401);
    expect((await post('/api/contacts/import', { kind: 'referrers', csv: REFERRERS }, cookie, 'https://evil.example')).statusCode).toBe(403);
    expect((await post('/api/contacts/import', { kind: 'everyone', csv: REFERRERS })).statusCode).toBe(400);
    expect((await post('/api/contacts/import', { kind: 'referrers', csv: REFERRERS, extra: 1 })).statusCode).toBe(400);
    expect((await post('/api/pipeline/import', { kind: 'leads', csv: 'x'.repeat(6 * 1024 * 1024) })).statusCode).toBe(413);
  });

  it('previews without writing anything', async () => {
    const r = (await post('/api/contacts/import', { kind: 'referrers', csv: REFERRERS })).json();
    expect(r.dryRun).toBe(true);
    expect(r.mapping).toEqual(['business', 'state', 'suburb', 'inEffi', 'firstName', 'lastName', 'mobile', 'email', 'refFee', 'status', 'notes', 'industry', 'category']);
    expect(total(r, /New contacts/)).toBe(3);
    expect(total(r, /left out/)).toBe(1);
    expect(r.warnings.map((w: any) => w.line)).toEqual([3, 5]);       // the bad email, and the row with no name
    expect(r.rows[0]).toEqual({ line: 2, name: 'Zqref One', action: 'New', detail: 'Zq Realty' });
    expect(await contacts('select 1 from contacts.contact')).toHaveLength(0);
  });

  it('imports, with every field in the right place', async () => {
    const r = (await post('/api/contacts/import', { kind: 'referrers', csv: REFERRERS, dryRun: false })).json();
    expect(total(r, /New contacts/)).toBe(3);
    expect(r.batch).toMatch(/^[0-9a-f-]{36}$/);
    const one = (await contacts(`select c.*, (select array_agg(badge) from contacts.badge b where b.contact_id = c.id) as badges,
      (select row_to_json(t) from contacts.referral_terms t where t.contact_id = c.id) as terms from contacts.contact c where last_name = 'One'`))[0];
    expect(one).toMatchObject({
      first_name: 'Zqref', business: 'Zq Realty', state: 'NSW', suburb: 'Manly', in_effi: true, mobile: '0412345678',
      email: 'zqref.one@example.test', status: 'Active', notes: 'Met at an open home, keen', industry: 'Real estate', category: 'Sales agent',
      badges: ['Referrer'], import_batch: r.batch, email_consent: false,
    });
    expect(one.terms).toMatchObject({ fee_type: 'tbc', agreement: true });
    const two = (await contacts(`select email, mobile from contacts.contact where last_name = 'Two'`))[0];
    expect(two).toEqual({ email: null, mobile: '0400 111 222' });
    const biz = (await contacts(`select c.first_name, c.business, t.agreement, t.notes from contacts.contact c join contacts.referral_terms t on t.contact_id = c.id where c.business = 'Zq Accounting'`))[0];
    expect(biz).toEqual({ first_name: 'Zq Accounting', business: 'Zq Accounting', agreement: false, notes: '15% of upfront' });
  });

  it('importing the same file again adds nobody, and never overwrites what is there', async () => {
    await contacts(`update contacts.contact set suburb = 'Dee Why', industry = null where last_name = 'One'`);
    const r = (await post('/api/contacts/import', { kind: 'referrers', csv: REFERRERS, dryRun: false })).json();
    expect(total(r, /New contacts/)).toBe(0);
    expect(total(r, /Already in S1/)).toBe(3);
    expect(await contacts('select 1 from contacts.contact')).toHaveLength(3);
    expect((await contacts(`select suburb, industry from contacts.contact where last_name = 'One'`))[0]).toEqual({ suburb: 'Dee Why', industry: 'Real estate' });
  });

  it('a person in two tabs is one contact with two badges', async () => {
    const csv = 'Business,Location,First Name,Last Name,Mobile,Phone,Email,Status,Notes,Industry,Category\nZq Realty,Northern Beaches,Zqref,One,,02 9999 0000,,,,,\nZq Pest,Manly,Zqsvc,Three,0400 333 444,,,,,Inspections,Building & pest';
    const r = (await post('/api/contacts/import', { kind: 'services', csv, dryRun: false })).json();
    expect(total(r, /New contacts/)).toBe(1);
    expect(total(r, /Already in S1/)).toBe(1);
    const one = (await contacts(`select phone, location, (select array_agg(badge order by badge) from contacts.badge b where b.contact_id = c.id) as badges from contacts.contact c where last_name = 'One'`))[0];
    expect(one).toEqual({ phone: '02 9999 0000', location: 'Northern Beaches', badges: ['Referrer', 'Service'] });
  });

  it('says what to fix when no column holds a name, and refuses to import like that', async () => {
    const csv = 'Thing,Other\na,b';
    const r = (await post('/api/contacts/import', { kind: 'network', csv })).json();
    expect(r.problem).toMatch(/name/);
    expect((await post('/api/contacts/import', { kind: 'network', csv, dryRun: false })).statusCode).toBe(400);
    // Choosing the column by hand fixes it.
    const fixed = (await post('/api/contacts/import', { kind: 'network', csv, mapping: ['fullName', null] })).json();
    expect(fixed.problem).toBeUndefined();
    expect(total(fixed, /New contacts/)).toBe(1);
  });
});

const LEADS = [
  'Date,Client Name,Support,Source,Referrer,Comments,Deal Status,Priority',
  '03/11/2026,Zqa Alpha,Kim,Referral,Zqref One,Wants a pre-approval before Christmas,Follow Up,Fast Track',
  '04/11/2026,Zqb & Zqc Beta,,Website,Nobody Known,,Attempt 3,',
  '05/11/2026,Zqd Gamma,,,Zq Realty,,Weird Status,Low',
  ',,,,,an orphan comment,,',
].join('\n');

describe('importing the pipeline (Leads, Deals, Lodgements, Settlements)', () => {
  // Contacts live in another schema that the pipeline login can't read, so look the id up first.
  const rec = async (name: string) => {
    const id = (await contacts(`select id from contacts.contact where first_name || ' ' || last_name = $1`, [name]))[0]?.id;
    return pipeline(`select r.*, r.received_on::text as received, r.lodged_on::text as lodged, r.settled_on::text as settled
      from pipeline.record r where r.contact_id = $1 order by r.lodged_on nulls last, r.value desc nulls last`, [id]);
  };
  const badges = async (name: string) => (await contacts(`select array_agg(b.badge order by b.badge) as b from contacts.badge b join contacts.contact c on c.id = b.contact_id where c.first_name || ' ' || c.last_name = $1`, [name]))[0].b;

  it('previews leads: statuses matched, nothing written', async () => {
    const r = (await post('/api/pipeline/import', { kind: 'leads', csv: LEADS })).json();
    expect(r.mapping).toEqual(['received', 'clientName', 'creditAnalyst', 'source', 'referrer', 'comments', 'status', 'bucket']);
    expect(total(r, /New records/)).toBe(3);
    expect(total(r, /Clients to add/)).toBe(3);
    expect(total(r, /Referrers not found/)).toBe(1);
    expect(total(r, /left out/)).toBe(1);
    expect(Object.fromEntries(r.statusValues.map((s: any) => [s.value, s.to]))).toEqual({ 'Follow Up': 'Lead|Follow Up', 'Attempt 3': 'Lead|Attempting', 'Weird Status': 'Lead|TBC' });
    expect(r.rows[1]).toEqual({ line: 3, name: 'Zqb & Zqc Beta', action: 'New', detail: 'Leads · Attempting' });
    expect(r.warnings.some((w: any) => /bucket/.test(w.text) && w.line === 4)).toBe(true);
    expect(await pipeline('select 1 from pipeline.record')).toHaveLength(0);
    expect(await contacts(`select 1 from contacts.contact where last_name in ('Alpha', 'Beta', 'Gamma')`)).toHaveLength(0);
  });

  it('imports leads: statuses, attempts, buckets, referrers, comments and dated history', async () => {
    const r = (await post('/api/pipeline/import', { kind: 'leads', csv: LEADS, dryRun: false, statusMap: { 'Weird Status': 'Lead|On Hold' } })).json();
    expect(total(r, /New records/)).toBe(3);
    const [a] = await rec('Zqa Alpha');
    expect(a).toMatchObject({ grp: 'Lead', status: 'Follow Up', bucket: 'Fast-Track', source: 'Referral', credit_analyst: 'Kim', received: '2026-11-03', import_batch: r.batch });
    const ref = (await contacts(`select id from contacts.contact where last_name = 'One'`))[0].id;
    expect(a.referrer_contact_id).toBe(ref);
    expect(await contacts(`select label from contacts.relationship where to_id = $1`, [ref])).toEqual([{ label: 'Referred by' }, { label: 'Referred by' }]);
    expect((await pipeline('select body from pipeline.note where record_id = $1', [a.id])).map((n: any) => n.body)).toEqual(['Wants a pre-approval before Christmas']);
    expect((await pipeline(`select from_grp, to_grp, to_status, (at at time zone 'Australia/Sydney')::date::text as day from pipeline.status_change where record_id = $1`, [a.id]))[0])
      .toEqual({ from_grp: null, to_grp: 'Lead', to_status: 'Follow Up', day: '2026-11-03' });

    const [bb] = await rec('Zqb & Zqc Beta');
    expect(bb).toMatchObject({ status: 'Attempting', call_attempts: 3, bucket: null, referrer_contact_id: null });
    expect((await pipeline('select body from pipeline.note where record_id = $1', [bb.id])).map((n: any) => n.body)).toEqual(['Referrer in the sheet: Nobody Known']);
    const [g] = await rec('Zqd Gamma');
    expect(g).toMatchObject({ status: 'On Hold', bucket: null, referrer_contact_id: ref });   // matched by business name
    expect(await badges('Zqa Alpha')).toEqual(['Lead']);
  });

  it('importing the same leads again adds nothing', async () => {
    const r = (await post('/api/pipeline/import', { kind: 'leads', csv: LEADS, dryRun: false })).json();
    expect(total(r, /New records/)).toBe(0);
    expect(total(r, /Already in S1/)).toBe(3);
    expect(await pipeline('select 1 from pipeline.record')).toHaveLength(3);
    expect(await pipeline('select 1 from pipeline.note')).toHaveLength(2);
  });

  const LODGED = [
    'Client Name,Loan Amount,Credit Analyst,Broker,Lender,Lodgement Date,Lead Source,Referrer',
    'Zqa Alpha,"$850,000",Kim,Sam,Zq Bank,10/11/2026,Referral,Zqref One',
    'Zqa Alpha,"$300,000",Kim,Sam,Zq Bank,12/11/2026,Referral,Zqref One',
    'Zqe Delta,1.2M,Lee,Sam,Zq Credit Union,13/11/2026,Website,',
  ].join('\n');

  it('a lodgement moves the client’s lead forward instead of adding a second record', async () => {
    const preview = (await post('/api/pipeline/import', { kind: 'lodgements', csv: LODGED })).json();
    expect([total(preview, /New records/), total(preview, /move forward/), total(preview, /Clients to add/)]).toEqual([2, 1, 1]);
    expect(preview.rows[0]).toEqual({ line: 2, name: 'Zqa Alpha', action: 'Move forward', detail: 'Leads · Follow Up → Lodgements · Lodged' });
    expect((await rec('Zqa Alpha'))[0].grp).toBe('Lead');   // the preview changed nothing

    const r = (await post('/api/pipeline/import', { kind: 'lodgements', csv: LODGED, dryRun: false })).json();
    expect([total(r, /New records/), total(r, /moved forward/)]).toEqual([2, 1]);
    const alpha = await rec('Zqa Alpha');
    expect(alpha).toHaveLength(2);                           // two loans: one moved forward, one new
    expect(alpha[0]).toMatchObject({ grp: 'Lodged', status: 'Lodged', value: '850000.00', lodged: '2026-11-10', lender: 'Zq Bank', broker: 'Sam', received: '2026-11-03', bucket: 'Fast-Track' });
    expect(alpha[1]).toMatchObject({ grp: 'Lodged', value: '300000.00', lodged: '2026-11-12', received: '2026-11-12' });
    expect((await pipeline(`select from_status, to_grp, (at at time zone 'Australia/Sydney')::date::text as day from pipeline.status_change where record_id = $1 order by id`, [alpha[0].id])))
      .toEqual([{ from_status: null, to_grp: 'Lead', day: '2026-11-03' }, { from_status: 'Follow Up', to_grp: 'Lodged', day: '2026-11-10' }]);
    expect(await badges('Zqa Alpha')).toEqual(['Deal']);     // no longer a Lead
    expect((await rec('Zqe Delta'))[0]).toMatchObject({ grp: 'Lodged', value: '1200000.00', credit_analyst: 'Lee' });
    expect(await badges('Zqe Delta')).toEqual(['Deal']);
  });

  const SETTLED = [
    'Client Name,Loan Amount,Settlement Date,Loan ID,Lender,Referrer,Referral Fee,Lead Source,Referral Paid Date',
    'Zqa Alpha,850000,20/11/2026,LN-0001,Zq Bank,Zqref One,"$1,200",Referral,25/11/2026',
    'Zqf Epsilon,500000,21/11/2026,LN-0002,Zq Bank,,,Website,',
  ].join('\n');

  it('a settlement moves the matching lodgement forward, and leaves the Loan ID out unless chosen', async () => {
    const preview = (await post('/api/pipeline/import', { kind: 'settlements', csv: SETTLED })).json();
    expect(preview.mapping[3]).toBeNull();                   // Loan ID is not picked automatically
    const r = (await post('/api/pipeline/import', { kind: 'settlements', csv: SETTLED, dryRun: false })).json();
    expect([total(r, /New records/), total(r, /moved forward/)]).toEqual([1, 1]);
    const alpha = await rec('Zqa Alpha');
    expect(alpha).toHaveLength(2);
    expect(alpha[0]).toMatchObject({ grp: 'Settled', status: 'Settled', value: '850000.00', settled: '2026-11-20', lodged: '2026-11-10', referral_fee: '1200.00', loan_id: null });
    expect(alpha[1]).toMatchObject({ grp: 'Lodged', value: '300000.00', settled: null });   // the other loan is untouched
    expect(await badges('Zqa Alpha')).toEqual(['Client']);

    // Choosing the Loan ID column brings it in, without adding records.
    const mapping = [...preview.mapping]; mapping[3] = 'loanId';
    const again = (await post('/api/pipeline/import', { kind: 'settlements', csv: SETTLED, dryRun: false, mapping })).json();
    expect([total(again, /New records/), total(again, /moved forward/), total(again, /Already in S1/)]).toEqual([0, 0, 2]);
    expect((await rec('Zqa Alpha'))[0].loan_id).toBe('LN-0001');
  });

  it('tabs imported out of order still end up as one record per loan', async () => {
    const csv = 'Client Name,Loan Amount,Credit Analyst,Broker,Lender,Lodgement Date,Lead Source,Referrer\nZqf Epsilon,500000,Lee,Sam,Zq Bank,02/11/2026,Website,';
    const r = (await post('/api/pipeline/import', { kind: 'lodgements', csv, dryRun: false })).json();
    expect([total(r, /New records/), total(r, /moved forward/), total(r, /Already in S1/)]).toEqual([0, 0, 1]);
    const eps = await rec('Zqf Epsilon');
    expect(eps).toHaveLength(1);
    expect(eps[0]).toMatchObject({ grp: 'Settled', lodged: '2026-11-02', settled: '2026-11-21', credit_analyst: 'Lee' });
  });

  it('moving a record by hand dates it too', async () => {
    const [g] = await rec('Zqd Gamma');
    const move = (grp: string, status: string) => app.inject({ method: 'PATCH', url: `/api/pipeline/${g.id}/status`, headers: { cookie, origin: WEB }, payload: { grp, status } });
    expect((await move('Lodged', 'Lodged')).statusCode).toBe(200);
    expect((await move('Settled', 'Settlement Booked')).statusCode).toBe(200);
    let now = (await rec('Zqd Gamma'))[0];
    expect(now.lodged).not.toBeNull();
    expect(now.settled).toBeNull();                          // booked isn't settled
    expect((await move('Settled', 'Settled')).statusCode).toBe(200);
    now = (await rec('Zqd Gamma'))[0];
    expect(now.settled).toBe(now.lodged);
    const got = (await app.inject({ url: `/api/pipeline/${g.id}`, headers: { cookie } })).json();
    expect(got).toMatchObject({ lodged_on: now.lodged, settled_on: now.settled, loan_id: null });
  });

  it('nobody else can see or match what was imported', async () => {
    const r = (await post('/api/pipeline/import', { kind: 'leads', csv: LEADS }, otherCookie)).json();
    expect([total(r, /New records/), total(r, /Clients to add/), total(r, /Already in S1/)]).toEqual([3, 3, 0]);
    expect(total(r, /Referrers not found/)).toBe(3);
    const c = (await post('/api/contacts/import', { kind: 'referrers', csv: REFERRERS }, otherCookie)).json();
    expect(total(c, /Already in S1/)).toBe(0);
  });

  it('the audit log records the import with counts only, never names', async () => {
    const rows = (await db(env.DATABASE_URL_CORE, null, `select module, action, detail from core.audit_log where user_id = $1 and action like 'import%' order by id`, [uid])).rows;
    expect(rows.length).toBeGreaterThanOrEqual(6);
    const text = JSON.stringify(rows);
    for (const secret of ['Zqa', 'Alpha', 'Zq Realty', 'example.test', 'LN-0001', '850000']) expect(text).not.toContain(secret);
    expect(rows.find((x: any) => x.module === 'pipeline').detail).toMatchObject({ kind: 'leads', added: 3, moved: 0, same: 0, skipped: 1 });
  });
});
