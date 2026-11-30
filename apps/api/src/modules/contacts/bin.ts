import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.js';
import { asUser, poolFor, showBin, sql } from '../../core/db.js';
import { audit } from '../../core/audit.js';
import { requireUser } from '../../core/auth.js';
import { call, provide } from '../../core/services.js';

// Deleted contacts: kept for 30 days in Recently deleted, then removed for good.
const pool = () => poolFor('contacts', config.DATABASE_URL_CONTACTS);
const Uuid = z.string().uuid();
const KEEP = sql`now() - interval '30 days'`;

export async function registerContactBin(app: FastifyInstance) {
  app.get('/api/contacts/bin', { preHandler: requireUser }, async (req) => {
    const uid = req.user!.id;
    const { rows, gone } = await asUser(pool(), uid, async (tx) => {
      await showBin(tx);
      const old = (await tx.execute(sql`delete from contacts.contact where deleted_at < ${KEEP} returning id`)).rows as { id: string }[];
      const r = await tx.execute(sql`
        select c.id, trim(c.first_name || ' ' || c.last_name) as name, c.business, c.deleted_at,
               coalesce((select array_agg(b.badge order by b.badge) from contacts.badge b where b.contact_id = c.id), '{}') as badges
        from contacts.contact c where c.deleted_at is not null order by c.deleted_at desc`);
      return { rows: r.rows, gone: old.map((x) => x.id) };
    });
    for (const id of gone) { await call('pipeline.purgeFor', uid, id, false); await call('workshop.purgeFor', uid, id, 0); }
    return rows;
  });

  app.post('/api/contacts/:id/restore', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      await showBin(tx);
      const r = await tx.execute(sql`update contacts.contact set deleted_at = null where id = ${id} and deleted_at is not null`);
      if (r.rowCount) await audit(tx, { userId: uid, module: 'contacts', action: 'restore', entity: 'contact', entityId: id, ip: req.ip });
      return (r.rowCount ?? 0) > 0;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  app.delete('/api/contacts/:id/forever', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      await showBin(tx);
      const r = await tx.execute(sql`delete from contacts.contact where id = ${id} and deleted_at is not null`);
      if (r.rowCount) await audit(tx, { userId: uid, module: 'contacts', action: 'delete_forever', entity: 'contact', entityId: id, ip: req.ip });
      return (r.rowCount ?? 0) > 0;
    });
    if (!ok) return reply.code(404).send({ error: 'not_found' });
    await call('pipeline.purgeFor', uid, id, false);
    await call('workshop.purgeFor', uid, id, 0);
    return { ok: true };
  });

  // Names for the Recently deleted list, including people who are deleted themselves.
  provide('contacts.binNames', async (userId: string, ids: string[]) => {
    if (!ids.length) return {};
    return asUser(pool(), userId, async (tx) => {
      await showBin(tx);
      const r = await tx.execute(sql`select id, first_name, last_name from contacts.contact where id in ${ids}`);
      return Object.fromEntries((r.rows as any[]).map((c) => [c.id, `${c.first_name} ${c.last_name}`.trim()]));
    });
  });
  // Restoring an opportunity brings its person back too.
  provide('contacts.undelete', async (userId: string, id: string) =>
    asUser(pool(), userId, async (tx) => { await showBin(tx); await tx.execute(sql`update contacts.contact set deleted_at = null where id = ${id}`); return true; }));
}
