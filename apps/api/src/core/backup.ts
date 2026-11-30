// A complete copy of the signed-in user's data, as one file.
//
// Two uses: Sam's own backup of the live site, and bringing the private
// preview copy on his Mac up to date with live ("Load a copy").
//
// Each module hands over and takes back its own data through the service
// registry, so the core never reads a module's tables itself.
//   <module>.export   -> everything of the user's, readable (notes decrypted)
//   <module>.restore  -> replaces the user's data with what is in the file
// Loading a copy exists only outside production: the live site can never be
// overwritten from a file.
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { isDev } from '../config.js';
import { requireStepUp, requireUser } from './auth.js';
import { call } from './services.js';
import { sql, type Tx } from './db.js';

export const BACKUP_PARTS = ['contacts', 'pipeline', 'workshop'] as const;
type Rows = Record<string, unknown>[];
export type Part = Record<string, Rows>;

// Every row of a table, as plain data (dates and numbers keep their form).
export async function dump(tx: Tx, table: ReturnType<typeof sql>): Promise<Rows> {
  return ((await tx.execute(sql`select to_jsonb(t) as j from ${table} t`)).rows as { j: Record<string, unknown> }[]).map((r) => r.j);
}

// Puts rows back into a table. Only columns the table actually has are used,
// and a column missing from the file takes the table's own default, so a copy
// made by a slightly older or newer version still loads.
export async function load(tx: Tx, schema: string, table: string, rows: Rows, skip: string[] = []) {
  if (!rows.length) return;
  const cols = ((await tx.execute(sql`select column_name from information_schema.columns where table_schema = ${schema} and table_name = ${table}`)).rows as { column_name: string }[])
    .map((c) => c.column_name).filter((c) => !skip.includes(c) && rows.some((r) => c in r));
  if (!cols.length) return;
  const list = sql.join(cols.map((c) => sql.identifier(c)), sql`, `);
  const target = sql`${sql.identifier(schema)}.${sql.identifier(table)}`;
  for (let i = 0; i < rows.length; i += 500) {
    await tx.execute(sql`insert into ${target} (${list}) select ${list} from jsonb_populate_recordset(null::${target}, ${JSON.stringify(rows.slice(i, i + 500))}::jsonb)`);
  }
}

// New ids for restored rows, so a copy can be loaded more than once (or into
// another login) without clashing with what is already there.
export function remap(ids: unknown[]): Map<string, string> {
  return new Map(ids.filter((x): x is string => typeof x === 'string').map((id) => [id, randomUUID()]));
}

const rows = z.array(z.record(z.string(), z.unknown())).max(200_000);
const Backup = z.object({
  format: z.literal('s1-backup'), version: z.literal(1), exportedAt: z.string().max(40),
  contacts: z.record(z.string(), rows), pipeline: z.record(z.string(), rows), workshop: z.record(z.string(), rows),
}).passthrough();

export async function registerBackup(app: FastifyInstance) {
  // Is the passkey check fresh enough to download? (The page asks before it starts the download.)
  app.get('/api/backup/ready', { preHandler: requireStepUp }, async () => ({ ok: true }));

  // Download everything. Needs a passkey check within the last 5 minutes, and is logged by each module.
  app.get('/api/backup', { preHandler: requireStepUp, config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (req, reply) => {
    const uid = req.user!.id;
    const out: Record<string, unknown> = { format: 's1-backup', version: 1, exportedAt: new Date().toISOString() };
    for (const part of BACKUP_PARTS) {
      const data = await call<Part | null>(`${part}.export`, uid, { ip: req.ip }, null);
      if (!data) return reply.code(503).send({ error: 'part_unavailable', part });   // never hand over a copy with a piece missing
      out[part] = data;
    }
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Brisbane' }).format(new Date());
    return reply.header('content-type', 'application/json; charset=utf-8').header('content-disposition', `attachment; filename="s1-copy-${day}.json"`)
      .header('cache-control', 'no-store').send(JSON.stringify(out));
  });

  if (!isDev) return;
  // PREVIEW ONLY (not registered in production). Replaces everything the
  // signed-in user has in this copy with the contents of a downloaded file.
  app.post('/api/backup/restore', { preHandler: requireUser, bodyLimit: 96 * 1024 * 1024 }, async (req, reply) => {
    if (!isDev) return reply.code(404).send({ error: 'not_found' });
    const b = Backup.parse(req.body);
    const uid = req.user!.id;
    // Contacts first (it decides the new ids for people), then the pipeline (new ids for records), then Workshop.
    const people = await call<Record<string, string> | null>('contacts.restore', uid, { data: b.contacts, ip: req.ip }, null);
    if (!people) return reply.code(500).send({ error: 'restore_failed', part: 'contacts' });
    const records = await call<Record<string, string> | null>('pipeline.restore', uid, { data: b.pipeline, people, ip: req.ip }, null);
    if (!records) return reply.code(500).send({ error: 'restore_failed', part: 'pipeline' });
    const boards = await call<number | null>('workshop.restore', uid, { data: b.workshop, records, people, ip: req.ip }, null);
    if (boards === null) return reply.code(500).send({ error: 'restore_failed', part: 'workshop' });
    return { ok: true, contacts: Object.keys(people).length, records: Object.keys(records).length, boards };
  });
}
