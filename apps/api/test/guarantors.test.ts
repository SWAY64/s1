import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';

// Guarantors on an opportunity: added and removed like co-applicants, listed as `guar` on the record and the list,
// and the opportunity shows on the guarantor's own page (GET /api/pipeline?contact=).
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
  uid = (await db(env.DATABASE_URL_CORE, null, `insert into core.users (email, name) values ('guar-test@s1.local', 'Guarantor test') on conflict (email) do update set name = excluded.name returning id`)).rows[0].id;
  cookie = 's1_session=' + encodeURIComponent(app.signCookie(JSON.stringify({ uid, exp: Date.now() + 600_000, su: 0 })));
  await wipe();
});
afterAll(async () => { await wipe(); await app.close(); await closeAll(); });

describe('guarantors', () => {
  it('add, show on the record, list and the guarantor\'s page; remove', async () => {
    const a = (await req('POST', '/api/contacts', { firstName: 'Gail', lastName: 'Zzguar', confirmNew: true })).json().id;
    const g = (await req('POST', '/api/contacts', { firstName: 'Gus', lastName: 'Zzguar', confirmNew: true })).json().id;
    const rec = (await req('POST', '/api/pipeline/leads', { contactId: a })).json().id;
    expect((await req('POST', `/api/pipeline/${rec}/guarantors`, { contactId: g })).statusCode).toBe(201);
    expect((await req('POST', `/api/pipeline/${rec}/guarantors`, { contactId: g })).statusCode).toBe(201);   // twice: still once
    const one = (await req('GET', `/api/pipeline/${rec}`)).json();
    expect(one.guar).toEqual([{ id: g, name: 'Gus Zzguar' }]);
    expect(one.co).toEqual([]);
    const mine = (await req('GET', `/api/pipeline?contact=${g}`)).json();
    expect(mine.map((r: any) => r.id)).toEqual([rec]);
    expect(mine[0].guar.map((p: any) => p.id)).toEqual([g]);
    expect((await req('DELETE', `/api/pipeline/${rec}/guarantors/${g}`)).statusCode).toBe(200);
    expect((await req('DELETE', `/api/pipeline/${rec}/guarantors/${g}`)).statusCode).toBe(404);
    expect((await req('GET', `/api/pipeline/${rec}`)).json().guar).toEqual([]);
    expect((await req('GET', `/api/pipeline?contact=${g}`)).json()).toEqual([]);
  });

  it('unknown people and opportunities are refused', async () => {
    const a = (await req('POST', '/api/contacts', { firstName: 'Gil', lastName: 'Zzguar', confirmNew: true })).json().id;
    const rec = (await req('POST', '/api/pipeline/leads', { contactId: a })).json().id;
    expect((await req('POST', `/api/pipeline/${rec}/guarantors`, { contactId: '00000000-0000-4000-8000-000000000000' })).statusCode).toBe(400);
    expect((await req('POST', `/api/pipeline/00000000-0000-4000-8000-000000000000/guarantors`, { contactId: a })).statusCode).toBe(404);
  });
});
