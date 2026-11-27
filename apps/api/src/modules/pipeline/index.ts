import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.js';
import { asUser, poolFor, sql } from '../../core/db.js';
import { audit } from '../../core/audit.js';
import { requireUser } from '../../core/auth.js';
import { emit } from '../../core/events.js';
import { call } from '../../core/services.js';
import { seal, open } from '../../core/crypto.js';
import type { S1Module } from '../../core/module.js';
import { registerRecordRoutes } from './record.js';
import { registerPipelineImport } from './import.js';

const pool = () => poolFor('pipeline', config.DATABASE_URL_PIPELINE);
const Uuid = z.string().uuid();

export const pipelineModule: S1Module = {
  name: 'pipeline',
  schema: 'pipeline',
  dbUrl: config.DATABASE_URL_PIPELINE,
  sensitive: ['call_notes'],
  async register(app: FastifyInstance) {
    await registerRecordRoutes(app);
    await registerPipelineImport(app);

    // Groups and statuses (with counts) for the left-hand list.
    app.get('/api/pipeline/groups', { preHandler: requireUser }, async (req) =>
      asUser(pool(), req.user!.id, async (tx) => {
        const g = await tx.execute(sql`select key, label from pipeline.grp order by sort`);
        const s = await tx.execute(sql`
          select s.grp, s.name, s.colour, count(r.id)::int as n
          from pipeline.status s left join pipeline.record r on r.grp = s.grp and r.status = s.name
          group by s.grp, s.name, s.colour, s.sort order by s.grp, s.sort`);
        return (g.rows as any[]).map((x) => ({ ...x, statuses: (s.rows as any[]).filter((y) => y.grp === x.key) }));
      }));

    // Records, optionally filtered by group and status. Names come from Contacts by lookup.
    app.get('/api/pipeline', { preHandler: requireUser }, async (req) => {
      const q = z.object({ grp: z.string().max(40).optional(), status: z.string().max(60).optional() }).parse(req.query);
      const uid = req.user!.id;
      const rows = await asUser(pool(), uid, async (tx) => {
        const r = await tx.execute(sql`
          select r.id, r.contact_id, r.grp, r.status, r.bucket, r.value, r.purpose, r.source, r.referrer_contact_id,
                 r.credit_analyst, r.loan_processor, r.received_on, r.call_attempts, r.next_step
          from pipeline.record r join pipeline.grp g on g.key = r.grp
          where (${q.grp ?? null}::text is null or r.grp = ${q.grp ?? null})
            and (${q.status ?? null}::text is null or r.status = ${q.status ?? null})
          order by g.sort, r.received_on desc limit 500`);
        return r.rows as any[];
      });
      const ids = [...new Set(rows.flatMap((r) => [r.contact_id, r.referrer_contact_id]).filter(Boolean))];
      const names = await call<Record<string, string>>('contacts.names', uid, ids, {});
      return rows.map((r) => ({ ...r, name: names[r.contact_id] ?? '—', referrer: r.referrer_contact_id ? names[r.referrer_contact_id] ?? '—' : null }));
    });

    // Change status (and group). Dated in status_change for Reports, audited, announced.
    app.patch('/api/pipeline/:id/status', { preHandler: requireUser }, async (req, reply) => {
      const id = Uuid.parse((req.params as any).id);
      const b = z.object({ grp: z.string().max(40), status: z.string().max(60) }).parse(req.body);
      const uid = req.user!.id;
      const out = await asUser(pool(), uid, async (tx) => {
        const cur = (await tx.execute(sql`select grp, status, contact_id from pipeline.record where id = ${id} for update`)).rows[0] as any;
        if (!cur) return null;
        const ok = (await tx.execute(sql`select 1 from pipeline.status where grp = ${b.grp} and name = ${b.status}`)).rows.length;
        if (!ok) throw Object.assign(new Error('unknown status'), { statusCode: 400 });
        if (cur.grp === b.grp && cur.status === b.status) return { ...cur, same: true }; // nothing changed: no log entry
        // Moving into Attempting counts as at least one try; "Log call attempt" adds the rest.
        const attempts = b.status === 'Attempting' ? sql`greatest(call_attempts, 1)` : sql`call_attempts`;
        // Reaching Lodgements or Settled dates the record, once: Reports count by these dates.
        const lodged = b.grp === 'Lodged' ? sql`coalesce(lodged_on, current_date)` : sql`lodged_on`;
        const settled = b.grp === 'Settled' && b.status === 'Settled' ? sql`coalesce(settled_on, current_date)` : sql`settled_on`;
        await tx.execute(sql`update pipeline.record set grp = ${b.grp}, status = ${b.status}, call_attempts = ${attempts},
          lodged_on = ${lodged}, settled_on = ${settled}, updated_at = now() where id = ${id}`);
        await tx.execute(sql`insert into pipeline.status_change (record_id, from_grp, from_status, to_grp, to_status, by_user)
                             values (${id}, ${cur.grp}, ${cur.status}, ${b.grp}, ${b.status}, ${uid})`);
        await audit(tx, { userId: uid, module: 'pipeline', action: 'status_change', entity: 'record', entityId: id, detail: { from: `${cur.grp}/${cur.status}`, to: `${b.grp}/${b.status}` }, ip: req.ip });
        return cur;
      });
      if (!out) return reply.code(404).send({ error: 'not_found' });
      if (out.same) return { ok: true, changed: false };
      await emit({ type: 'pipeline.status_changed', userId: uid, recordId: id, contactId: out.contact_id, from: { grp: out.grp, status: out.status }, to: b }, req.log);
      return { ok: true };
    });

    // Initial Call notes: stored encrypted; every read is written to the audit log.
    app.get('/api/pipeline/:id/notes', { preHandler: requireUser }, async (req, reply) => {
      const id = Uuid.parse((req.params as any).id);
      const uid = req.user!.id;
      const res = await asUser(pool(), uid, async (tx) => {
        const n = (await tx.execute(sql`select ciphertext, iv, tag, wrapped_key as "wrappedKey" from pipeline.call_notes where record_id = ${id}`)).rows[0] as any;
        const exists = n || (await tx.execute(sql`select 1 from pipeline.record where id = ${id}`)).rows.length;
        if (!exists) return null;
        await audit(tx, { userId: uid, module: 'pipeline', action: 'read_notes', entity: 'record', entityId: id, ip: req.ip });
        return { html: n ? await open(n, id) : '' };
      });
      return res ?? reply.code(404).send({ error: 'not_found' });
    });

    app.put('/api/pipeline/:id/notes', { preHandler: requireUser, bodyLimit: 512 * 1024 }, async (req, reply) => {
      const id = Uuid.parse((req.params as any).id);
      const { html } = z.object({ html: z.string().max(400_000) }).parse(req.body);
      const uid = req.user!.id;
      const ok = await asUser(pool(), uid, async (tx) => {
        if (!(await tx.execute(sql`select 1 from pipeline.record where id = ${id}`)).rows.length) return false;
        const s = await seal(html, id);
        await tx.execute(sql`
          insert into pipeline.call_notes (record_id, ciphertext, iv, tag, key_id, wrapped_key) values (${id}, ${s.ciphertext}, ${s.iv}, ${s.tag}, ${s.keyId}, ${s.wrappedKey})
          on conflict (record_id) do update set ciphertext = excluded.ciphertext, iv = excluded.iv, tag = excluded.tag, key_id = excluded.key_id, wrapped_key = excluded.wrapped_key, updated_at = now()`);
        await audit(tx, { userId: uid, module: 'pipeline', action: 'save_notes', entity: 'record', entityId: id, ip: req.ip });
        return true;
      });
      return ok ? { ok: true, savedAt: new Date().toISOString() } : reply.code(404).send({ error: 'not_found' });
    });
  },
};
