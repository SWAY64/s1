import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';
import { seal } from '../src/core/crypto.js';

// Workshop boards. Made-up figures only; the tests run as their own user and
// remove everything afterwards.
const env = process.env as Record<string, string>;
const WEB = env.WEB_ORIGIN;
let app: FastifyInstance;
let cookie = '';
let otherCookie = '';
let uid = '';
let recordId = '';
let contactId = '';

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
  await db(env.DATABASE_URL_WORKSHOP, uid, 'delete from workshop.board');
  await db(env.DATABASE_URL_WORKSHOP, uid, 'delete from workshop.contact_board');
  await db(env.DATABASE_URL_PIPELINE, uid, 'delete from pipeline.record');
  await db(env.DATABASE_URL_CONTACTS, uid, 'delete from contacts.contact');
};
const board = (cards: unknown[] = []) => ({ x: 40, y: 30, z: 1, cards });
const BOARD = board([
  { id: 1, t: 'text', x: 0, y: 0, w: 360, body: '<h3>Options</h3><p>A) Made-up Bank 6.04%</p>' },
  { id: 2, t: 'repay', x: 400, y: 0, w: 280, loan: 876000, rate: 6.04, yrs: 30 },
  { id: 3, t: 'lvr', x: 720, y: 0, w: 280, price: 1095000, dep: 219000 },
  { id: 4, t: 'note', x: 0, y: 200, w: 240, body: 'Wants an offset account' },
  { id: 5, t: 'check', x: 400, y: 300, w: 280, items: [['Payslips x2', true], ['Savings statement', false]] },
]);

beforeAll(async () => {
  app = await buildServer();
  const user = async (email: string) => {
    const id = (await db(env.DATABASE_URL_CORE, null, `insert into core.users (email, name) values ($1, 'Workshop test') on conflict (email) do update set name = excluded.name returning id`, [email])).rows[0].id;
    return { id, cookie: 's1_session=' + encodeURIComponent(app.signCookie(JSON.stringify({ uid: id, exp: Date.now() + 600_000, su: 0 }))) };
  };
  const me = await user('workshop-test@s1.local');
  uid = me.id; cookie = me.cookie;
  otherCookie = (await user('other-test@s1.local')).cookie;
  await wipe();
  ({ id: recordId, contactId } = (await req('POST', '/api/pipeline/leads', { firstName: 'Wqa', lastName: 'Bower' })).json());
});
afterAll(async () => { await wipe(); await app.close(); await closeAll(); });

describe('workshop board', () => {
  const url = () => `/api/workshop/${contactId}`;

  it('is part of the readiness check, with its own database login', async () => {
    expect((await app.inject({ url: '/api/ready' })).json()).toEqual({ ok: true });
    const as = (dbUrl: string, q: string) => db(dbUrl, uid, q);
    await expect(as(env.DATABASE_URL_WORKSHOP, 'select 1 from pipeline.record limit 1')).rejects.toThrow(/permission denied/);
    await expect(as(env.DATABASE_URL_WORKSHOP, 'select 1 from contacts.contact limit 1')).rejects.toThrow(/permission denied/);
    await expect(as(env.DATABASE_URL_WORKSHOP, 'select 1 from core.audit_log limit 1')).rejects.toThrow(/permission denied/);
    await expect(as(env.DATABASE_URL_PIPELINE, 'select 1 from workshop.board limit 1')).rejects.toThrow(/permission denied/);
    await expect(as(env.DATABASE_URL_CONTACTS, 'select 1 from workshop.board limit 1')).rejects.toThrow(/permission denied/);
  });

  it('starts empty, saves a whole board and gives it back exactly', async () => {
    expect((await req('GET', url())).json()).toEqual({ board: null, rev: 0 });
    const r = await req('PUT', url(), { board: BOARD, rev: 0 });
    expect(r.statusCode).toBe(200);
    expect(r.json().rev).toBe(1);
    expect((await req('GET', url())).json()).toEqual({ board: BOARD, rev: 1 });
  });

  it('stores nothing readable, and logs every opening', async () => {
    const raw = (await db(env.DATABASE_URL_WORKSHOP, uid, `select encode(ciphertext, 'escape') as t from workshop.contact_board where contact_id = $1`, [contactId])).rows[0].t;
    for (const secret of ['876000', '1095000', 'Made-up Bank', 'offset', 'Payslips']) expect(raw).not.toContain(secret);
    const log = (await db(env.DATABASE_URL_CORE, null, `select action, detail from core.audit_log where user_id = $1 and module = 'workshop' order by id`, [uid])).rows;
    expect(log.map((l: any) => l.action)).toEqual(expect.arrayContaining(['save_board', 'read_board']));
    expect(JSON.stringify(log)).not.toContain('876000');
  });

  it('cleans the text on cards', async () => {
    const dirty = board([{ id: 1, t: 'text', x: 0, y: 0, w: 360, body: '<h3 onclick="x()">Plan</h3><script>alert(1)</script><img src=x onerror=alert(1)><p>Keep <b>this</b></p>' }]);
    expect((await req('PUT', url(), { board: dirty })).statusCode).toBe(200);
    expect((await req('GET', url())).json().board.cards[0].body).toBe('<h3>Plan</h3><p>Keep <b>this</b></p>');
  });

  it('a device saving from an older copy is told, and nothing is overwritten', async () => {
    const laptop = (await req('GET', url())).json();
    const phone = (await req('GET', url())).json();
    expect((await req('PUT', url(), { board: board([{ id: 1, t: 'note', x: 0, y: 0, w: 240, body: 'From the phone' }]), rev: phone.rev })).statusCode).toBe(200);
    expect((await req('PUT', url(), { board: BOARD, rev: laptop.rev })).statusCode).toBe(409);
    expect((await req('GET', url())).json().board.cards[0].body).toBe('From the phone');
    expect((await req('PUT', url(), { board: BOARD })).statusCode).toBe(200);   // "keep mine"
  });

  it('refuses anything that isn’t a proper board', async () => {
    const bad = [
      { board: { ...BOARD, extra: 1 } },
      { board: board([{ id: 1, t: 'script', x: 0, y: 0, w: 280 }]) },
      { board: board([{ id: 1, t: 'repay', x: 0, y: 0, w: 280, loan: -5, rate: 6, yrs: 30 }]) },
      { board: board([{ id: 1, t: 'repay', x: 0, y: 0, w: 280, loan: 500000, rate: 6, yrs: 30, onload: 'x' }]) },
      { board: board([{ id: 1, t: 'lvr', x: 0, y: 0, w: 280, price: '1000000', dep: 0 }]) },
      { board: board(Array.from({ length: 201 }, (_, i) => ({ id: i + 1, t: 'note', x: 0, y: 0, w: 240, body: '' }))) },
      { board: { x: 0, y: 0, z: 99, cards: [] } },
      { board: BOARD, rev: -1 },
      {},
    ];
    for (const payload of bad) expect((await req('PUT', url(), payload)).statusCode, JSON.stringify(payload).slice(0, 80)).toBe(400);
    expect((await req('GET', url())).json().board).toEqual(BOARD);   // unchanged by all of that
  });

  it('is private: no sign-in, wrong origin, another user, or a record that isn’t there', async () => {
    expect((await app.inject({ url: url() })).statusCode).toBe(401);
    expect((await app.inject({ method: 'PUT', url: url(), headers: { cookie, origin: 'https://evil.example' }, payload: { board: BOARD } })).statusCode).toBe(403);
    expect((await req('GET', url(), undefined, otherCookie)).statusCode).toBe(404);
    expect((await req('PUT', url(), { board: board() }, otherCookie)).statusCode).toBe(404);
    expect((await req('GET', '/api/workshop/00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
    expect((await req('GET', '/api/workshop/not-an-id')).statusCode).toBe(400);
    expect((await req('GET', url())).json().board).toEqual(BOARD);
  });

  it('a board can’t be moved onto another person', async () => {
    const other = (await req('POST', '/api/pipeline/leads', { firstName: 'Wqb', lastName: 'Bower' })).json().contactId;
    await db(env.DATABASE_URL_WORKSHOP, uid, 'update workshop.contact_board set contact_id = $1 where contact_id = $2', [other, contactId]);
    expect((await req('GET', `/api/workshop/${other}`)).statusCode).toBe(500);          // refuses to decrypt under the wrong person
    await db(env.DATABASE_URL_WORKSHOP, uid, 'update workshop.contact_board set contact_id = $2 where contact_id = $1', [other, contactId]);
    expect((await req('GET', url())).json().board).toEqual(BOARD);
  });

  it('boards saved the old way, on opportunities, move onto the person as one board', async () => {
    const lead = (await req('POST', '/api/pipeline/leads', { firstName: 'Wqm', lastName: 'Mover' })).json();
    const second = (await req('POST', '/api/pipeline/leads', { contactId: lead.contactId })).json();
    const one = board([{ id: 1, t: 'note', x: 0, y: 0, w: 240, body: 'First loan' }]);
    const two = board([{ id: 1, t: 'note', x: 0, y: 0, w: 240, body: 'Second loan' }]);
    for (const [rid, b] of [[lead.id, one], [second.id, two]] as const) {
      const s = await seal(JSON.stringify(b), `workshop:${rid}`);
      await db(env.DATABASE_URL_WORKSHOP, uid, 'insert into workshop.board (record_id, owner_id, ciphertext, iv, tag, key_id, wrapped_key) values ($1, $2, $3, $4, $5, $6, $7)', [rid, uid, s.ciphertext, s.iv, s.tag, s.keyId, s.wrappedKey]);
    }
    const got = (await req('GET', `/api/workshop/${lead.contactId}`)).json();
    expect(got.board.cards.map((c: any) => c.body).sort()).toEqual(['First loan', 'Second loan']);
    expect(new Set(got.board.cards.map((c: any) => c.id)).size).toBe(2);              // renumbered, no clashes
    expect((await db(env.DATABASE_URL_WORKSHOP, uid, 'select count(*)::int n from workshop.board where record_id in ($1, $2)', [lead.id, second.id])).rows[0].n).toBe(0);
    expect((await req('GET', `/api/workshop/${lead.contactId}`)).json()).toEqual(got);   // not added twice
  });
});
