import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';
import { score } from '../src/modules/pipeline/score.js';

// Client record routes. Uses its own temporary contact and record, removed
// afterwards, so the workshop data is left as it was.
const env = process.env as Record<string, string>;
const WEB = env.WEB_ORIGIN;
let app: FastifyInstance;
let cookie = '';
let otherCookie = '';
let uid = '';
let contactId = '';
let referrerId = '';
let recordId = '';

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

beforeAll(async () => {
  app = await buildServer();
  const r = await app.inject({ method: 'POST', url: '/api/dev/login', remoteAddress: '127.0.0.1' });
  cookie = String(r.headers['set-cookie']).split(';')[0];
  uid = (await req('GET', '/api/auth/me')).json().id;

  contactId = (await db(env.DATABASE_URL_CONTACTS, uid, `insert into contacts.contact (owner_id, first_name, last_name, mobile) values ($1, 'Zed', 'Testcase', '0400 000 000') returning id`, [uid])).rows[0].id;
  referrerId = (await db(env.DATABASE_URL_CONTACTS, uid, `insert into contacts.contact (owner_id, first_name, last_name, business) values ($1, 'Rita', 'Referrer', 'Test Realty') returning id`, [uid])).rows[0].id;
  await db(env.DATABASE_URL_CONTACTS, uid, `insert into contacts.badge values ($1, 'Lead'), ($2, 'Referrer')`, [contactId, referrerId]);
  await db(env.DATABASE_URL_CONTACTS, uid, `insert into contacts.relationship (from_id, to_id, label) values ($1, $2, 'Referred by')`, [contactId, referrerId]);
  recordId = (await db(env.DATABASE_URL_PIPELINE, uid, `insert into pipeline.record (owner_id, contact_id, grp, status, bucket, value, referrer_contact_id, received_on)
    values ($1, $2, 'Lead', 'TBC', 'Fast-Track', 1450000, $3, current_date - 4) returning id`, [uid, contactId, referrerId])).rows[0].id;

  // A second, unrelated user with a genuinely signed session.
  const other = (await db(env.DATABASE_URL_CORE, null, `insert into core.users (email, name) values ('other-test@s1.local', 'Other') on conflict (email) do update set name = excluded.name returning id`)).rows[0].id;
  otherCookie = 's1_session=' + encodeURIComponent(app.signCookie(JSON.stringify({ uid: other, exp: Date.now() + 600_000, su: 0 })));
});

afterAll(async () => {
  await db(env.DATABASE_URL_PIPELINE, uid, 'delete from pipeline.record where id = $1', [recordId]);
  await db(env.DATABASE_URL_CONTACTS, uid, 'delete from contacts.contact where id = any($1::uuid[])', [[contactId, referrerId]]);
  await app.close(); await closeAll();
});

describe('priority score', () => {
  it('matches the agreed formula', () => {
    expect(score({ days: 4, value: 1_450_000, bucket: 'Fast-Track', docsReturnedDays: 1, callAttempts: 1 })).toEqual({ age: 8, value: 13, bucket: 30, docs: 15, attempts: 0, total: 66 });
    expect(score({ days: 40, value: null, bucket: null, docsReturnedDays: null, callAttempts: 4 }).total).toBe(30 - 15);
    expect(score({ days: 0, value: 50_000_000, bucket: 'Early Stages', docsReturnedDays: 9, callAttempts: 0 })).toMatchObject({ age: 0, value: 25, bucket: 5, docs: 0 });
  });
});

describe('record detail', () => {
  it('returns the record with names and a score', async () => {
    const r = await req('GET', `/api/pipeline/${recordId}`);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ name: 'Zed Testcase', referrer: 'Rita Referrer', grp: 'Lead', status: 'TBC', days: 4, has_call_notes: false });
    expect(r.json().score.total).toBe(8 + 13 + 30);
  });
  it('404 for an unknown id, 400 for a malformed one', async () => {
    expect((await req('GET', '/api/pipeline/00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
    expect((await req('GET', '/api/pipeline/not-an-id')).statusCode).toBe(400);
  });
  it('another signed-in user cannot read, edit, note or log calls on it', async () => {
    expect((await req('GET', `/api/pipeline/${recordId}`, undefined, otherCookie)).statusCode).toBe(404);
    expect((await req('PATCH', `/api/pipeline/${recordId}`, { lender: 'X' }, otherCookie)).statusCode).toBe(404);
    expect((await req('GET', `/api/pipeline/${recordId}/activity`, undefined, otherCookie)).statusCode).toBe(404);
    expect((await req('POST', `/api/pipeline/${recordId}/activity`, { body: 'x' }, otherCookie)).statusCode).toBe(404);
    expect((await req('POST', `/api/pipeline/${recordId}/call-attempt`, undefined, otherCookie)).statusCode).toBe(404);
    expect((await req('PATCH', `/api/pipeline/${recordId}/status`, { grp: 'Lead', status: 'Connected' }, otherCookie)).statusCode).toBe(404);
    expect((await req('GET', `/api/contacts/${contactId}`, undefined, otherCookie)).statusCode).toBe(404);
    expect((await req('PATCH', `/api/contacts/${contactId}`, { mobile: '1' }, otherCookie)).statusCode).toBe(404);
  });
});

describe('editing (auto-save)', () => {
  it('saves one field at a time', async () => {
    expect((await req('PATCH', `/api/pipeline/${recordId}`, { lender: 'Macquarie' })).statusCode).toBe(200);
    expect((await req('PATCH', `/api/pipeline/${recordId}`, { value: 1_500_000, inEffi: true })).statusCode).toBe(200);
    expect((await req('GET', `/api/pipeline/${recordId}`)).json()).toMatchObject({ lender: 'Macquarie', value: '1500000.00', in_effi: true });
  });
  it('clears a field with an empty value', async () => {
    await req('PATCH', `/api/pipeline/${recordId}`, { lender: '  ' });
    expect((await req('GET', `/api/pipeline/${recordId}`)).json().lender).toBeNull();
  });
  it('refuses unknown fields, bad values and empty edits', async () => {
    expect((await req('PATCH', `/api/pipeline/${recordId}`, { owner_id: '00000000-0000-4000-8000-000000000000' })).statusCode).toBe(400);
    expect((await req('PATCH', `/api/pipeline/${recordId}`, { grp: 'Deal' })).statusCode).toBe(400);
    expect((await req('PATCH', `/api/pipeline/${recordId}`, { bucket: 'Whenever' })).statusCode).toBe(400);
    expect((await req('PATCH', `/api/pipeline/${recordId}`, { value: -5 })).statusCode).toBe(400);
    expect((await req('PATCH', `/api/pipeline/${recordId}`, {})).statusCode).toBe(400);
  });
  it('the audit log records which fields changed, never the values', async () => {
    await req('PATCH', `/api/pipeline/${recordId}`, { nextStep: 'Call about the secret thing' });
    const a = await db(env.DATABASE_URL_CORE, null, `select detail from core.audit_log where entity_id = $1 and action = 'update' order by id desc limit 1`, [recordId]);
    expect(a.rows[0].detail).toEqual({ fields: ['nextStep'] });
    expect(JSON.stringify(a.rows[0].detail)).not.toContain('secret');
  });
});

describe('status and call attempts', () => {
  it('logging a call moves a Lead to Attempting and counts it', async () => {
    const r = await req('POST', `/api/pipeline/${recordId}/call-attempt`);
    expect(r.json()).toEqual({ attempts: 1, status: 'Attempting' });
    expect((await req('POST', `/api/pipeline/${recordId}/call-attempt`)).json()).toEqual({ attempts: 2, status: 'Attempting' });
  });
  it('setting the same status again changes nothing and logs nothing', async () => {
    const before = (await req('GET', `/api/pipeline/${recordId}/activity`)).json().length;
    const r = await req('PATCH', `/api/pipeline/${recordId}/status`, { grp: 'Lead', status: 'Attempting' });
    expect(r.json()).toEqual({ ok: true, changed: false });
    expect((await req('GET', `/api/pipeline/${recordId}/activity`)).json().length).toBe(before);
  });
  it('picking Attempting 3 sets the count by hand, without a status log entry', async () => {
    const before = (await req('GET', `/api/pipeline/${recordId}/activity`)).json().length;
    expect((await req('PATCH', `/api/pipeline/${recordId}/status`, { grp: 'Lead', status: 'Attempting', attempts: 3 })).json()).toEqual({ ok: true });
    expect((await req('GET', `/api/pipeline/${recordId}`)).json()).toMatchObject({ status: 'Attempting', call_attempts: 3 });
    expect((await req('GET', `/api/pipeline/${recordId}/activity`)).json().length).toBe(before);
    expect((await req('PATCH', `/api/pipeline/${recordId}/status`, { grp: 'Lead', status: 'Attempting', attempts: 1 })).json()).toEqual({ ok: true });
    expect((await req('GET', `/api/pipeline/${recordId}`)).json().call_attempts).toBe(1);
    expect((await req('PATCH', `/api/pipeline/${recordId}/status`, { grp: 'Lead', status: 'Attempting', attempts: 0 })).statusCode).toBe(400);
  });
  it('moving between groups is dated in the activity', async () => {
    expect((await req('PATCH', `/api/pipeline/${recordId}/status`, { grp: 'Deal', status: 'Docs Missing' })).statusCode).toBe(200);
    const top = (await req('GET', `/api/pipeline/${recordId}/activity`)).json()[0];
    expect(top).toMatchObject({ kind: 'status', from_grp: 'Lead', from_status: 'Attempting', to_grp: 'Deal', to_status: 'Docs Missing' });
  });
});

describe('activity notes', () => {
  it('adds a note, lists it, and can undo it', async () => {
    const add = await req('POST', `/api/pipeline/${recordId}/activity`, { body: 'Left a voicemail' });
    expect(add.statusCode).toBe(201);
    const list = (await req('GET', `/api/pipeline/${recordId}/activity`)).json() as any[];
    expect(list.find((x) => x.kind === 'note' && x.body === 'Left a voicemail')).toBeTruthy();
    expect((await req('DELETE', `/api/pipeline/${recordId}/activity/${add.json().id}`)).statusCode).toBe(200);
    expect(((await req('GET', `/api/pipeline/${recordId}/activity`)).json() as any[]).some((x) => x.id === add.json().id)).toBe(false);
  });
  it('refuses empty or oversized notes', async () => {
    expect((await req('POST', `/api/pipeline/${recordId}/activity`, { body: '   ' })).statusCode).toBe(400);
    expect((await req('POST', `/api/pipeline/${recordId}/activity`, { body: 'x'.repeat(100001) })).statusCode).toBe(400);
    expect((await req('POST', `/api/pipeline/${recordId}/activity`, { body: '<ul><li><br></li></ul>' })).statusCode).toBe(400);
    expect((await req('POST', `/api/pipeline/${recordId}/activity`, { body: 'hi', type: 'fax' })).statusCode).toBe(400);
  });

  it('a deleted note goes to Recently deleted, hidden from the activity, and can come back or go for good', async () => {
    const id = (await req('POST', `/api/pipeline/${recordId}/activity`, { body: 'Bin me' })).json().id;
    expect((await req('POST', `/api/pipeline/${recordId}/activity/${id}/trash`)).statusCode).toBe(200);
    const acts = () => req('GET', `/api/pipeline/${recordId}/activity`).then((r) => (r.json() as any[]).map((x) => x.id));
    expect(await acts()).not.toContain(id);
    expect(((await req('GET', '/api/pipeline/note-bin')).json() as any[]).find((x) => x.id === id)).toMatchObject({ body: 'Bin me', type: 'note', record_id: recordId });
    expect((await req('PATCH', `/api/pipeline/${recordId}/activity/${id}`, { body: 'nope' })).statusCode).toBe(404);   // can't edit while deleted
    expect((await req('POST', `/api/pipeline/note-bin/${id}/restore`)).statusCode).toBe(200);
    expect(await acts()).toContain(id);
    await req('POST', `/api/pipeline/${recordId}/activity/${id}/trash`);
    expect((await req('DELETE', `/api/pipeline/note-bin/${id}`)).statusCode).toBe(200);
    expect(((await req('GET', '/api/pipeline/note-bin')).json() as any[]).some((x) => x.id === id)).toBe(false);
    expect((await req('POST', `/api/pipeline/note-bin/${id}/restore`)).statusCode).toBe(404);
  });

  it('keeps a type and plain formatting; anything that could run is cleaned out', async () => {
    const r = await req('POST', `/api/pipeline/${recordId}/activity`, { body: '<b>Rang</b> <img src=x onerror=alert(1)><script>alert(1)</script><p onclick="x()">back Tue</p>', type: 'call' });
    expect(r.statusCode).toBe(201);
    const id = r.json().id;
    const got = ((await req('GET', `/api/pipeline/${recordId}/activity`)).json() as any[]).find((x) => x.id === id);
    expect(got).toMatchObject({ kind: 'note', type: 'call', body: '<b>Rang</b> <p>back Tue</p>' });
    expect((await req('PATCH', `/api/pipeline/${recordId}/activity/${id}`, { body: 'Texted', type: 'sms' })).statusCode).toBe(200);
    expect(((await req('GET', `/api/pipeline/${recordId}/activity`)).json() as any[]).find((x) => x.id === id)).toMatchObject({ type: 'sms', body: 'Texted' });
    expect(((await req('GET', `/api/pipeline/${recordId}/activity`)).json() as any[]).filter((x) => x.kind === 'note' && x.id !== id).every((x) => x.type === 'note')).toBe(true);
    await req('DELETE', `/api/pipeline/${recordId}/activity/${id}`);
  });
});

describe('contact detail', () => {
  it('returns details and badges; edits save; a bad email is refused', async () => {
    expect((await req('GET', `/api/contacts/${contactId}`)).json()).toMatchObject({ first_name: 'Zed', badges: ['Deal'], referral_terms: null });   // their opportunity was moved to Deal above: the label follows
    expect((await req('PATCH', `/api/contacts/${contactId}`, { mobile: '0411 111 111', email: 'zed@example.com' })).statusCode).toBe(200);
    expect((await req('GET', `/api/contacts/${contactId}`)).json()).toMatchObject({ mobile: '0411 111 111', email: 'zed@example.com' });
    expect((await req('PATCH', `/api/contacts/${contactId}`, { email: 'not-an-email' })).statusCode).toBe(400);
    expect((await req('PATCH', `/api/contacts/${contactId}`, { owner_id: 'x' })).statusCode).toBe(400);
  });
  it('lists relationships in both directions', async () => {
    expect((await req('GET', `/api/contacts/${contactId}/relationships`)).json()).toMatchObject([{ label: 'Referred by', direction: 'out', name: 'Rita Referrer', business: 'Test Realty' }]);
    expect((await req('GET', `/api/contacts/${referrerId}/relationships`)).json()).toMatchObject([{ label: 'Referred by', direction: 'in', name: 'Zed Testcase' }]);
  });
});

describe('source and referrer: linked or plain text', () => {
  it('a typed-in referrer or source is kept as text and links nothing', async () => {
    await req('PATCH', `/api/pipeline/${recordId}`, { referrerId: null, referrerText: 'Uncle Bob', sourceCompanyId: null, source: 'Instagram' });
    const r = (await req('GET', `/api/pipeline/${recordId}`)).json();
    expect(r).toMatchObject({ referrer: null, referrer_text: 'Uncle Bob', referrer_contact_id: null, source: 'Instagram', source_company_id: null });
  });
  it('a Source can only link to one of the user’s own contacts', async () => {
    const r = await req('PATCH', `/api/pipeline/${recordId}`, { sourceCompanyId: '00000000-0000-4000-8000-000000000000' });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe('unknown_company');
  });
});

describe('quickli links', () => {
  const put = (links: unknown, who = cookie) => req('PUT', `/api/pipeline/${recordId}/quickli`, { links }, who);
  it('saves the list and shows it with the opportunity', async () => {
    const links = [{ name: 'Scenario 1', url: 'https://app.quickli.com.au/scenarios/abc' }, { name: 'CBA 80%', url: 'https://quickli.com/s/2' }];
    expect((await put(links)).statusCode).toBe(200);
    const list = (await req('GET', `/api/pipeline?contact=${contactId}`)).json();
    expect(list.find((r: any) => r.id === recordId).quickli).toEqual(links);
    expect((await put([])).statusCode).toBe(200);
  });
  it('takes only https links to Quickli', async () => {
    for (const url of ['http://app.quickli.com.au/x', 'https://quickli.com.au.evil.com/x', 'javascript:alert(1)', 'https://user:pw@app.quickli.com.au/x', 'https://example.com'])
      expect((await put([{ name: 'X', url }])).statusCode).toBe(400);
    expect((await put([{ name: '', url: 'https://app.quickli.com.au/x' }])).statusCode).toBe(400);
  });
  it("can't touch another user's opportunity", async () => {
    expect((await put([{ name: 'X', url: 'https://app.quickli.com.au/x' }], otherCookie)).statusCode).toBe(404);
  });
});

describe('effi link', () => {
  const put = (effiUrl: unknown) => req('PATCH', `/api/contacts/${contactId}`, { effiUrl });
  it('keeps one link on the contact: any web address, nothing else', async () => {
    expect((await put('https://app.effi.com.au/contact/1')).statusCode).toBe(200);
    expect((await req('GET', `/api/contacts/${contactId}`)).json().effi_url).toBe('https://app.effi.com.au/contact/1');
    expect((await put('https://broker.azurafinancial.com.au/leads/1')).statusCode).toBe(200);
    for (const u of ['http://example.com/x', 'https://example.com/a?b=1#c']) expect((await put(u)).statusCode).toBe(200);
    for (const u of ['javascript:alert(1)', 'data:text/html,x', 'hello']) expect((await put(u)).statusCode).toBe(400);
    expect((await put(null)).statusCode).toBe(200);
  });
});

describe('effi email', () => {
  it('is kept apart from their own email', async () => {
    const put = (effiEmail: unknown) => req('PATCH', `/api/contacts/${contactId}`, { effiEmail });
    const before = (await req('GET', `/api/contacts/${contactId}`)).json().email;
    expect((await put('x1@mail.example.com')).statusCode).toBe(200);
    const c = (await req('GET', `/api/contacts/${contactId}`)).json();
    expect([c.effi_email, c.email]).toEqual(['x1@mail.example.com', before]);
    expect((await put('nope')).statusCode).toBe(400);
    expect((await put('')).statusCode).toBe(200);
  });
});

describe('has something in it', () => {
  const ff = async (vals: Record<string, string>) => {
    expect((await req('PUT', `/api/pipeline/${recordId}/fact-find`, { doc: { ff: 2, vals } })).statusCode).toBe(200);
    return (await req('GET', `/api/pipeline?contact=${contactId}`)).json().find((r: any) => r.id === recordId).ff_filled;
  };
  it('a Fact Find counts once something is typed, not for headings or what it starts with', async () => {
    expect(await ff({ 'deal.obj': 'OO Buy', 'app.2.name': 'Mia', 'app.2.name#id': contactId })).toBe(false);
    expect(await ff({ '#saved': 'x', 'deal.text': '<p><b>Deal Summary</b></p><ul><li><br></li></ul><p><br></p><p><b>Call Notes</b></p><ul><li><br></li></ul>' })).toBe(false);
    expect(await ff({ '#saved': 'x', 'deal.obj': 'OO Buy' })).toBe(true);
    expect(await ff({ 'income.0.base': '95000' })).toBe(true);
  });
  it('so does a Workshop board', async () => {
    const save = (cards: unknown[]) => req('PUT', `/api/workshop/${contactId}`, { board: { x: 0, y: 0, z: 1, cards } });
    const is = async () => (await req('GET', `/api/workshop/${contactId}/filled`)).json().filled;
    const card = { id: 1, t: 'note', x: 0, y: 0, w: 200 };
    expect((await save([{ ...card, body: '<p><br></p>' }])).statusCode).toBe(200);
    expect(await is()).toBe(false);
    expect((await save([{ ...card, body: '<p>Hi</p>' }])).statusCode).toBe(200);
    expect(await is()).toBe(true);
  });
});

describe("Source links the referrer's company", () => {
  it('links the company record when there is one, else keeps the Source as text', async () => {
    const coId = (await db(env.DATABASE_URL_CONTACTS, uid, `insert into contacts.contact (owner_id, first_name, last_name, business) values ($1, 'Test Realty', '', 'Test Realty') returning id`, [uid])).rows[0].id;
    const loneId = (await db(env.DATABASE_URL_CONTACTS, uid, `insert into contacts.contact (owner_id, first_name, last_name, business) values ($1, 'Lou', 'Lone', 'Nowhere Pty') returning id`, [uid])).rows[0].id;
    const made: { id: string; contactId: string }[] = [];
    try {
      // Referrer at Test Realty (which has a record): Source links it.
      const a = await req('POST', '/api/pipeline/leads', { firstName: 'Zz', lastName: 'Sourcelink A', mobile: '0400 111 201', source: 'Test Realty', referrerId, confirmNew: true });
      made.push(a.json());
      expect((await req('GET', `/api/pipeline/${a.json().id}`)).json()).toMatchObject({ source_company_id: coId, source: 'Test Realty' });
      // Referrer whose company has no record: Source stays text.
      const b = await req('POST', '/api/pipeline/leads', { firstName: 'Zz', lastName: 'Sourcelink B', mobile: '0400 111 202', source: 'Nowhere Pty', referrerId: loneId, confirmNew: true });
      made.push(b.json());
      expect((await req('GET', `/api/pipeline/${b.json().id}`)).json()).toMatchObject({ source_company_id: null, source: 'Nowhere Pty' });
      // A different Source typed in is left alone.
      const c = await req('POST', '/api/pipeline/leads', { firstName: 'Zz', lastName: 'Sourcelink C', mobile: '0400 111 203', source: 'Facebook', referrerId, confirmNew: true });
      made.push(c.json());
      expect((await req('GET', `/api/pipeline/${c.json().id}`)).json()).toMatchObject({ source_company_id: null, source: 'Facebook' });
      // Referrer picked later (PATCH), Source empty: links too.
      const d = await req('POST', '/api/pipeline/leads', { firstName: 'Zz', lastName: 'Sourcelink D', mobile: '0400 111 204', confirmNew: true });
      made.push(d.json());
      expect((await req('PATCH', `/api/pipeline/${d.json().id}`, { referrerId })).statusCode).toBe(200);
      expect((await req('GET', `/api/pipeline/${d.json().id}`)).json()).toMatchObject({ source_company_id: coId, source: 'Test Realty' });
      // Typing over the Source afterwards makes it text again.
      expect((await req('PATCH', `/api/pipeline/${d.json().id}`, { source: 'Open home' })).statusCode).toBe(200);
      expect((await req('GET', `/api/pipeline/${d.json().id}`)).json()).toMatchObject({ source_company_id: null, source: 'Open home' });
    } finally {
      await db(env.DATABASE_URL_PIPELINE, uid, 'delete from pipeline.record where id = any($1::uuid[])', [made.map((m) => m.id)]);
      await db(env.DATABASE_URL_CONTACTS, uid, 'delete from contacts.contact where id = any($1::uuid[])', [[coId, loneId, ...made.map((m) => m.contactId)]]);
    }
  });
});
