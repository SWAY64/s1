import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.js';
import { asUser, poolFor, sql } from '../../core/db.js';
import { requireUser } from '../../core/auth.js';

// Column layouts for the Pipeline list, one per stage ("all" for All Stages).
// Only known column names and sensible widths are accepted.
const pool = () => poolFor('pipeline', config.DATABASE_URL_PIPELINE);
export const COLUMNS = ['received', 'client', 'status', 'bucket', 'value', 'referrer', 'next'] as const;
const Col = z.enum(COLUMNS);
const Key = z.string().regex(/^[A-Za-z][\w-]{0,39}$/);
const Layout = z.object({
  order: z.array(Col).max(COLUMNS.length).refine((a) => new Set(a).size === a.length, 'repeated column'),
  widths: z.partialRecord(Col, z.number().int().min(48).max(1200)),
}).strict();

export async function registerLayoutRoutes(app: FastifyInstance) {
  app.get('/api/pipeline/layouts', { preHandler: requireUser }, async (req) =>
    asUser(pool(), req.user!.id, async (tx) => {
      const r = await tx.execute(sql`select key, layout from pipeline.layout`);
      return Object.fromEntries((r.rows as any[]).map((x) => [x.key, x.layout]));
    }));

  app.put('/api/pipeline/layouts/:key', { preHandler: requireUser, bodyLimit: 4 * 1024 }, async (req) => {
    const key = Key.parse((req.params as any).key);
    const layout = Layout.parse(req.body);
    const uid = req.user!.id;
    await asUser(pool(), uid, (tx) => tx.execute(sql`
      insert into pipeline.layout (owner_id, key, layout) values (${uid}, ${key}, ${JSON.stringify(layout)}::jsonb)
      on conflict (owner_id, key) do update set layout = excluded.layout, updated_at = now()`));
    return { ok: true };
  });

  // Back to the standard layout for that stage.
  app.delete('/api/pipeline/layouts/:key', { preHandler: requireUser }, async (req) => {
    const key = Key.parse((req.params as any).key);
    await asUser(pool(), req.user!.id, (tx) => tx.execute(sql`delete from pipeline.layout where key = ${key}`));
    return { ok: true };
  });
}
