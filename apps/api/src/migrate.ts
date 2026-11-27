import pg from 'pg';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

// Applies migrations/NNN_*.sql in order, once each, as the owner login.
// A changed file that was already applied stops the run (no silent drift).
const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const url = process.env.DATABASE_URL_OWNER;
if (!url) throw new Error('DATABASE_URL_OWNER is not set');

const client = new pg.Client({ connectionString: url });
await client.connect();
await client.query(`create table if not exists public.s1_migrations (
  name text primary key, sha256 text not null, applied_at timestamptz not null default now())`);
const done = new Map((await client.query('select name, sha256 from public.s1_migrations')).rows.map((r) => [r.name, r.sha256]));

for (const file of readdirSync(dir).filter((f) => /^\d{3}_.*\.sql$/.test(f)).sort()) {
  const body = readFileSync(join(dir, file), 'utf8');
  const sha = createHash('sha256').update(body).digest('hex');
  if (done.has(file)) {
    if (done.get(file) !== sha) throw new Error(`${file} was changed after it was applied. Add a new migration instead.`);
    continue;
  }
  await client.query('begin');
  try {
    await client.query(body);
    await client.query('insert into public.s1_migrations (name, sha256) values ($1, $2)', [file, sha]);
    await client.query('commit');
    console.log('applied', file);
  } catch (err) {
    await client.query('rollback');
    console.error('failed', file);
    throw err;
  }
}
await client.end();
console.log('migrations up to date');
