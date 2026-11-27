// Database logins for S1: one per module plus the owner (migrations only).
// This is the database half of provisioning, kept free of AWS calls so it can
// be tested against a real Postgres with a limited admin login, like the one
// AWS's managed database gives us.
//
// Safe to run again and again:
//  - a login that doesn't exist is created (plain login: no superuser, no
//    create-role, no create-database, cannot bypass row-level security)
//  - a login that exists and whose password we know is left alone
//  - a login that exists but whose password is unknown gets a new password
//    (only the password is changed: a managed database's admin may not touch
//    the superuser flag of an existing login, even to say "no")
//  - every login's safety settings are then verified, and the run stops if
//    any is wrong
import type pg from 'pg';
import { randomBytes } from 'node:crypto';

export const newSecret = (bytes = 32) => randomBytes(bytes).toString('base64url');
const ident = (s: string) => { if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error(`unsafe identifier ${s}`); return `"${s}"`; };
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

export type LoginResult = { password: string; action: 'created' | 'password-reset' | 'unchanged' };

export async function ensureLogins(db: pg.Client, o: {
  master: string;                              // the admin login this runs as
  database: string;
  roles: readonly string[];                    // all logins, including the owner
  ownerRole: string;                           // owns the database and runs migrations
  known: Record<string, string | null>;        // passwords already stored, by role
}): Promise<Record<string, LoginResult>> {
  const out: Record<string, LoginResult> = {};

  for (const role of o.roles) {
    const exists = (await db.query('select 1 from pg_roles where rolname = $1', [role])).rows.length > 0;
    let password = o.known[role] ?? null;
    if (!exists) {
      password ??= newSecret();
      await db.query(`create role ${ident(role)} login nosuperuser nocreaterole nocreatedb nobypassrls password ${lit(password)}`);
      out[role] = { password, action: 'created' };
    } else if (!password) {
      password = newSecret();
      await db.query(`alter role ${ident(role)} password ${lit(password)}`);
      out[role] = { password, action: 'password-reset' };
    } else {
      out[role] = { password, action: 'unchanged' };
    }
  }

  // Verify, rather than re-apply, the safety settings.
  const flags = await db.query(
    'select rolname, rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls from pg_roles where rolname = any($1::text[])', [o.roles as string[]]);
  for (const r of flags.rows) {
    const bad = [r.rolsuper && 'superuser', r.rolcreaterole && 'create-role', r.rolcreatedb && 'create-database', r.rolbypassrls && 'bypass row-level security', !r.rolcanlogin && 'cannot log in'].filter(Boolean);
    if (bad.length) throw new Error(`login ${r.rolname} has unsafe settings: ${bad.join(', ')}`);
  }
  if (flags.rows.length !== o.roles.length) throw new Error('not every database login exists after setup');

  // The admin must be able to act as the owner role to hand the database to it.
  // (Having created the role is not enough on its own.)
  const canAct = (await db.query(`select pg_has_role($1, $2, 'SET') as ok`, [o.master, o.ownerRole])).rows[0].ok;
  if (!canAct) await db.query(`grant ${ident(o.ownerRole)} to ${ident(o.master)}`);

  const owner = (await db.query('select pg_get_userbyid(datdba) as owner from pg_database where datname = $1', [o.database])).rows[0]?.owner;
  if (owner !== o.ownerRole) await db.query(`alter database ${ident(o.database)} owner to ${ident(o.ownerRole)}`);

  // Only S1's own logins may connect.
  await db.query(`revoke all on database ${ident(o.database)} from public`);
  for (const role of o.roles) await db.query(`grant connect on database ${ident(o.database)} to ${ident(role)}`);
  return out;
}
