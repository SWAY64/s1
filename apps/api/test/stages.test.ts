import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';

// A person's Lead / Deal / Client label comes from the opportunities they're on (primary or co-applicant):
// the furthest stage of any that isn't deleted, or none. Made-up people only, removed afterwards.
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
let n = 0;
const person = async (first: string) => (await req('POST', '/api/contacts', { firstName: `${first}${++n}`, lastName: 'Zzstage' })).json().id as string;
const stage = async (id: string) => ((await req('GET', `/api/contacts/${id}`)).json().badges as string[]).filter((b) => ['Lead', 'Deal', 'Client'].includes(b));
const wipe = async () => { await db(env.DATABASE_URL_PIPELINE, uid, 'delete from pipeline.record'); await db(env.DATABASE_URL_CONTACTS, uid, 'delete from contacts.contact'); };

beforeAll(async () => {
  app = await buildServer();
  uid = (await db(env.DATABASE_URL_CORE, null, `insert into core.users (email, name) values ('stages-test@s1.local', 'Stages test') on conflict (email) do update set name = excluded.name returning id`)).rows[0].id;
  cookie = 's1_session=' + encodeURIComponent(app.signCookie(JSON.stringify({ uid, exp: Date.now() + 600_000, su: 0 })));
  await wipe();
});
afterAll(async () => { await wipe(); await app.close(); await closeAll(); });

describe('Lead / Deal / Client labels follow the opportunities', () => {
  it('moves with the opportunity, goes when it is deleted, comes back when restored', async () => {
    const a = await person('Ann');
    const rec = (await req('POST', '/api/pipeline/leads', { contactId: a })).json().id;
    expect(await stage(a)).toEqual(['Lead']);
    await req('PATCH', `/api/pipeline/${rec}/status`, { grp: 'Settled', status: 'Settled' });
    expect(await stage(a)).toEqual(['Client']);
    await req('DELETE', `/api/pipeline/${rec}`);
    expect(await stage(a)).toEqual([]);
    await req('POST', `/api/pipeline/${rec}/restore`);
    expect(await stage(a)).toEqual(['Client']);
  });

  it('a co-applicant gets the label while on it, and loses it when taken off', async () => {
    const a = await person('Bob'), b = await person('Bea');
    const rec = (await req('POST', '/api/pipeline/leads', { contactId: a })).json().id;
    await req('POST', `/api/pipeline/${rec}/applicants`, { contactId: b });
    expect(await stage(b)).toEqual(['Lead']);
    await req('DELETE', `/api/pipeline/${rec}/applicants/${b}`);
    expect(await stage(b)).toEqual([]);
  });

  it('someone made from a Lead’s page (a guarantor, say) gets no label', async () => {
    const a = await person('Cal');
    await req('POST', '/api/pipeline/leads', { contactId: a });
    const g = (await req('POST', `/api/contacts/${a}/relationships`, { label: 'Guarantor', firstName: 'Gus', lastName: 'Zzstage' })).json().contactId;
    expect(await stage(g)).toEqual([]);
  });
});
