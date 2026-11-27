import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { ensureLogins } from '../src/deploy/logins.js';

// The database-login setup that runs on the server at every release, tested
// against a real Postgres using an admin login with the same limits as the one
// a managed database gives us: it can create logins and databases, but it is
// NOT a superuser. The first live installs failed on exactly that difference.
// Everything here uses throwaway names; the real s1_* logins are not touched.
const PORT = 54329;
const SUPER = { host: '127.0.0.1', port: PORT, user: 'postgres', password: process.env.PG_SUPER_PASSWORD, database: 'postgres' };
const ADMIN = 't_prov_admin', ADMIN_PW = 'admin-' + Math.random().toString(36).slice(2);
const DB = 't_prov_db';
const ROLES = ['t_prov_owner', 't_prov_a', 't_prov_b'] as const;
const OWNER = 't_prov_owner';

async function superuser<T>(fn: (c: pg.Client) => Promise<T>) {
  const c = new pg.Client(SUPER); await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}
async function asAdmin<T>(fn: (c: pg.Client) => Promise<T>) {
  const c = new pg.Client({ host: '127.0.0.1', port: PORT, user: ADMIN, password: ADMIN_PW, database: DB }); await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}
async function canLogin(role: string, password: string) {
  const c = new pg.Client({ host: '127.0.0.1', port: PORT, user: role, password, database: DB });
  try { await c.connect(); await c.query('select 1'); return true; } catch { return false; } finally { await c.end().catch(() => {}); }
}
async function cleanUp() {
  await superuser(async (c) => {
    await c.query(`drop database if exists ${DB} with (force)`);
    for (const r of [...ROLES, ADMIN]) await c.query(`drop role if exists ${r}`);
  });
}
const run = (known: Record<string, string | null>) =>
  asAdmin((c) => ensureLogins(c, { master: ADMIN, database: DB, roles: ROLES, ownerRole: OWNER, known }));
const none = () => Object.fromEntries(ROLES.map((r) => [r, null]));
const passwords = (r: Awaited<ReturnType<typeof run>>) => Object.fromEntries(ROLES.map((x) => [x, r[x].password]));

beforeAll(async () => {
  await cleanUp();
  await superuser(async (c) => {
    await c.query(`create role ${ADMIN} login createrole createdb nosuperuser password '${ADMIN_PW}'`);
    await c.query(`create database ${DB} owner ${ADMIN}`);
  });
});
afterAll(cleanUp);

describe('database-login setup with a limited admin (as on the managed database)', () => {
  let first: Awaited<ReturnType<typeof run>>;

  it('first run creates every login, and each can sign in', async () => {
    first = await run(none());
    for (const r of ROLES) {
      expect(first[r].action).toBe('created');
      expect(await canLogin(r, first[r].password)).toBe(true);
      expect(await canLogin(r, 'wrong-password')).toBe(false);
    }
    const owner = await superuser((c) => c.query('select pg_get_userbyid(datdba) as o from pg_database where datname = $1', [DB]));
    expect(owner.rows[0].o).toBe(OWNER);
  });

  it('the old approach really is refused for a limited admin (the live failure)', async () => {
    await expect(asAdmin((c) => c.query(`alter role t_prov_a login nosuperuser nocreaterole nocreatedb nobypassrls password 'x'`)))
      .rejects.toThrow(/permission denied to alter role/);
  });

  it('second and third runs change nothing and still succeed', async () => {
    for (let i = 0; i < 2; i++) {
      const again = await run(passwords(first));
      for (const r of ROLES) {
        expect(again[r].action).toBe('unchanged');
        expect(again[r].password).toBe(first[r].password);
        expect(await canLogin(r, first[r].password)).toBe(true);
      }
    }
  });

  it('a login whose password was lost gets a new one; the others are untouched', async () => {
    const r = await run({ ...passwords(first), t_prov_a: null });
    expect(r.t_prov_a.action).toBe('password-reset');
    expect(r.t_prov_a.password).not.toBe(first.t_prov_a.password);
    expect(await canLogin('t_prov_a', r.t_prov_a.password)).toBe(true);
    expect(await canLogin('t_prov_a', first.t_prov_a.password)).toBe(false);
    expect(r.t_prov_b.action).toBe('unchanged');
    first = r;
  });

  it('logins are plain: no superuser, no create-role, no create-database, no bypass of row-level security', async () => {
    const f = await superuser((c) => c.query('select rolsuper, rolcreaterole, rolcreatedb, rolbypassrls from pg_roles where rolname = any($1::text[])', [ROLES as unknown as string[]]));
    expect(f.rows).toHaveLength(ROLES.length);
    for (const row of f.rows) expect(row).toEqual({ rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolbypassrls: false });
  });

  it('only the listed logins may connect to the database', async () => {
    await superuser((c) => c.query(`create role t_prov_stranger login password 'stranger-pw'`));
    try { expect(await canLogin('t_prov_stranger', 'stranger-pw')).toBe(false); }
    finally { await superuser((c) => c.query('drop role t_prov_stranger')); }
  });

  it('stops if a login has been given unsafe settings', async () => {
    await superuser((c) => c.query('alter role t_prov_b createdb'));
    await expect(run(passwords(first))).rejects.toThrow(/t_prov_b has unsafe settings: create-database/);
    await superuser((c) => c.query('alter role t_prov_b nocreatedb'));
    await run(passwords(first));
  });

  it('refuses names that could smuggle in SQL', async () => {
    await expect(asAdmin((c) => ensureLogins(c, { master: ADMIN, database: DB, roles: ['t_prov_x"; drop role t_prov_a; --'], ownerRole: OWNER, known: {} })))
      .rejects.toThrow(/unsafe identifier/);
  });
});
