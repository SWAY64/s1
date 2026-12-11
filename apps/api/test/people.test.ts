import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';

// Search, New lead and the contact panel. Made-up people only; the tests run
// as their own user and remove everything afterwards.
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
const contacts = (q: string, p: unknown[] = []) => db(env.DATABASE_URL_CONTACTS, uid, q, p).then((r) => r.rows);
const pipeline = (q: string, p: unknown[] = []) => db(env.DATABASE_URL_PIPELINE, uid, q, p).then((r) => r.rows);
const wipe = async () => {
  await db(env.DATABASE_URL_PIPELINE, uid, 'delete from pipeline.record');
  await db(env.DATABASE_URL_CONTACTS, uid, 'delete from contacts.contact');
};
let referrer = '';

beforeAll(async () => {
  app = await buildServer();
  const user = async (email: string) => {
    const id = (await db(env.DATABASE_URL_CORE, null, `insert into core.users (email, name) values ($1, 'People test') on conflict (email) do update set name = excluded.name returning id`, [email])).rows[0].id;
    return { id, cookie: 's1_session=' + encodeURIComponent(app.signCookie(JSON.stringify({ uid: id, exp: Date.now() + 600_000, su: 0 }))) };
  };
  const me = await user('people-test@s1.local');
  uid = me.id; cookie = me.cookie;
  otherCookie = (await user('other-test@s1.local')).cookie;
  await wipe();
  referrer = (await req('POST', '/api/contacts', { firstName: 'Yqref', lastName: 'Harbour', business: 'Yq Realty 100%', mobile: '0411 222 333', email: 'yqref@example.test', badges: ['Referrer'] })).json().id;
});
afterAll(async () => { await wipe(); await app.close(); await closeAll(); });

describe('new lead', () => {
  let recordId = '';
  let contactId = '';

  it('adds the person and a lead in one go, linked to the referrer', async () => {
    const r = await req('POST', '/api/pipeline/leads', { firstName: 'Yqa', lastName: 'Marlow', mobile: '0400 555 666', email: '', source: 'Referral', referrerId: referrer, note: 'Rang about a pre-approval' });
    expect(r.statusCode).toBe(201);
    ({ id: recordId, contactId } = r.json());
    const rec = (await pipeline('select grp, status, source, referrer_contact_id, received_on = current_date as today from pipeline.record where id = $1', [recordId]))[0];
    expect(rec).toEqual({ grp: 'Lead', status: 'NEW!', source: 'Referral', referrer_contact_id: referrer, today: true });
    const c = (await contacts(`select first_name, last_name, mobile, email, email_consent, (select array_agg(badge) from contacts.badge where contact_id = c.id) as badges from contacts.contact c where id = $1`, [contactId]))[0];
    expect(c).toEqual({ first_name: 'Yqa', last_name: 'Marlow', mobile: '0400 555 666', email: null, email_consent: false, badges: ['Lead'] });
    expect(await contacts('select label from contacts.relationship where from_id = $1 and to_id = $2', [contactId, referrer])).toEqual([{ label: 'Referred by' }]);
    const activity = (await req('GET', `/api/pipeline/${recordId}/activity`)).json();
    expect(activity.map((a: any) => a.kind).sort()).toEqual(['note', 'status']);
    expect((await req('GET', `/api/pipeline/${recordId}`)).json()).toMatchObject({ name: 'Yqa Marlow', referrer: 'Yqref Harbour' });
  });

  it('a second lead for someone already in S1 reuses their contact', async () => {
    const r = await req('POST', '/api/pipeline/leads', { contactId, source: 'Returning client' });
    expect(r.statusCode).toBe(201);
    expect(r.json().contactId).toBe(contactId);
    expect(await contacts(`select 1 from contacts.contact where last_name = 'Marlow'`)).toHaveLength(1);
    expect(await pipeline('select 1 from pipeline.record where contact_id = $1', [contactId])).toHaveLength(2);
  });

  it('refuses a lead with no name, extra fields, a bad email, or someone else’s people', async () => {
    expect((await req('POST', '/api/pipeline/leads', { mobile: '0400 000 000' })).statusCode).toBe(400);
    expect((await req('POST', '/api/pipeline/leads', { firstName: 'Yqx', grp: 'Settled' })).statusCode).toBe(400);
    expect((await req('POST', '/api/pipeline/leads', { firstName: 'Yqx', email: 'nope' })).statusCode).toBe(400);
    expect((await req('POST', '/api/pipeline/leads', { firstName: 'Yqx', referrerId: referrer }, otherCookie)).statusCode).toBe(400);
    expect((await req('POST', '/api/pipeline/leads', { contactId }, otherCookie)).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/pipeline/leads', headers: { origin: WEB }, payload: { firstName: 'Yqx' } })).statusCode).toBe(401);
    expect(await contacts(`select 1 from contacts.contact where first_name = 'Yqx'`)).toHaveLength(0);
  });

  it('lists a person’s own loans and the ones they referred', async () => {
    const own = (await req('GET', `/api/pipeline?contact=${contactId}`)).json();
    expect(own.map((r: any) => r.name)).toEqual(['Yqa Marlow', 'Yqa Marlow']);
    const referred = (await req('GET', `/api/pipeline?referrer=${referrer}`)).json();
    expect(referred).toHaveLength(1);
    expect(referred[0]).toMatchObject({ id: recordId, name: 'Yqa Marlow', status: 'NEW!' });
    expect((await req('GET', `/api/pipeline?referrer=${referrer}`, undefined, otherCookie)).json()).toEqual([]);
    expect((await req('GET', '/api/pipeline?contact=not-an-id')).statusCode).toBe(400);
  });
});

describe('search', () => {
  const names = async (q: string, who = cookie) => (await req('GET', `/api/search?q=${encodeURIComponent(q)}`, undefined, who)).json().map((p: any) => p.name);

  it('finds people by name, business, email or phone, with their records', async () => {
    expect(await names('marl')).toEqual(['Yqa Marlow']);
    expect(await names('yqa marlow')).toEqual(['Yqa Marlow']);
    expect(await names('yq realty')).toEqual(['Yqref Harbour']);
    expect(await names('yqref@example')).toEqual(['Yqref Harbour']);
    expect(await names('0400555')).toEqual(['Yqa Marlow']);
    expect(await names('0411 222')).toEqual(['Yqref Harbour']);
    const hit = (await req('GET', '/api/search?q=marlow')).json()[0];
    expect(hit.badges).toEqual(['Lead']);
    expect(hit.records).toHaveLength(2);
    expect(hit.records[0]).toMatchObject({ grp: 'Lead', grpLabel: 'Leads', status: 'NEW!' });
    expect((await req('GET', '/api/search?q=harbour')).json()[0]).toMatchObject({ badges: ['Referrer'], business: 'Yq Realty 100%', records: [] });
    expect((await req('GET', '/api/search?q=yq&badge=Referrer')).json().map((p: any) => p.name)).toEqual(['Yqref Harbour']);
  });

  it('matches a batch of names at once, and says who already has a Fact Find', async () => {
    const r = await req('POST', '/api/search/match', { names: ['Yqa Marlow', 'yqref harbour', 'Nobody Atall', 'x', 'Yqa Marlow'] });
    expect(r.statusCode).toBe(200);
    const m = r.json();
    expect(Object.keys(m).sort()).toEqual(['Nobody Atall', 'Yqa Marlow', 'x', 'yqref harbour']);
    expect(m['Yqa Marlow'][0]).toMatchObject({ name: 'Yqa Marlow' });
    expect(m['Yqa Marlow'][0].records.map((x: any) => x.hasNotes)).toEqual([false, false]);
    expect(m['yqref harbour'][0]).toMatchObject({ name: 'Yqref Harbour', records: [] });
    expect([m['Nobody Atall'], m.x]).toEqual([[], []]);
    expect(m['Yqa Marlow'][0].hasNotes).toBe(false);
    await req('PUT', `/api/contacts/${m['Yqa Marlow'][0].id}/fact-find`, { html: '<p>made-up</p>' });
    const again = (await req('POST', '/api/search/match', { names: ['Yqa Marlow'] })).json();
    expect(again['Yqa Marlow'][0].hasNotes).toBe(true);
    expect((await req('POST', '/api/search/match', { names: ['Yqa Marlow'] }, otherCookie)).json()).toEqual({ 'Yqa Marlow': [] });
    expect((await app.inject({ method: 'POST', url: '/api/search/match', headers: { origin: WEB }, payload: { names: [] } })).statusCode).toBe(401);
    expect((await req('POST', '/api/search/match', { names: Array.from({ length: 601 }, (_, i) => 'n' + i) })).statusCode).toBe(400);
  });

  it('treats % and _ as ordinary characters, needs two letters, and stays private', async () => {
    expect(await names('100%')).toEqual(['Yqref Harbour']);
    expect(await names('%%')).toEqual([]);
    expect(await names('__')).toEqual([]);
    expect((await req('GET', '/api/search?q=y')).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/search?q=marlow' })).statusCode).toBe(401);
    expect(await names('marlow', otherCookie)).toEqual([]);
    expect(await names("'; drop table contacts.contact; --")).toEqual([]);
    expect(await contacts('select 1 from contacts.contact')).toHaveLength(2);
  });
});

describe('the contact itself', () => {
  it('adds and removes badges, only the kinds that are set by hand', async () => {
    expect((await req('POST', `/api/contacts/${referrer}/badges`, { add: ['Service', 'Network'] })).statusCode).toBe(200);
    expect((await req('GET', `/api/contacts/${referrer}`)).json().badges).toEqual(['Network', 'Referrer', 'Service']);
    expect((await req('POST', `/api/contacts/${referrer}/badges`, { remove: ['Service', 'Network'] })).statusCode).toBe(200);
    expect((await req('GET', `/api/contacts/${referrer}`)).json().badges).toEqual(['Referrer']);
    expect((await req('POST', `/api/contacts/${referrer}/badges`, { add: ['Client'] })).statusCode).toBe(400);
    expect((await req('POST', `/api/contacts/${referrer}/badges`, { add: ['Service'] }, otherCookie)).statusCode).toBe(404);
  });

  it('a note can be edited after it is added', async () => {
    const rec = (await req('GET', `/api/pipeline?referrer=${referrer}`)).json()[0].id;
    const n = (await req('POST', `/api/pipeline/${rec}/activity`, { body: 'Rang' })).json();
    expect((await req('PATCH', `/api/pipeline/${rec}/activity/${n.id}`, { body: 'Rang back, payslips Friday' })).statusCode).toBe(200);
    const act = (await req('GET', `/api/pipeline/${rec}/activity`)).json();
    expect(act.find((x: any) => x.id === n.id).body).toBe('Rang back, payslips Friday');
    expect((await req('PATCH', `/api/pipeline/${rec}/activity/${n.id}`, { body: '' })).statusCode).toBe(400);
    expect((await req('PATCH', `/api/pipeline/${rec}/activity/${n.id}`, { body: 'x' }, otherCookie)).statusCode).toBe(404);
  });

  it('saves the extra details, one field at a time', async () => {
    for (const patch of [{ phone: '02 9000 0000' }, { suburb: 'Manly' }, { state: 'NSW' }, { industry: 'Real estate' }, { status: 'Active' }, { notes: 'Prefers a text first' }, { inEffi: true }]) {
      expect((await req('PATCH', `/api/contacts/${referrer}`, patch)).statusCode).toBe(200);
    }
    const c = (await req('GET', `/api/contacts/${referrer}`)).json();
    expect(c).toMatchObject({ phone: '02 9000 0000', suburb: 'Manly', state: 'NSW', industry: 'Real estate', status: 'Active', notes: 'Prefers a text first', in_effi: true, badges: ['Referrer'] });
    expect((await req('PATCH', `/api/contacts/${referrer}`, { owner_id: uid })).statusCode).toBe(400);
    expect((await req('PATCH', `/api/contacts/${referrer}`, { status: 'x' }, otherCookie)).statusCode).toBe(404);
  });

  it('records when permission to email was given, and clears it when withdrawn', async () => {
    expect((await req('PATCH', `/api/contacts/${referrer}`, { emailConsent: true })).statusCode).toBe(200);
    let c = (await req('GET', `/api/contacts/${referrer}`)).json();
    expect(c.email_consent).toBe(true);
    expect(c.consent_at).toBeTruthy();
    expect(c.consent_source).toBe('Recorded by hand');
    expect((await req('PATCH', `/api/contacts/${referrer}`, { emailConsent: false })).statusCode).toBe(200);
    c = (await req('GET', `/api/contacts/${referrer}`)).json();
    expect([c.email_consent, c.consent_at, c.consent_source]).toEqual([false, null, null]);
    const log = (await db(env.DATABASE_URL_CORE, null, `select detail from core.audit_log where user_id = $1 and entity_id = $2 and action = 'update' order by id desc limit 1`, [uid, referrer])).rows[0].detail;
    expect(log).toEqual({ fields: ['emailConsent'] });
  });
});

describe('mobile spacing', () => {
  it('spaces an Australian mobile 4-3-3 however it comes in, and leaves other numbers as typed', async () => {
    const id = (await req('POST', '/api/contacts', { firstName: 'Yqmob', lastName: 'Space', mobile: '0400111222' })).json().id;
    const row = async () => (await contacts('select mobile, phone from contacts.contact where id = $1', [id]))[0];
    expect((await row()).mobile).toBe('0400 111 222');
    await req('PATCH', `/api/contacts/${id}`, { mobile: '04 1234 5678', phone: '0398765432' });
    expect(await row()).toEqual({ mobile: '0412 345 678', phone: '0398765432' });
    await req('PATCH', `/api/contacts/${id}`, { mobile: '+61412345678' });
    expect((await row()).mobile).toBe('+61412345678');
    await req('POST', `/api/contacts/${id}/methods`, { kind: 'phone', label: 'Work', value: '0499888777' });
    expect((await contacts('select value from contacts.method where contact_id = $1', [id]))[0].value).toBe('0499 888 777');
  });
});
