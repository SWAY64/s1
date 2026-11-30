import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';
import { seal, open } from '../src/core/crypto.js';

// These tests prove the protections hold, against the local database with
// made-up data. They run as the real module logins, not as an admin.
const env = process.env as Record<string, string>;
const WEB = env.WEB_ORIGIN;
let app: FastifyInstance;
let cookie = '';

async function as(url: string, userId: string | null, q: string, params: unknown[] = []) {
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

beforeAll(async () => {
  app = await buildServer();
  const r = await app.inject({ method: 'POST', url: '/api/dev/login', remoteAddress: '127.0.0.1' });
  expect(r.statusCode).toBe(200);
  cookie = String(r.headers['set-cookie']).split(';')[0];
});
afterAll(async () => { await app.close(); await closeAll(); });

describe('health', () => {
  it('reports ready when every module can reach its own database', async () => {
    expect((await app.inject({ url: '/api/health' })).json()).toEqual({ ok: true });
    const r = await app.inject({ url: '/api/ready' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ ok: true });
  });
});

describe('sign-in', () => {
  it('blocks every data route when signed out', async () => {
    for (const url of ['/api/pipeline', '/api/pipeline/groups', '/api/contacts']) {
      expect((await app.inject({ url })).statusCode).toBe(401);
    }
  });
  it('dev sign-in only works from this Mac', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/dev/login', remoteAddress: '203.0.113.9' });
    expect(r.statusCode).toBe(403);
  });
  it('rejects a tampered session cookie', async () => {
    const forged = 's1_session=' + encodeURIComponent(JSON.stringify({ uid: '00000000-0000-0000-0000-000000000000', exp: Date.now() + 1e9, su: 0 }));
    expect((await app.inject({ url: '/api/pipeline', headers: { cookie: forged } })).statusCode).toBe(401);
  });
  it('blocks changes sent from another website', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/contacts', headers: { cookie, origin: 'https://evil.example' }, payload: { firstName: 'X' } });
    expect(r.statusCode).toBe(403);
  });
});

describe('row-level security', () => {
  it('a different user sees none of Sam’s records', async () => {
    const other = '11111111-1111-1111-1111-111111111111';
    expect((await as(env.DATABASE_URL_PIPELINE, other, 'select count(*)::int n from pipeline.record')).rows[0].n).toBe(0);
    expect((await as(env.DATABASE_URL_CONTACTS, other, 'select count(*)::int n from contacts.contact')).rows[0].n).toBe(0);
  });
  it('with no user set, nothing is visible', async () => {
    expect((await as(env.DATABASE_URL_PIPELINE, null, 'select count(*)::int n from pipeline.record')).rows[0].n).toBe(0);
  });
});

describe('module isolation', () => {
  it('the Pipeline login cannot read Contacts', async () => {
    await expect(as(env.DATABASE_URL_PIPELINE, null, 'select * from contacts.contact limit 1')).rejects.toThrow(/permission denied/);
  });
  it('the Contacts login cannot read Pipeline or call notes', async () => {
    await expect(as(env.DATABASE_URL_CONTACTS, null, 'select * from pipeline.call_notes limit 1')).rejects.toThrow(/permission denied/);
  });
});

describe('audit log', () => {
  it('cannot be edited or deleted, even by the app', async () => {
    await expect(as(env.DATABASE_URL_CORE, null, "update core.audit_log set action = 'x'")).rejects.toThrow();
    await expect(as(env.DATABASE_URL_CORE, null, 'delete from core.audit_log')).rejects.toThrow();
  });
});

describe('pipeline', () => {
  it('lists records with names looked up from Contacts', async () => {
    const r = await app.inject({ url: '/api/pipeline', headers: { cookie } });
    expect(r.statusCode).toBe(200);
    const rows = r.json() as any[];
    expect(rows.length).toBeGreaterThanOrEqual(10);
    expect(rows.find((x) => x.name === 'Olivia & James Hartley')).toBeTruthy();
  });

  it('a status change is dated and audited; an unknown status is refused', async () => {
    // Its own lead, so it doesn't depend on (or change) the workshop data.
    const made = (await app.inject({ method: 'POST', url: '/api/pipeline/leads', headers: { cookie, origin: WEB }, payload: { firstName: 'Tqstatus', lastName: 'Check' } })).json();
    const id = made.id;
    const bad = await app.inject({ method: 'PATCH', url: `/api/pipeline/${id}/status`, headers: { cookie, origin: WEB }, payload: { grp: 'Lead', status: 'Nope' } });
    expect(bad.statusCode).toBe(400);
    const ok = await app.inject({ method: 'PATCH', url: `/api/pipeline/${id}/status`, headers: { cookie, origin: WEB }, payload: { grp: 'Lead', status: 'Connected' } });
    expect(ok.statusCode).toBe(200);
    const audit = await as(env.DATABASE_URL_CORE, null, "select count(*)::int n from core.audit_log where entity_id = $1 and action = 'status_change'", [id]);
    expect(audit.rows[0].n).toBeGreaterThan(0);
    const uid = (await app.inject({ url: '/api/auth/me', headers: { cookie } })).json().id;
    await as(env.DATABASE_URL_PIPELINE, uid, 'delete from pipeline.record where id = $1', [id]);
    await as(env.DATABASE_URL_CONTACTS, uid, 'delete from contacts.contact where id = $1', [made.contactId]);
  });
});

describe('Fact Find encryption', () => {
  it('round-trips, and is bound to its record', async () => {
    const s = await seal('<p>Salary $185k</p>', 'rec-a');
    expect(await open(s, 'rec-a')).toBe('<p>Salary $185k</p>');
    await expect(open(s, 'rec-b')).rejects.toThrow();
  });
  it('the database stores no readable text, and every read is audited', async () => {
    // Its own made-up person, removed afterwards.
    const uid = (await app.inject({ url: '/api/auth/me', headers: { cookie } })).json().id;
    const id = (await app.inject({ method: 'POST', url: '/api/contacts', headers: { cookie, origin: WEB }, payload: { firstName: 'Tqsecret', lastName: 'Check', confirmNew: true } })).json().id;
    const secret = 'Earns $212,000 base, HECS $18k';
    const put = await app.inject({ method: 'PUT', url: `/api/contacts/${id}/fact-find`, headers: { cookie, origin: WEB }, payload: { html: secret } });
    expect(put.statusCode).toBe(200);
    const raw = await as(env.DATABASE_URL_CONTACTS, uid, 'select encode(ciphertext, $2) t from contacts.fact_find where contact_id = $1', [id, 'escape']);
    expect(raw.rows[0].t).not.toContain('212,000');
    const get = await app.inject({ url: `/api/contacts/${id}/fact-find`, headers: { cookie } });
    expect(get.json().html).toBe(secret);
    const a = await as(env.DATABASE_URL_CORE, null, "select count(*)::int n from core.audit_log where entity_id = $1 and action = 'read_fact_find'", [id]);
    expect(a.rows[0].n).toBeGreaterThan(0);
    await as(env.DATABASE_URL_CONTACTS, uid, 'delete from contacts.contact where id = $1', [id]);
  });
});
