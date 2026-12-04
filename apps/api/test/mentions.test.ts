import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';

// @ tags in notes: kept by the cleaner (ids only), a tagged person sees the note in their activity, an opportunity
// tag shows on its applicants, a note moved by its tag keeps its date, and pictures go with notes gone for good.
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
const wipe = async () => { await db(env.DATABASE_URL_PIPELINE, uid, 'delete from pipeline.record'); await db(env.DATABASE_URL_CONTACTS, uid, 'delete from contacts.contact'); };

beforeAll(async () => {
  app = await buildServer();
  uid = (await db(env.DATABASE_URL_CORE, null, `insert into core.users (email, name) values ('mentions-test@s1.local', 'Mentions test') on conflict (email) do update set name = excluded.name returning id`)).rows[0].id;
  cookie = 's1_session=' + encodeURIComponent(app.signCookie(JSON.stringify({ uid, exp: Date.now() + 600_000, su: 0 })));
  await wipe();
});
afterAll(async () => { await wipe(); await app.close(); await closeAll(); });

const A = '11111111-2222-4333-8444-555555555555';
describe('@ tags', () => {
  it('the cleaner keeps a tag as its id only', async () => {
    const { sanitizeNotes, mentionsIn } = await import('../src/core/sanitize.js');
    const out = sanitizeNotes(`<p>Hi <span data-s1-at="c:${A.toUpperCase()}" class="at" contenteditable="false" onclick="x()">@Dana</span> <span data-s1-at="x:${A}">@no</span></p>`);
    expect(out).toBe(`<p>Hi <span data-s1-at="c:${A}">@Dana</span> @no</p>`);
    expect(mentionsIn(out)).toEqual({ contacts: [A], records: [] });
  });

  it('a resized picture keeps its width (40 to 1600 only)', async () => {
    const { sanitizeNotes, imageIds } = await import('../src/core/sanitize.js');
    const out = sanitizeNotes(`<img data-s1-img="${A}" width="320" style="x"><img data-s1-img="${A}" width="9999"><img data-s1-img="${A}" width="12">`);
    expect(out).toBe(`<img data-s1-img="${A}" width="320"><img data-s1-img="${A}"><img data-s1-img="${A}">`);
    expect(imageIds(out)).toEqual([A, A, A]);
  });

  it('a person tagged in someone else’s note sees it, and an opportunity tag reaches its co-applicant', async () => {
    const a = (await req('POST', '/api/contacts', { firstName: 'Ava', lastName: 'Zztag' })).json().id;
    const b = (await req('POST', '/api/contacts', { firstName: 'Ben', lastName: 'Zztag' })).json().id;
    const c = (await req('POST', '/api/contacts', { firstName: 'Cy', lastName: 'Zztag' })).json().id;
    const n = (await req('POST', `/api/contacts/${a}/notes`, { body: `<p>Spoke to <span data-s1-at="c:${b}">@Ben</span></p>` })).json().id;
    const bs = (await req('GET', `/api/contacts/${b}/notes`)).json();
    expect(bs.find((x: any) => x.id === n)).toMatchObject({ contact_id: a });
    expect((await req('GET', `/api/contacts/${c}/notes`)).json()).toHaveLength(0);

    // A note on Ava's opportunity that tags Cy's opportunity: Cy's co-applicant (Ben) sees it too.
    const ra = (await req('POST', '/api/pipeline/leads', { contactId: a })).json().id;
    const rc = (await req('POST', '/api/pipeline/leads', { contactId: c })).json().id;
    await req('POST', `/api/pipeline/${rc}/applicants`, { contactId: b });
    const pn = (await req('POST', `/api/pipeline/${ra}/activity`, { body: `<p>Same lender as <span data-s1-at="o:${rc}">@Cy</span></p>` })).json().id;
    for (const who of [b, c]) expect((await req('GET', `/api/pipeline/mentions?contact=${who}`)).json().map((x: any) => x.id)).toContain(pn);
    expect((await req('GET', `/api/pipeline/mentions?contact=${a}`)).json().map((x: any) => x.id)).not.toContain(pn);
  });

  it('a note moved by its tag keeps its date; a future date is refused', async () => {
    const a = (await req('POST', '/api/contacts', { firstName: 'Dee', lastName: 'Zztag' })).json().id;
    const r = (await req('POST', '/api/pipeline/leads', { contactId: a })).json().id;
    const at = '2026-01-02T03:04:05.000Z';
    const n = (await req('POST', `/api/pipeline/${r}/activity`, { body: '<p>Moved</p>', at })).json();
    expect(new Date(n.at).toISOString()).toBe(at);
    expect((await req('POST', `/api/contacts/${a}/notes`, { body: '<p>x</p>', at: '2999-01-01T00:00:00Z' })).statusCode).toBe(400);
    // As S1 hands dates out (Postgres style), moving it back again.
    const back = (await req('POST', `/api/contacts/${a}/notes`, { body: '<p>Back</p>', at: '2026-01-02 14:04:05.123456+11' })).json();
    expect(new Date(back.at).toISOString()).toBe('2026-01-02T03:04:05.123Z');
  });

  it('a picture in an opportunity note goes when the note is deleted for good', async () => {
    const a = (await req('POST', '/api/contacts', { firstName: 'Eve', lastName: 'Zztag' })).json().id;
    const r = (await req('POST', '/api/pipeline/leads', { contactId: a })).json().id;
    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex').toString('base64');
    const img = (await req('POST', `/api/contacts/${a}/images`, { mime: 'image/png', data: png })).json().id;
    const n = (await req('POST', `/api/pipeline/${r}/activity`, { body: `<p><img data-s1-img="${img}"></p>` })).json().id;
    await req('POST', `/api/pipeline/${r}/activity/${n}/trash`);
    expect((await req('DELETE', `/api/pipeline/note-bin/${n}`)).statusCode).toBe(200);
    expect((await req('GET', `/api/contacts/images/${img}`)).statusCode).toBe(404);
  });
});
