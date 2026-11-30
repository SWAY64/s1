import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';

// "Download a copy" and "Load a copy": everything a user has, out to one file
// and back in. Made-up data; both test users are emptied afterwards.
const env = process.env as Record<string, string>;
const WEB = env.WEB_ORIGIN;
let app: FastifyInstance;
type Who = { id: string; fresh: string; stale: string };
let a: Who, b: Who;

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
const req = (method: string, url: string, who: string, payload?: unknown) =>
  app.inject({ method: method as any, url, headers: { cookie: who, ...(method === 'GET' ? {} : { origin: WEB }) }, ...(payload !== undefined ? { payload: payload as any } : {}) });
const wipe = async (uid: string) => {
  await db(env.DATABASE_URL_WORKSHOP, uid, 'delete from workshop.board');
  await db(env.DATABASE_URL_WORKSHOP, uid, 'delete from workshop.contact_board');
  await db(env.DATABASE_URL_PIPELINE, uid, 'delete from pipeline.record');
  await db(env.DATABASE_URL_CONTACTS, uid, 'delete from contacts.contact');
};
const BOARD = { x: 10, y: 20, z: 1, cards: [{ id: 1, t: 'repay', x: 0, y: 0, w: 280, loan: 640000, rate: 6.1, yrs: 30 }, { id: 2, t: 'note', x: 300, y: 0, w: 240, body: 'Offset account' }] };
// What a user has, in a form that doesn't depend on ids.
const picture = async (who: Who) => {
  const contacts = (await req('GET', '/api/contacts', who.fresh)).json().map((c: any) => [`${c.first_name} ${c.last_name}`.trim(), c.business, c.mobile, c.suburb, c.badges.join('+')]).sort();
  const recs = (await req('GET', '/api/pipeline', who.fresh)).json();
  const records = [];
  for (const r of recs) {
    const full = (await req('GET', `/api/pipeline/${r.id}`, who.fresh)).json();
    const activity = (await req('GET', `/api/pipeline/${r.id}/activity`, who.fresh)).json().map((x: any) => x.kind === 'note' ? `note:${x.body}` : `${x.from_status ?? 'new'}>${x.to_status}@${String(x.at).slice(0, 10)}`).sort();
    const notes = (await req('GET', `/api/contacts/${full.contact_id}/fact-find`, who.fresh)).json().html;
    const board = (await req('GET', `/api/workshop/${full.contact_id}`, who.fresh)).json().board;
    const rels = (await req('GET', `/api/contacts/${full.contact_id}/relationships`, who.fresh)).json().map((x: any) => `${x.direction}:${x.label}:${x.name}`).sort();
    records.push({ name: full.name, grp: full.grp, status: full.status, value: full.value, referrer: full.referrer, lodged: full.lodged_on, settled: full.settled_on, source: full.source, fee: full.referral_fee_payable, notes, activity, board, rels });
  }
  records.sort((x, y) => (x.name + x.grp).localeCompare(y.name + y.grp));
  return { contacts, records };
};

beforeAll(async () => {
  app = await buildServer();
  const user = async (email: string): Promise<Who> => {
    const id = (await db(env.DATABASE_URL_CORE, null, `insert into core.users (email, name) values ($1, 'Backup test') on conflict (email) do update set name = excluded.name returning id`, [email])).rows[0].id;
    const cookie = (su: number) => 's1_session=' + encodeURIComponent(app.signCookie(JSON.stringify({ uid: id, exp: Date.now() + 600_000, su })));
    return { id, fresh: cookie(Date.now()), stale: cookie(Date.now() - 6 * 60_000) };   // fresh: passkey checked just now; stale: 6 minutes ago
  };
  a = await user('backup-a@s1.local'); b = await user('backup-b@s1.local');
  await wipe(a.id); await wipe(b.id);

  const load = async (kind: string, to: string, lines: string[]) => expect((await req('POST', `/api/${to}/import`, a.fresh, { kind, csv: lines.join('\n'), dryRun: false })).statusCode).toBe(200);
  await load('referrers', 'contacts', ['Business,Suburb,State,First Name,Last Name,Mobile,Ref. Fee Conf.', 'Uq Realty,Manly,NSW,Uqref,Agent,0411 000 111,Yes']);
  await load('leads', 'pipeline', ['Date,Client Name,Source,Referrer,Comments,Deal Status', '03/11/2026,Uqa One,Referral,Uqref Agent,Keen to move,Follow Up', '04/11/2026,Uqb Two,Website,,,TBC']);
  await load('lodgements', 'pipeline', ['Client Name,Loan Amount,Lodgement Date', 'Uqa One,"$640,000",10/11/2026']);
  const one = (await req('GET', '/api/pipeline', a.fresh)).json().find((r: any) => r.name === 'Uqa One');
  const contact = (await req('GET', `/api/pipeline/${one.id}`, a.fresh)).json().contact_id;
  await req('PUT', `/api/contacts/${contact}/fact-find`, a.fresh, { html: '<h4>Deal Summary</h4><ul><li>Salary <b>$185,000</b></li></ul>' });
  await req('PUT', `/api/workshop/${contact}`, a.fresh, { board: BOARD });
  await req('PATCH', `/api/pipeline/${one.id}`, a.fresh, { referralFeePayable: false });
  await req('POST', `/api/contacts/${contact}/relationships`, a.fresh, { label: 'Co-applicant (wife)', firstName: 'Uqc', lastName: 'One' });
});
afterAll(async () => { await wipe(a.id); await wipe(b.id); await app.close(); await closeAll(); });

describe('download a copy, load a copy', () => {
  let file: any;

  it('needs a passkey check within the last five minutes', async () => {
    expect((await app.inject({ url: '/api/backup' })).statusCode).toBe(401);
    expect((await req('GET', '/api/backup', a.stale)).statusCode).toBe(403);
    expect((await req('GET', '/api/backup/ready', a.stale)).json()).toEqual({ error: 'step_up_required' });
    expect((await req('GET', '/api/backup/ready', a.fresh)).json()).toEqual({ ok: true });
  });

  it('downloads everything as one file, with notes and boards readable, and logs it', async () => {
    const since = (await db(env.DATABASE_URL_CORE, null, 'select now() as t')).rows[0].t;   // the log is append-only: look only at this run's entries
    const r = await req('GET', '/api/backup', a.fresh);
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-disposition']).toMatch(/^attachment; filename="s1-copy-\d{4}-\d{2}-\d{2}\.json"$/);
    expect(r.headers['cache-control']).toBe('no-store');
    file = r.json();
    expect(file).toMatchObject({ format: 's1-backup', version: 1 });
    expect(file.contacts.contact).toHaveLength(4);            // referrer, two clients, the co-applicant
    expect(file.contacts.relationship).toHaveLength(2);       // referred by, co-applicant
    expect(file.pipeline.record).toHaveLength(2);
    expect(file.contacts.fact_find).toEqual([{ contact_id: expect.any(String), html: '<h4>Deal Summary</h4><ul><li>Salary <b>$185,000</b></li></ul>' }]);
    expect(file.workshop.contact_board).toEqual([{ contact_id: expect.any(String), board: BOARD }]);
    expect([file.pipeline.call_notes, file.workshop.board]).toEqual([[], []]);   // nothing left the old way
    const log = (await db(env.DATABASE_URL_CORE, null, `select module, detail from core.audit_log where user_id = $1 and action = 'export' and at >= $2 order by id`, [a.id, since])).rows;
    expect(log.map((l: any) => l.module).sort()).toEqual(['contacts', 'pipeline', 'workshop']);
    expect(JSON.stringify(log)).not.toContain('Uqa');
  });

  it('only one’s own data is in it', async () => {
    const other = (await req('GET', '/api/backup', b.fresh)).json();
    expect([other.contacts.contact, other.contacts.fact_find, other.pipeline.record, other.workshop.contact_board]).toEqual([[], [], [], []]);
  });

  it('loading it into another account reproduces everything', async () => {
    const before = await picture(a);
    expect(before.records[0]).toMatchObject({ name: 'Uqa One', grp: 'Lodged', value: '640000.00', referrer: 'Uqref Agent', lodged: '2026-11-10', fee: false, board: BOARD });
    const r = await req('POST', '/api/backup/restore', b.fresh, file);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ ok: true, contacts: 4, records: 2, boards: 1 });
    expect(await picture(b)).toEqual(before);
    expect(await picture(a)).toEqual(before);                 // the original is untouched
    // Nothing is shared: every id is new, and the notes are encrypted afresh for their new record.
    const ids = async (who: Who) => (await req('GET', '/api/pipeline', who.fresh)).json().map((x: any) => x.id).sort();
    const mine = await ids(a), theirs = await ids(b);
    expect(mine.some((id: string) => theirs.includes(id))).toBe(false);
  });

  it('loading again replaces what is there, without doubling up', async () => {
    await req('POST', '/api/pipeline/leads', b.fresh, { firstName: 'Uqz', lastName: 'Extra' });
    expect((await req('GET', '/api/contacts', b.fresh)).json()).toHaveLength(5);
    expect((await req('POST', '/api/backup/restore', b.fresh, file)).statusCode).toBe(200);
    expect(await picture(b)).toEqual(await picture(a));
    expect((await req('GET', '/api/contacts', b.fresh)).json()).toHaveLength(4);
  });

  it('refuses anything that isn’t a copy from S1, and changes nothing', async () => {
    const before = await picture(b);
    expect((await req('POST', '/api/backup/restore', b.fresh, { format: 'something-else', version: 1 })).statusCode).toBe(400);
    expect((await req('POST', '/api/backup/restore', b.fresh, { ...file, version: 2 })).statusCode).toBe(400);
    expect((await req('POST', '/api/backup/restore', b.fresh, { ...file, contacts: 'nope' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/backup/restore', headers: { origin: WEB }, payload: file })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/backup/restore', headers: { cookie: b.fresh, origin: 'https://evil.example' }, payload: file })).statusCode).toBe(403);
    expect(await picture(b)).toEqual(before);
  });

  it('a copy that was tampered with can’t smuggle in someone else’s rows or a bad board', async () => {
    const bad = JSON.parse(JSON.stringify(file));
    bad.contacts.contact[0].owner_id = a.id;                                  // claims to belong to someone else
    bad.workshop.contact_board[0].board = { x: 0, y: 0, z: 1, cards: [{ id: 1, t: 'evil', x: 0, y: 0, w: 280 }] };
    bad.contacts.fact_find[0].html = '<script>alert(1)</script><p>ok</p>';
    expect((await req('POST', '/api/backup/restore', b.fresh, bad)).statusCode).toBe(200);
    expect((await req('GET', '/api/contacts', b.fresh)).json()).toHaveLength(4); // all four are B's, none went to A
    expect((await req('GET', '/api/contacts', a.fresh)).json()).toHaveLength(4);
    const one = (await req('GET', '/api/pipeline', b.fresh)).json().find((r: any) => r.name === 'Uqa One');
    const who = (await req('GET', `/api/pipeline/${one.id}`, b.fresh)).json().contact_id;
    expect((await req('GET', `/api/workshop/${who}`, b.fresh)).json()).toEqual({ board: null, rev: 0 });
    expect((await req('GET', `/api/contacts/${who}/fact-find`, b.fresh)).json().html).toBe('<p>ok</p>');
  });
});
