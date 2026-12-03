import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.js';
import { syncStages, peopleOn } from './stage.js';
import { asUser, poolFor, showBin, sql } from '../../core/db.js';
import { audit } from '../../core/audit.js';
import { requireUser } from '../../core/auth.js';
import { call, provide } from '../../core/services.js';

// Deleting an opportunity, and getting it back. A deleted opportunity is
// hidden everywhere but kept for 30 days in Recently deleted.
const pool = () => poolFor('pipeline', config.DATABASE_URL_PIPELINE);
const Uuid = z.string().uuid();
const KEEP = sql`now() - interval '30 days'`;

export async function registerPipelineBin(app: FastifyInstance) {
  app.delete('/api/pipeline/:id', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const uid = req.user!.id;
    let people: string[] = [];
    const ok = await asUser(pool(), uid, async (tx) => {
      people = await peopleOn(tx, id);   // read before it's hidden
      await showBin(tx);   // the row must stay visible to this step once marked deleted
      const r = await tx.execute(sql`update pipeline.record set deleted_at = now() where id = ${id} and deleted_at is null`);
      if (r.rowCount) await audit(tx, { userId: uid, module: 'pipeline', action: 'delete', entity: 'record', entityId: id, ip: req.ip });
      return (r.rowCount ?? 0) > 0;
    });
    if (ok) await syncStages(uid, people);   // their Lead / Deal / Client label no longer counts this one
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  app.get('/api/pipeline/bin', { preHandler: requireUser }, async (req) => {
    const uid = req.user!.id;
    const rows = await asUser(pool(), uid, async (tx) => {
      await showBin(tx);
      await tx.execute(sql`delete from pipeline.record where deleted_at < ${KEEP}`);
      return (await tx.execute(sql`
        select r.id, r.contact_id, r.grp, g.label as grp_label, r.status, r.value, r.deleted_at
        from pipeline.record r left join pipeline.grp g on g.key = r.grp
        where r.deleted_at is not null order by r.deleted_at desc`)).rows as any[];
    });
    const names = await call<Record<string, string>>('contacts.binNames', uid, [...new Set(rows.map((r) => r.contact_id))], {});
    return rows.map((r) => ({ ...r, name: names[r.contact_id] ?? '—' }));
  });

  // Restore: the opportunity comes back, and so does its person if they were deleted too.
  app.post('/api/pipeline/:id/restore', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const uid = req.user!.id;
    const contact = await asUser(pool(), uid, async (tx) => {
      await showBin(tx);
      const r = await tx.execute(sql`update pipeline.record set deleted_at = null where id = ${id} and deleted_at is not null returning contact_id`);
      if (r.rows.length) await audit(tx, { userId: uid, module: 'pipeline', action: 'restore', entity: 'record', entityId: id, ip: req.ip });
      return (r.rows[0] as { contact_id: string } | undefined)?.contact_id ?? null;
    });
    if (!contact) return reply.code(404).send({ error: 'not_found' });
    await call('contacts.undelete', uid, contact, false);
    await syncStages(uid, await asUser(pool(), uid, (tx) => peopleOn(tx, id)));
    return { ok: true };
  });

  app.delete('/api/pipeline/:id/forever', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      await showBin(tx);
      const r = await tx.execute(sql`delete from pipeline.record where id = ${id} and deleted_at is not null`);
      if (r.rowCount) await audit(tx, { userId: uid, module: 'pipeline', action: 'delete_forever', entity: 'record', entityId: id, ip: req.ip });
      return (r.rowCount ?? 0) > 0;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  // A person removed for good takes their deleted opportunities with them.
  provide('pipeline.purgeFor', async (userId: string, contactId: string) =>
    asUser(pool(), userId, async (tx) => { await showBin(tx); await tx.execute(sql`delete from pipeline.record where contact_id = ${contactId} and deleted_at is not null`); return true; }));
}
