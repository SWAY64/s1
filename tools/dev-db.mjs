// Local development database. Runs a private Postgres 17 inside .data/pg,
// listening only on 127.0.0.1 (never reachable from other machines).
// First run: creates the database, one login per module, and writes .env
// with random secrets. .env and .data are git-ignored and live on the
// FileVault-encrypted disk. Never used in production (AWS RDS there).
import EmbeddedPostgres from 'embedded-postgres';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = join(root, '.data', 'pg');
const envFile = join(root, '.env');
const PORT = 54329;
const DB = 's1';

// One database login per module, so a fault or bug in one module can only
// touch its own schema. The owner login runs migrations only.
const ROLES = ['s1_owner', 's1_core', 's1_contacts', 's1_pipeline', 's1_workshop'];
const envKey = (role) => `DATABASE_URL_${role.replace('s1_', '').toUpperCase()}`;

const secret = (n = 24) => randomBytes(n).toString('base64url');

function loadEnv() {
  if (!existsSync(envFile)) return null;
  const out = {};
  for (const line of readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

let env = loadEnv();
const firstRun = !existsSync(join(dataDir, 'PG_VERSION'));
if (firstRun || !env) {
  const pw = Object.fromEntries(['SUPER', ...ROLES].map((r) => [r, secret()]));
  const url = (role) => `postgres://${role}:${pw[role]}@127.0.0.1:${PORT}/${DB}`;
  env = {
    NODE_ENV: 'development',
    PORT: '4000',
    WEB_ORIGIN: 'http://127.0.0.1:5173',
    SESSION_SECRET: secret(48),
    // Development stand-in for the AWS KMS key that encrypts Initial Call notes.
    NOTES_KEY: randomBytes(32).toString('base64'),
    PG_SUPER_PASSWORD: pw.SUPER,
    DATABASE_URL_OWNER: url('s1_owner'),
    DATABASE_URL_CORE: url('s1_core'),
    DATABASE_URL_CONTACTS: url('s1_contacts'),
    DATABASE_URL_PIPELINE: url('s1_pipeline'),
    DATABASE_URL_WORKSHOP: url('s1_workshop'),
  };
  writeFileSync(envFile, Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', { mode: 0o600 });
  console.log('Wrote .env with fresh random secrets (git-ignored).');
}

// A module added since this .env was written gets its login now: a fresh
// random password, appended to .env. Nothing is printed.
{
  const added = [];
  for (const role of ROLES) {
    if (env[envKey(role)]) continue;
    env[envKey(role)] = `postgres://${role}:${secret()}@127.0.0.1:${PORT}/${DB}`;
    added.push(`${envKey(role)}=${env[envKey(role)]}`);
  }
  if (added.length) {
    const cur = readFileSync(envFile, 'utf8');
    writeFileSync(envFile, cur + (cur.endsWith('\n') ? '' : '\n') + added.join('\n') + '\n', { mode: 0o600 });
    console.log(`Added ${added.length} new database login(s) to .env.`);
  }
}

mkdirSync(join(root, '.data'), { recursive: true });
const pg = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: 'postgres',
  password: env.PG_SUPER_PASSWORD,
  port: PORT,
  persistent: true,
  onLog: () => {},
  postgresFlags: ['-c', 'listen_addresses=127.0.0.1'],
});

if (firstRun) {
  console.log('Creating the local database (first run only)...');
  await pg.initialise();
}
await pg.start();

const client = pg.getPgClient();
await client.connect();
const { rows } = await client.query('select 1 from pg_database where datname = $1', [DB]);
if (!rows.length) await client.query(`create database ${DB}`);
for (const role of ROLES) {
  const pass = new URL(env[envKey(role)]).password;
  const exists = (await client.query('select 1 from pg_roles where rolname = $1', [role])).rows.length;
  // Plain logins: no superuser, no create-role, no bypassing row-level security.
  const sql = `${exists ? 'alter' : 'create'} role ${role} login nosuperuser nocreaterole nocreatedb nobypassrls password '${pass.replace(/'/g, "''")}'`;
  await client.query(sql);
}
await client.query(`alter database ${DB} owner to s1_owner`);
await client.query(`revoke all on database ${DB} from public`);
for (const role of ROLES) await client.query(`grant connect on database ${DB} to ${role}`);
await client.end();

console.log(`Local database running on 127.0.0.1:${PORT} (database "${DB}"). Press Ctrl+C to stop.`);
const stop = async () => { await pg.stop(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
