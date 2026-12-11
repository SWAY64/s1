import type { FastifyInstance } from 'fastify';
import { cardToLodgements } from './follow.js';
import { z } from 'zod';
import { config } from '../../config.js';
import { asUser, poolFor, showBin, sql } from '../../core/db.js';
import { audit } from '../../core/audit.js';
import { requireUser } from '../../core/auth.js';
import { DraftBody, NewNoteBody, NoteBody, NoteType, imageIds } from '../../core/sanitize.js';
import { call } from '../../core/services.js';
import { dropRoleTag } from '../../core/importing.js';
import { score } from './score.js';
import { linkReferrerCompany } from './sourceLink.js';

// The client record: one opportunity's details, edits, activity and call attempts.
const pool = () => poolFor('pipeline', config.DATABASE_URL_PIPELINE);
// Pictures in opportunity notes are stored (encrypted) with a person in Contacts; notes gone for good take theirs with them.
export const dropNotePictures = (userId: string, bodies: string[]) => {
  const ids = bodies.flatMap((b) => imageIds(b ?? ''));
  return ids.length ? call('contacts.dropImages', userId, ids, false) : Promise.resolve(false);
};
const Uuid = z.string().uuid();
const text = (max: number) => z.string().trim().max(max).transform((v) => v || null).nullable();
const staff = (max: number) => z.string().trim().max(max).transform((v) => dropRoleTag(v) || null).nullable();

// Fields the record page may edit. Anything not listed here is refused.
const Patch = z.object({
  bucket: z.enum(['Fast-Track', 'Pre-Approval', 'Early Stages']).nullable(),
  value: z.number().min(0).max(1e10).nullable(),
  purpose: text(80),
  source: text(80),
  creditAnalyst: staff(80),
  loanProcessor: staff(80),
  lender: text(80),
  nextStep: text(200),
  inEffi: z.boolean(),
  referralFee: z.number().min(0).max(1e8).nullable(),
  referralFeePaidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  docsReturnedDays: z.number().int().min(0).max(3650).nullable(),
  referralFeePayable: z.boolean(),
  referrerId: Uuid.nullable(),
  referrerText: text(120),            // who referred them, typed in (not linked to a contact)
  sourceCompanyId: Uuid.nullable(),   // the company record the Source links to
  lodgedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  settledOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  loanId: text(60),
  broker: text(80),
}).partial().strict().refine((o) => Object.keys(o).length > 0, 'nothing to change');

const COLUMN: Record<string, string> = {
  bucket: 'bucket', value: 'value', purpose: 'purpose', source: 'source', creditAnalyst: 'credit_analyst',
  loanProcessor: 'loan_processor', lender: 'lender', nextStep: 'next_step', inEffi: 'in_effi',
  referralFee: 'referral_fee', referralFeePaidOn: 'referral_fee_paid_on', docsReturnedDays: 'docs_returned_days',
  lodgedOn: 'lodged_on', settledOn: 'settled_on', loanId: 'loan_id', broker: 'broker', referralFeePayable: 'referral_fee_payable',
  referrerId: 'referrer_contact_id', referrerText: 'referrer_text', sourceCompanyId: 'source_company_id',
};

// Quickli links: https only, and only to Quickli itself, so a pasted link can't send anyone somewhere else.
const QUICKLI_HOST = /(^|\.)quickli\.(com\.au|com)$/i;
const QuickliLink = z.object({
  name: z.string().trim().min(1).max(40),
  url: z.string().trim().max(500).refine((v) => {
    try { const u = new URL(v); return u.protocol === 'https:' && QUICKLI_HOST.test(u.hostname) && !u.username && !u.password; } catch { return false; }
  }, 'not_quickli'),
}).strict();
const QuickliBody = z.object({ links: z.array(QuickliLink).max(20) }).strict();

export async function registerRecordRoutes(app: FastifyInstance) {
  app.get('/api/pipeline/:id', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const uid = req.user!.id;
    const r = await asUser(pool(), uid, async (tx) =>
      (await tx.execute(sql`
        select r.id, r.contact_id, r.grp, r.status, r.bucket, r.value, r.purpose, r.source, r.referrer_contact_id, r.referrer_text, r.source_company_id,
               r.referral_fee, r.referral_fee_payable, r.referral_fee_paid_on::text as referral_fee_paid_on, r.lodged_on::text as lodged_on, r.settled_on::text as settled_on, r.loan_id, r.broker, r.credit_analyst, r.loan_processor, r.lender, r.in_effi,
               r.received_on, r.call_attempts, r.docs_returned_days, r.next_step, r.updated_at,
               (current_date - r.received_on)::int as days,
               exists (select 1 from pipeline.call_notes n where n.record_id = r.id) as has_call_notes,
               coalesce((select array_agg(a.contact_id order by a.added_at) from pipeline.co_applicant a where a.record_id = r.id), '{}') as co_ids,
               coalesce((select array_agg(x.contact_id order by x.added_at) from pipeline.guarantor x where x.record_id = r.id), '{}') as guar_ids
        from pipeline.record r where r.id = ${id}`)).rows[0] as any);
    if (!r) return reply.code(404).send({ error: 'not_found' });
    const names = await call<Record<string, string>>('contacts.names', uid, [r.contact_id, r.referrer_contact_id, r.source_company_id, ...r.co_ids, ...r.guar_ids].filter(Boolean), {});
    return {
      ...r,
      name: names[r.contact_id] ?? '—',
      co: (r.co_ids as string[]).map((c) => ({ id: c, name: names[c] ?? '—' })), co_ids: undefined,
      guar: (r.guar_ids as string[]).map((c) => ({ id: c, name: names[c] ?? '—' })), guar_ids: undefined,
      referrer: r.referrer_contact_id ? names[r.referrer_contact_id] ?? '—' : null,
      // A linked Source shows the company's name as it is now (the saved text if that company has gone).
      source: r.source_company_id ? names[r.source_company_id] ?? r.source : r.source,
      score: score({ days: r.days, value: r.value == null ? null : Number(r.value), bucket: r.bucket, docsReturnedDays: r.docs_returned_days, callAttempts: r.call_attempts }),
    };
  });

  // Auto-save: the page sends only the field that changed.
  app.patch('/api/pipeline/:id', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const b = Patch.parse(req.body);
    const uid = req.user!.id;
    // A referrer (or a Source's company) must be one of the user's own contacts.
    for (const [k, err] of [['referrerId', 'unknown_referrer'], ['sourceCompanyId', 'unknown_company']] as const) {
      const v = b[k];
      if (!v) continue;
      const known = await call<Record<string, string>>('contacts.names', uid, [v], {});
      if (!known[v]) return reply.code(400).send({ error: err });
    }
    const fields = Object.keys(b);
    const sets = fields.map((k) => sql`${sql.identifier(COLUMN[k])} = ${(b as Record<string, unknown>)[k]}`);
    // Source typed over (New Lead form) without a company: it's text now, so any company link it had goes.
    if (b.source !== undefined && b.sourceCompanyId === undefined) sets.push(sql`source_company_id = null`);
    const ok = await asUser(pool(), uid, async (tx) => {
      const r = await tx.execute(sql`update pipeline.record set ${sql.join(sets, sql`, `)}, updated_at = now() where id = ${id} returning contact_id`);
      if (!r.rows.length) return false;
      // The audit log records which fields changed, never the values.
      await audit(tx, { userId: uid, module: 'pipeline', action: 'update', entity: 'record', entityId: id, detail: { fields }, ip: req.ip });
      // Lender, Lodged and Settled are the lodgements' too (Loan Book step 3): the same edit goes there.
      if (b.lender !== undefined || b.lodgedOn !== undefined || b.settledOn !== undefined) await cardToLodgements(tx, id, { lender: b.lender, lodgedOn: b.lodgedOn, settledOn: b.settledOn });
      return (r.rows[0] as { contact_id: string }).contact_id;
    });
    if (ok && b.referrerId) await call('contacts.link', uid, [{ from: ok, to: b.referrerId, label: 'Referred by' }], false);
    // A referrer picked later (New Lead form after it saved, or the opportunity card): Source follows, unless set in this same save.
    if (ok && b.referrerId && b.sourceCompanyId === undefined) await linkReferrerCompany(uid, id);
    return ok ? { ok: true, savedAt: new Date().toISOString() } : reply.code(404).send({ error: 'not_found' });
  });

  // Quickli links: the page sends the whole list (add, rename, remove and reorder are all one save).
  app.put('/api/pipeline/:id/quickli', { preHandler: requireUser, bodyLimit: 16 * 1024 }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const parsed = QuickliBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'not_quickli' });
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      const r = await tx.execute(sql`update pipeline.record set quickli = ${JSON.stringify(parsed.data.links)}::jsonb, updated_at = now() where id = ${id} returning id`);
      if (!r.rows.length) return false;
      await audit(tx, { userId: uid, module: 'pipeline', action: 'update', entity: 'record', entityId: id, detail: { fields: ['quickli'], count: parsed.data.links.length }, ip: req.ip });
      return true;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  // Log a call attempt: adds one to the count; a Lead moves to Attempting.
  app.post('/api/pipeline/:id/call-attempt', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const uid = req.user!.id;
    const out = await asUser(pool(), uid, async (tx) => {
      const cur = (await tx.execute(sql`select grp, status, call_attempts from pipeline.record where id = ${id} for update`)).rows[0] as any;
      if (!cur) return null;
      const move = cur.grp === 'Lead' && cur.status !== 'Attempting';
      await tx.execute(sql`update pipeline.record set call_attempts = call_attempts + 1,
        status = ${move ? 'Attempting' : cur.status}, updated_at = now() where id = ${id}`);
      if (move) await tx.execute(sql`insert into pipeline.status_change (record_id, from_grp, from_status, to_grp, to_status, by_user)
        values (${id}, ${cur.grp}, ${cur.status}, 'Lead', 'Attempting', ${uid})`);
      await tx.execute(sql`insert into pipeline.call_log (record_id, by_user) values (${id}, ${uid})`);
      await audit(tx, { userId: uid, module: 'pipeline', action: 'call_attempt', entity: 'record', entityId: id, ip: req.ip });
      return { attempts: cur.call_attempts + 1, status: move ? 'Attempting' : cur.status };
    });
    return out ?? reply.code(404).send({ error: 'not_found' });
  });

  // Activity timeline: notes, dated status changes and call attempts, newest first.
  app.get('/api/pipeline/:id/activity', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const rows = await asUser(pool(), req.user!.id, async (tx) => {
      if (!(await tx.execute(sql`select 1 from pipeline.record where id = ${id}`)).rows.length) return null;
      return (await tx.execute(sql`
        select 'note' as kind, n.id::text as id, coalesce(n.edited_at, n.created_at) as at, n.body, n.type, null::text as from_grp, null::text as from_status, null::text as to_grp, null::text as to_status, n.draft, n.pinned_at, n.created_at as written
          from pipeline.note n where n.record_id = ${id}
        union all
        select 'status', s.id::text, s.at, null, null, s.from_grp, s.from_status, s.to_grp, s.to_status, null, null, null
          from pipeline.status_change s where s.record_id = ${id}
        union all
        select 'call', c.id::text, c.at, null, null, null, null, null, null, null, null, null
          from pipeline.call_log c where c.record_id = ${id}
        order by at desc limit 200`)).rows;
    });
    return rows ?? reply.code(404).send({ error: 'not_found' });
  });

  app.post('/api/pipeline/:id/activity', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const { body, type, at } = NewNoteBody.parse(req.body);
    const uid = req.user!.id;
    const note = await asUser(pool(), uid, async (tx) => {
      if (!(await tx.execute(sql`select 1 from pipeline.record where id = ${id}`)).rows.length) return null;
      const r = await tx.execute(sql`insert into pipeline.note (record_id, body, type, by_user, created_at) values (${id}, ${body}, ${type ?? 'note'}, ${uid}, least(coalesce(${at ?? null}::timestamptz, now()), now())) returning id, created_at as at`);
      await audit(tx, { userId: uid, module: 'pipeline', action: 'add_note', entity: 'record', entityId: id, ip: req.ip });
      return r.rows[0];
    });
    return note ? reply.code(201).send(note) : reply.code(404).send({ error: 'not_found' });
  });

  // Edit a note (the Call / Note panel saves as you type).
  app.patch('/api/pipeline/:id/activity/:noteId', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const noteId = Uuid.parse((req.params as any).noteId);
    const { body, type, editedAt } = NoteBody.parse(req.body);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      // Saving the note makes it final: any draft of it is done with.
      const r = await tx.execute(sql`update pipeline.note set body = ${body}, type = coalesce(${type ?? null}, type), draft = null,
        edited_at = case when ${editedAt !== undefined} then ${editedAt ?? null}::timestamptz when body is distinct from ${body} then now() else edited_at end where id = ${noteId} and record_id = ${id} returning id`);
      if (r.rows.length) await audit(tx, { userId: uid, module: 'pipeline', action: 'edit_note', entity: 'record', entityId: id, ip: req.ip });
      return r.rows.length > 0;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  // Re-categorise (Note, Call, SMS, Email) from the note's label: only the type changes, any draft stays.
  app.put('/api/pipeline/:id/activity/:noteId/type', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id), noteId = Uuid.parse((req.params as any).noteId);
    const { type } = NoteType.parse(req.body);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      const r = await tx.execute(sql`update pipeline.note set type = ${type} where id = ${noteId} and record_id = ${id} returning id`);
      if (r.rows.length) await audit(tx, { userId: uid, module: 'pipeline', action: 'note_type', entity: 'record', entityId: id, ip: req.ip });
      return r.rows.length > 0;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  // Pin a note to the top of the activity, or unpin it.
  app.put('/api/pipeline/:id/activity/:noteId/pin', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id), noteId = Uuid.parse((req.params as any).noteId);
    const { pinned } = z.object({ pinned: z.boolean() }).strict().parse(req.body);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      const r = await tx.execute(sql`update pipeline.note set pinned_at = case when ${pinned}::boolean then coalesce(pinned_at, now()) end where id = ${noteId} and record_id = ${id} returning id`);
      if (r.rows.length) await audit(tx, { userId: uid, module: 'pipeline', action: pinned ? 'pin_note' : 'unpin_note', entity: 'record', entityId: id, ip: req.ip });
      return r.rows.length > 0;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  // A draft edit (clicking away mid-edit): kept beside the note, which stays as it was until Save. null drops it.
  app.put('/api/pipeline/:id/activity/:noteId/draft', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id), noteId = Uuid.parse((req.params as any).noteId);
    const { draft } = DraftBody.parse(req.body);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      const r = await tx.execute(sql`update pipeline.note set draft = ${draft} where id = ${noteId} and record_id = ${id} returning id`);
      if (r.rows.length) await audit(tx, { userId: uid, module: 'pipeline', action: draft === null ? 'drop_note_draft' : 'save_note_draft', entity: 'record', entityId: id, ip: req.ip });
      return r.rows.length > 0;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  // Undo for a note just added.
  app.delete('/api/pipeline/:id/activity/:noteId', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const noteId = Uuid.parse((req.params as any).noteId);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      const r = await tx.execute(sql`delete from pipeline.note where id = ${noteId} and record_id = ${id} returning id`);
      if (r.rows.length) await audit(tx, { userId: uid, module: 'pipeline', action: 'delete_note', entity: 'record', entityId: id, ip: req.ip });
      return r.rows.length > 0;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  // Delete (from the activity): to Recently deleted for 30 days, not gone yet.
  app.post('/api/pipeline/:id/activity/:noteId/trash', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const noteId = Uuid.parse((req.params as any).noteId);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      await showBin(tx);   // the row must stay visible to this step once marked deleted
      const r = await tx.execute(sql`update pipeline.note set deleted_at = now() where id = ${noteId} and record_id = ${id} and deleted_at is null returning id`);
      if (r.rows.length) await audit(tx, { userId: uid, module: 'pipeline', action: 'trash_note', entity: 'record', entityId: id, ip: req.ip });
      return r.rows.length > 0;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  // Opportunity notes that @ tag a person, or @ tag another opportunity they're on, for that person's activity.
  app.get('/api/pipeline/mentions', { preHandler: requireUser }, async (req) => {
    const contact = Uuid.parse((req.query as any).contact);
    return asUser(pool(), req.user!.id, async (tx) => {
      const mine = ((await tx.execute(sql`select id from pipeline.record where contact_id = ${contact} union select record_id from pipeline.co_applicant where contact_id = ${contact}`)).rows as { id: string }[]).map((r) => r.id);
      const tags = [`<span data-s1-at="c:${contact}">`, ...mine.map((r) => `<span data-s1-at="o:${r}">`)];
      return (await tx.execute(sql`
        select 'note' as kind, n.id::text as id, coalesce(n.edited_at, n.created_at) as at, n.created_at as written, n.body, n.type, n.draft, n.pinned_at, n.record_id::text as record_id
          from pipeline.note n
          where (${sql.join(tags.map((t) => sql`position(${t} in n.body) > 0`), sql` or `)})
          order by coalesce(n.edited_at, n.created_at) desc limit 200`)).rows;
    });
  });

  // Recently deleted: notes on opportunities (whose opportunity isn't deleted itself).
  app.get('/api/pipeline/note-bin', { preHandler: requireUser }, async (req) => {
    const uid = req.user!.id;
    let gone: string[] = [];
    const rows = await asUser(pool(), uid, async (tx) => {
      await showBin(tx);
      gone = ((await tx.execute(sql`delete from pipeline.note where deleted_at < now() - interval '30 days' returning body`)).rows as { body: string }[]).map((n) => n.body);
      return (await tx.execute(sql`
        select n.id, n.record_id, r.contact_id, n.body, n.type, n.created_at as at, n.deleted_at, r.grp, g.label as grp_label, r.status
        from pipeline.note n join pipeline.record r on r.id = n.record_id left join pipeline.grp g on g.key = r.grp
        where n.deleted_at is not null and r.deleted_at is null order by n.deleted_at desc`)).rows as any[];
    });
    await dropNotePictures(uid, gone);
    const names = await call<Record<string, string>>('contacts.binNames', uid, [...new Set(rows.map((r) => r.contact_id))], {});
    return rows.map((r) => ({ ...r, name: names[r.contact_id] ?? '—' }));
  });

  app.post('/api/pipeline/note-bin/:noteId/restore', { preHandler: requireUser }, async (req, reply) => {
    const noteId = Uuid.parse((req.params as any).noteId);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      await showBin(tx);
      const r = await tx.execute(sql`update pipeline.note set deleted_at = null where id = ${noteId} and deleted_at is not null returning record_id`);
      if (r.rows.length) await audit(tx, { userId: uid, module: 'pipeline', action: 'restore_note', entity: 'record', entityId: (r.rows[0] as any).record_id, ip: req.ip });
      return r.rows.length > 0;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  app.delete('/api/pipeline/note-bin/:noteId', { preHandler: requireUser }, async (req, reply) => {
    const noteId = Uuid.parse((req.params as any).noteId);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      await showBin(tx);
      const r = await tx.execute(sql`delete from pipeline.note where id = ${noteId} and deleted_at is not null returning record_id, body`);
      if (r.rows.length) await audit(tx, { userId: uid, module: 'pipeline', action: 'delete_note_forever', entity: 'record', entityId: (r.rows[0] as any).record_id, ip: req.ip });
      return r.rows.length ? (r.rows[0] as any).body as string : null;
    });
    if (ok !== null) await dropNotePictures(uid, [ok]);
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });
}
