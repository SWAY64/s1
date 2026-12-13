import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.js';
import { asUser, poolFor, sql } from '../../core/db.js';
import { audit } from '../../core/audit.js';
import { requireUser } from '../../core/auth.js';
import { call } from '../../core/services.js';
import { syncStages } from './stage.js';

// Applicants on an opportunity: the primary (on the record) plus co-applicants.
const pool = () => poolFor('pipeline', config.DATABASE_URL_PIPELINE);
const Uuid = z.string().uuid();

export async function registerApplicants(app: FastifyInstance) {
  // Add a co-applicant (someone already in Contacts).
  app.post('/api/pipeline/:id/applicants', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const { contactId } = z.object({ contactId: Uuid }).strict().parse(req.body);
    const uid = req.user!.id;
    const known = await call<Record<string, string>>('contacts.names', uid, [contactId], {});
    if (!known[contactId]) return reply.code(400).send({ error: 'unknown_contact' });
    const out = await asUser(pool(), uid, async (tx) => {
      const r = (await tx.execute(sql`select contact_id from pipeline.record where id = ${id}`)).rows[0] as { contact_id: string } | undefined;
      if (!r) return 'missing';
      if (r.contact_id === contactId) return 'primary';
      await tx.execute(sql`insert into pipeline.co_applicant (record_id, contact_id) values (${id}, ${contactId}) on conflict do nothing`);
      await audit(tx, { userId: uid, module: 'pipeline', action: 'add_applicant', entity: 'record', entityId: id, ip: req.ip });
      return 'ok';
    });
    if (out === 'ok') await syncStages(uid, [contactId]);
    return out === 'ok' ? reply.code(201).send({ ok: true }) : out === 'primary' ? reply.code(409).send({ error: 'already_primary' }) : reply.code(404).send({ error: 'not_found' });
  });

  app.delete('/api/pipeline/:id/applicants/:cid', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id), cid = Uuid.parse((req.params as any).cid);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      const r = await tx.execute(sql`delete from pipeline.co_applicant where record_id = ${id} and contact_id = ${cid}`);
      if (r.rowCount) await audit(tx, { userId: uid, module: 'pipeline', action: 'remove_applicant', entity: 'record', entityId: id, ip: req.ip });
      return (r.rowCount ?? 0) > 0;
    });
    if (ok) await syncStages(uid, [cid]);
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  // Guarantors: on the opportunity like co-applicants, but not applying (no stage label, never the primary).
  app.post('/api/pipeline/:id/guarantors', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const { contactId } = z.object({ contactId: Uuid }).strict().parse(req.body);
    const uid = req.user!.id;
    const known = await call<Record<string, string>>('contacts.names', uid, [contactId], {});
    if (!known[contactId]) return reply.code(400).send({ error: 'unknown_contact' });
    const out = await asUser(pool(), uid, async (tx) => {
      if (!(await tx.execute(sql`select 1 from pipeline.record where id = ${id}`)).rows.length) return false;
      await tx.execute(sql`insert into pipeline.guarantor (record_id, contact_id) values (${id}, ${contactId}) on conflict do nothing`);
      await audit(tx, { userId: uid, module: 'pipeline', action: 'add_guarantor', entity: 'record', entityId: id, ip: req.ip });
      return true;
    });
    return out ? reply.code(201).send({ ok: true }) : reply.code(404).send({ error: 'not_found' });
  });

  app.delete('/api/pipeline/:id/guarantors/:cid', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id), cid = Uuid.parse((req.params as any).cid);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      const r = await tx.execute(sql`delete from pipeline.guarantor where record_id = ${id} and contact_id = ${cid}`);
      if (r.rowCount) await audit(tx, { userId: uid, module: 'pipeline', action: 'remove_guarantor', entity: 'record', entityId: id, ip: req.ip });
      return (r.rowCount ?? 0) > 0;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

}
