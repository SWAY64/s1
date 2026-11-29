import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.js';
import { asUser, poolFor, showBin, sql } from '../../core/db.js';
import { audit } from '../../core/audit.js';
import { requireUser } from '../../core/auth.js';
import { call } from '../../core/services.js';

// Deleting a contact. Only someone with no opportunities of their own and none
// referred: otherwise Pipeline would be left pointing at nobody (merge them
// into the right contact instead). They go to Recently deleted for 30 days
// (restorable), then are removed for good with their links and notes. Logged.
const pool = () => poolFor('contacts', config.DATABASE_URL_CONTACTS);
const Uuid = z.string().uuid();

export async function registerContactRemove(app: FastifyInstance) {
  app.delete('/api/contacts/:id', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const uid = req.user!.id;
    const known = await asUser(pool(), uid, async (tx) => (await tx.execute(sql`select 1 from contacts.contact where id = ${id}`)).rows.length > 0);
    if (!known) return reply.code(404).send({ error: 'not_found' });
    const loans = await call<{ own: number; referred: number } | null>('pipeline.loansFor', uid, id, null);
    if (!loans) return reply.code(503).send({ error: 'pipeline_unavailable' });
    if (loans.own || loans.referred) return reply.code(409).send({ error: 'has_loans', ...loans });
    await asUser(pool(), uid, async (tx) => {
      await showBin(tx);   // the row must stay visible to this step once marked deleted
      await tx.execute(sql`update contacts.contact set deleted_at = now() where id = ${id} and deleted_at is null`);
      await audit(tx, { userId: uid, module: 'contacts', action: 'delete', entity: 'contact', entityId: id, ip: req.ip });
    });
    return { ok: true };
  });
}
