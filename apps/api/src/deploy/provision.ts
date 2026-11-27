// Runs ON THE SERVER, as root, at every deploy. It makes sure the database
// logins and app secrets exist, then writes the app's settings file.
//
// Nobody ever sees the secrets it creates: passwords are generated here,
// stored in AWS Parameter Store (encrypted), and read back by the server.
// Safe to run again and again: it only creates what is missing.
import pg from 'pg';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFileSync, readFileSync, chmodSync, chownSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`missing setting ${k}`); return v; };
const PREFIX = need('S1_PARAM_PREFIX');           // e.g. /s1/prod
const DB_SECRET_ARN = need('S1_DB_SECRET_ARN');   // RDS master login, managed by AWS Secrets Manager
const DB_HOST = need('S1_DB_HOST');
const DB_NAME = need('S1_DB_NAME');
const KMS_KEY_ID = need('S1_KMS_KEY_ID');
const DOMAIN = need('S1_DOMAIN');
const CA = process.env.S1_RDS_CA ?? '/etc/s1/rds-ca.pem';
const ENV_FILE = process.env.S1_ENV_FILE ?? '/etc/s1/env';
const MIGRATE_ENV_FILE = process.env.S1_MIGRATE_ENV_FILE ?? '/etc/s1/migrate.env';
const APP_USER = process.env.S1_APP_USER ?? 's1';

// One login per module, plus the owner (migrations only). Same list as development.
const ROLES = ['s1_owner', 's1_core', 's1_contacts', 's1_pipeline'] as const;
const paramFor = (role: string) => `${PREFIX}/DATABASE_URL_${role.replace('s1_', '').toUpperCase()}`;

const aws = (...args: string[]) => execFileSync('aws', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function getParam(name: string): string | null {
  try { return aws('ssm', 'get-parameter', '--name', name, '--with-decryption', '--query', 'Parameter.Value', '--output', 'text'); }
  catch (e: any) { if (String(e.stderr ?? e).includes('ParameterNotFound')) return null; throw e; }
}
// The value goes through a private temporary file, never the command line,
// so it can't be seen in the server's process list.
function putParam(name: string, value: string) {
  const dir = mkdtempSync(join(tmpdir(), 's1-'));
  try {
    const f = join(dir, 'v'); writeFileSync(f, value, { mode: 0o600 });
    aws('ssm', 'put-parameter', '--name', name, '--type', 'SecureString', '--value', `file://${f}`, '--overwrite');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const secret = (bytes = 32) => randomBytes(bytes).toString('base64url');
const urlFor = (role: string, password: string) =>
  `postgres://${role}:${password}@${DB_HOST}:5432/${DB_NAME}?sslmode=verify-full&sslrootcert=${CA}`;
const ident = (s: string) => { if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error(`unsafe identifier ${s}`); return s; };
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

async function main() {
  // 1. Database logins.
  const master = JSON.parse(aws('secretsmanager', 'get-secret-value', '--secret-id', DB_SECRET_ARN, '--query', 'SecretString', '--output', 'text')) as { username: string; password: string };
  const db = new pg.Client({ host: DB_HOST, port: 5432, database: DB_NAME, user: master.username, password: master.password, ssl: { ca: readFileSync(CA, 'utf8'), rejectUnauthorized: true } });
  await db.connect();
  const urls: Record<string, string> = {};
  try {
    for (const role of ROLES) {
      let url = getParam(paramFor(role));
      const exists = (await db.query('select 1 from pg_roles where rolname = $1', [role])).rows.length > 0;
      if (!url) { url = urlFor(role, secret()); putParam(paramFor(role), url); }
      const password = decodeURIComponent(new URL(url).password);
      // Plain logins: no superuser, no create-role, cannot bypass row-level security.
      await db.query(`${exists ? 'alter' : 'create'} role ${ident(role)} login nosuperuser nocreaterole nocreatedb nobypassrls password ${lit(password)}`);
      urls[role] = urlFor(role, password); // rebuild, so a changed host or CA path is picked up
      if (urls[role] !== url) putParam(paramFor(role), urls[role]);
    }
    await db.query(`grant s1_owner to ${ident(master.username)}`);
    await db.query(`alter database ${ident(DB_NAME)} owner to s1_owner`);
    await db.query(`revoke all on database ${ident(DB_NAME)} from public`);
    for (const role of ROLES) await db.query(`grant connect on database ${ident(DB_NAME)} to ${ident(role)}`);
  } finally { await db.end(); }

  // 2. App secrets.
  let session = getParam(`${PREFIX}/SESSION_SECRET`);
  if (!session) { session = secret(48); putParam(`${PREFIX}/SESSION_SECRET`, session); }

  // 3. Google sign-in settings are entered by Sam in Parameter Store. Stop clearly if they're missing.
  const google = { GOOGLE_CLIENT_ID: getParam(`${PREFIX}/GOOGLE_CLIENT_ID`), GOOGLE_CLIENT_SECRET: getParam(`${PREFIX}/GOOGLE_CLIENT_SECRET`), ALLOWED_EMAILS: getParam(`${PREFIX}/ALLOWED_EMAILS`) };
  const missing = Object.entries(google).filter(([, v]) => !v).map(([k]) => `${PREFIX}/${k}`);
  if (missing.length) {
    console.error(`\nSTOPPED: these Parameter Store entries are missing. Add them (type SecureString), then run the deploy again:\n  ${missing.join('\n  ')}\n`);
    process.exit(2);
  }

  // 4. Settings files. Values are single-quoted: safe for both systemd and the shell.
  const q = (v: string) => { if (v.includes("'") || v.includes('\n')) throw new Error('unsafe character in a setting'); return `'${v}'`; };
  const app: Record<string, string> = {
    NODE_ENV: 'production', PORT: '4000', WEB_ORIGIN: `https://${DOMAIN}`, AWS_REGION: need('AWS_REGION'),
    SESSION_SECRET: session, NOTES_KMS_KEY_ID: KMS_KEY_ID,
    DATABASE_URL_CORE: urls.s1_core, DATABASE_URL_CONTACTS: urls.s1_contacts, DATABASE_URL_PIPELINE: urls.s1_pipeline,
    GOOGLE_CLIENT_ID: google.GOOGLE_CLIENT_ID!.trim(), GOOGLE_CLIENT_SECRET: google.GOOGLE_CLIENT_SECRET!.trim(), ALLOWED_EMAILS: google.ALLOWED_EMAILS!.trim(),
  };
  const write = (file: string, vars: Record<string, string>, group: string | null) => {
    writeFileSync(file, Object.entries(vars).map(([k, v]) => `${k}=${q(v)}`).join('\n') + '\n', { mode: 0o600 });
    if (group) { chownSync(file, 0, Number(execFileSync('id', ['-g', group], { encoding: 'utf8' }))); chmodSync(file, 0o640); }
    else chmodSync(file, 0o600);
  };
  write(ENV_FILE, app, APP_USER);                                            // readable by the app only
  write(MIGRATE_ENV_FILE, { DATABASE_URL_OWNER: urls.s1_owner }, null);      // root only: the app never gets the owner login
  console.log(`provision: database logins and settings are in place (${ROLES.length} logins, settings at ${ENV_FILE})`);
}

main().catch((e) => { console.error('provision failed:', e.message ?? e); process.exit(1); });
