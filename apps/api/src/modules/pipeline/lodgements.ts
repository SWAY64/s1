import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.js';
import { asUser, poolFor, showBin, sql, type Tx } from '../../core/db.js';
import { audit } from '../../core/audit.js';
import { requireUser } from '../../core/auth.js';
import { emit } from '../../core/events.js';
import { syncStages, peopleOn } from './stage.js';
import { followLodgements, type Moved } from './follow.js';
import type { FastifyBaseLogger } from 'fastify';

// Lodgements and loan splits under an opportunity (Loan Book, CRM/LOAN-BOOK-PLAN.md).
//  - A lodgement is one submission to one lender; an opportunity can have several.
//  - Its splits are the loan parts, each with the applicants who borrow on it.
//  - Dates: a date set on the lodgement is written to every split too (Sam: an edit on the lodgement line changes
//    them all); a date changed on one split changes only that split. So a split "has its own date" when it differs.
const pool = () => poolFor('pipeline', config.DATABASE_URL_PIPELINE);
const Uuid = z.string().uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();
const money = z.number().min(0).max(1e10).nullable();
const text = (max: number) => z.string().trim().max(max).transform((v) => v || null).nullable();
export const LODGEMENT_STATUS = ['Lodged', 'MIR', 'Pre-Approved', 'Formal Approval', 'Settlement Booked', 'Settled', 'Declined', 'Withdrawn'] as const;

const LodgementPatch = z.object({
  lender: text(80), status: z.enum(LODGEMENT_STATUS), lodgedFor: money, preApprovedAmount: money,
  lodgedOn: day, mirOn: day, mirClearedOn: day, preApprovedOn: day, formalOn: day, bookedOn: day, settledOn: day, declinedOn: day, withdrawnOn: day,
}).partial().strict();
const L_COL: Record<string, string> = {
  lender: 'lender', status: 'status', lodgedFor: 'lodged_for', preApprovedAmount: 'pre_approved_amount',
  lodgedOn: 'lodged_on', mirOn: 'mir_on', mirClearedOn: 'mir_cleared_on', preApprovedOn: 'pre_approved_on', formalOn: 'formal_on',
  bookedOn: 'booked_on', settledOn: 'settled_on', declinedOn: 'declined_on', withdrawnOn: 'withdrawn_on',
};
// The dates a split carries too (the rest belong to the application as a whole).
const SPLIT_DATES = ['preApprovedOn', 'formalOn', 'bookedOn', 'settledOn'] as const;

const SplitFields = z.object({
  name: text(60), purpose: text(60), loanId: text(60), borrowers: z.array(Uuid).min(1).max(12),
  approvedAmount: money, settledAmount: money, preApprovedOn: day, formalOn: day, bookedOn: day, settledOn: day, sort: z.number().int().min(0).max(999),
}).partial().strict();
const S_COL: Record<string, string> = {
  name: 'name', purpose: 'purpose', loanId: 'loan_id', borrowers: 'borrowers', approvedAmount: 'approved_amount', settledAmount: 'settled_amount',
  preApprovedOn: 'pre_approved_on', formalOn: 'formal_on', bookedOn: 'booked_on', settledOn: 'settled_on', sort: 'sort',
};

type Applicants = { owner: string; ids: string[] };
// Everyone on the opportunity: the primary first, then co-applicants in the order added. Null when it isn't theirs.
async function applicants(tx: Tx, recordId: string): Promise<Applicants | null> {
  const r = (await tx.execute(sql`select r.owner_id, array[r.contact_id] || coalesce((select array_agg(a.contact_id order by a.added_at)
    from pipeline.co_applicant a where a.record_id = r.id and a.contact_id <> r.contact_id), '{}') as ids from pipeline.record r where r.id = ${recordId}`)).rows[0] as { owner_id: string; ids: string[] } | undefined;
  return r ? { owner: r.owner_id, ids: r.ids } : null;
}
const bad = (who: string[] | undefined, apps: Applicants) => !!who && who.some((c) => !apps.ids.includes(c));
// Ids are checked uuids (zod or the database), so a Postgres array literal is safe.
const pgArr = (ids: string[]) => `{${ids.join(",")}}`;
const setList = (b: Record<string, unknown>, col: Record<string, string>) =>
  sql.join(Object.keys(b).map((k) => (k === 'borrowers' ? sql`borrowers = ${pgArr(b[k] as string[])}::uuid[]` : sql`${sql.identifier(col[k])} = ${b[k]}`)), sql`, `);

// A lodgement moved the opportunity on the board: announced like any status change, and the people's Lead / Deal /
// Client labels follow.
async function announce(uid: string, recordId: string, moved: Moved | null, log: FastifyBaseLogger) {
  if (!moved) return;
  await emit({ type: 'pipeline.status_changed', userId: uid, recordId, contactId: moved.contactId, from: moved.from, to: moved.to }, log);
  await syncStages(uid, await asUser(pool(), uid, (tx) => peopleOn(tx, recordId)));
}

export async function registerLodgements(app: FastifyInstance) {
  // An opportunity's lodgements, oldest first, each with its splits. Borrowers show only people still on the
  // opportunity (taking someone off it doesn't rewrite the split, so putting them back restores it).
  app.get('/api/pipeline/:id/lodgements', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const out = await asUser(pool(), req.user!.id, async (tx) => {
      const apps = await applicants(tx, id);
      if (!apps) return null;
      const ls = (await tx.execute(sql`
        select id, seq, lender, status, lodged_for, pre_approved_amount, lodged_on::text, mir_on::text, mir_cleared_on::text, pre_approved_on::text,
               formal_on::text, booked_on::text, settled_on::text, declined_on::text, withdrawn_on::text, updated_at
        from pipeline.lodgement where record_id = ${id} order by seq`)).rows as any[];
      const ss = ls.length ? (await tx.execute(sql`
        select id, lodgement_id, sort, name, purpose, loan_id, borrowers, approved_amount, settled_amount,
               pre_approved_on::text, formal_on::text, booked_on::text, settled_on::text
        from pipeline.loan_split where lodgement_id in ${ls.map((l) => l.id)} order by sort, created_at`)).rows as any[] : [];
      return ls.map((l) => ({ ...l, splits: ss.filter((s) => s.lodgement_id === l.id).map(({ lodgement_id, ...s }) => ({ ...s, borrowers: (s.borrowers as string[]).filter((c) => apps.ids.includes(c)) })) }));
    });
    return out ?? reply.code(404).send({ error: 'not_found' });
  });

  // A new lodgement (the next number), starting with one split that everyone on the opportunity borrows on.
  app.post('/api/pipeline/:id/lodgements', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const b = LodgementPatch.parse(req.body ?? {});
    const uid = req.user!.id;
    const out = await asUser(pool(), uid, async (tx) => {
      const apps = await applicants(tx, id);
      if (!apps) return null;
      await showBin(tx);   // numbering counts removed ones too, so Undo can bring one back with its own number
      const seq = Number(((await tx.execute(sql`select coalesce(max(seq), 0) + 1 as n from pipeline.lodgement where record_id = ${id}`)).rows[0] as { n: number }).n);
      const cols = Object.keys(b).map((k) => sql.identifier(L_COL[k]));
      const vals = Object.keys(b).map((k) => sql`${(b as Record<string, unknown>)[k]}`);
      const l = (await tx.execute(sql`insert into pipeline.lodgement (owner_id, record_id, seq${cols.length ? sql`, ${sql.join(cols, sql`, `)}` : sql``})
        values (${uid}, ${id}, ${seq}${vals.length ? sql`, ${sql.join(vals, sql`, `)}` : sql``}) returning id`)).rows[0] as { id: string };
      await tx.execute(sql`insert into pipeline.loan_split (owner_id, lodgement_id, name, purpose, borrowers, pre_approved_on, formal_on, booked_on, settled_on)
        select ${uid}, l.id, 'Loan 1', r.purpose, ${pgArr(apps.ids)}::uuid[], l.pre_approved_on, l.formal_on, l.booked_on, l.settled_on
        from pipeline.lodgement l join pipeline.record r on r.id = l.record_id where l.id = ${l.id}`);
      await audit(tx, { userId: uid, module: 'pipeline', action: 'create', entity: 'lodgement', entityId: l.id, detail: { record: id }, ip: req.ip });
      return { id: l.id, seq, moved: await followLodgements(tx, uid, id, true, req.ip) };
    });
    if (!out) return reply.code(404).send({ error: 'not_found' });
    await announce(uid, id, out.moved, req.log);
    return reply.code(201).send({ id: out.id, seq: out.seq });
  });

  // Edit the lodgement line. A split date set here goes to every split (their own dates included).
  app.patch('/api/pipeline/lodgements/:lid', { preHandler: requireUser }, async (req, reply) => {
    const lid = Uuid.parse((req.params as any).lid);
    const b = LodgementPatch.refine((o) => Object.keys(o).length > 0, 'nothing to change').parse(req.body);
    const uid = req.user!.id;
    const out = await asUser(pool(), uid, async (tx) => {
      const r = (await tx.execute(sql`update pipeline.lodgement set ${setList(b, L_COL)}, updated_at = now() where id = ${lid} returning record_id`)).rows[0] as { record_id: string } | undefined;
      if (!r) return null;
      const down = SPLIT_DATES.filter((k) => k in b);
      if (down.length) {
        await tx.execute(sql`update pipeline.loan_split set ${sql.join(down.map((k) => sql`${sql.identifier(S_COL[k])} = ${b[k] ?? null}`), sql`, `)}, updated_at = now() where lodgement_id = ${lid}`);
      }
      await audit(tx, { userId: uid, module: 'pipeline', action: 'update', entity: 'lodgement', entityId: lid, detail: { fields: Object.keys(b) }, ip: req.ip });
      return { record: r.record_id, moved: await followLodgements(tx, uid, r.record_id, 'status' in b, req.ip) };
    });
    if (!out) return reply.code(404).send({ error: 'not_found' });
    await announce(uid, out.record, out.moved, req.log);
    return { ok: true };
  });

  // Remove a lodgement entered by mistake (Undo brings it back with its splits). Declined ones stay: they're a status.
  app.delete('/api/pipeline/lodgements/:lid', { preHandler: requireUser }, async (req, reply) => {
    const lid = Uuid.parse((req.params as any).lid);
    const uid = req.user!.id;
    const out = await asUser(pool(), uid, async (tx) => {
      await showBin(tx);
      const r = (await tx.execute(sql`update pipeline.lodgement set deleted_at = now() where id = ${lid} and deleted_at is null returning record_id`)).rows[0] as { record_id: string } | undefined;
      if (!r) return null;
      await audit(tx, { userId: uid, module: 'pipeline', action: 'delete', entity: 'lodgement', entityId: lid, ip: req.ip });
      return { record: r.record_id, moved: await followLodgements(tx, uid, r.record_id, true, req.ip) };
    });
    if (!out) return reply.code(404).send({ error: 'not_found' });
    await announce(uid, out.record, out.moved, req.log);
    return { ok: true };
  });
  app.post('/api/pipeline/lodgements/:lid/restore', { preHandler: requireUser }, async (req, reply) => {
    const lid = Uuid.parse((req.params as any).lid);
    const uid = req.user!.id;
    const out = await asUser(pool(), uid, async (tx) => {
      await showBin(tx);
      const r = (await tx.execute(sql`update pipeline.lodgement set deleted_at = null where id = ${lid} and deleted_at is not null returning record_id`)).rows[0] as { record_id: string } | undefined;
      if (!r) return null;
      await audit(tx, { userId: uid, module: 'pipeline', action: 'restore', entity: 'lodgement', entityId: lid, ip: req.ip });
      return { record: r.record_id, moved: await followLodgements(tx, uid, r.record_id, true, req.ip) };
    });
    if (!out) return reply.code(404).send({ error: 'not_found' });
    await announce(uid, out.record, out.moved, req.log);
    return { ok: true };
  });

  // "+ Split": a new split (named Loan N, everyone borrowing, the lodgement's dates). Undo of a removed split sends
  // the old one's fields back through here.
  app.post('/api/pipeline/lodgements/:lid/splits', { preHandler: requireUser }, async (req, reply) => {
    const lid = Uuid.parse((req.params as any).lid);
    const b = SplitFields.parse(req.body ?? {});
    const uid = req.user!.id;
    const out = await asUser(pool(), uid, async (tx) => {
      const l = (await tx.execute(sql`select record_id, pre_approved_on, formal_on, booked_on, settled_on,
        (select count(*) from pipeline.loan_split s where s.lodgement_id = l.id)::int as n, (select coalesce(max(sort), -1) + 1 from pipeline.loan_split s where s.lodgement_id = l.id)::int as next
        from pipeline.lodgement l where l.id = ${lid}`)).rows[0] as any;
      if (!l) return 'missing';
      const apps = (await applicants(tx, l.record_id))!;
      if (bad(b.borrowers, apps)) return 'bad';
      const v = {
        name: b.name ?? `Loan ${l.n + 1}`, purpose: b.purpose ?? null, loan_id: b.loanId ?? null, borrowers: b.borrowers ?? apps.ids,
        approved_amount: b.approvedAmount ?? null, settled_amount: b.settledAmount ?? null, sort: b.sort ?? l.next,
        pre_approved_on: 'preApprovedOn' in b ? b.preApprovedOn : l.pre_approved_on, formal_on: 'formalOn' in b ? b.formalOn : l.formal_on,
        booked_on: 'bookedOn' in b ? b.bookedOn : l.booked_on, settled_on: 'settledOn' in b ? b.settledOn : l.settled_on,
      };
      const s = (await tx.execute(sql`insert into pipeline.loan_split (owner_id, lodgement_id, sort, name, purpose, loan_id, borrowers, approved_amount, settled_amount,
          pre_approved_on, formal_on, booked_on, settled_on)
        values (${uid}, ${lid}, ${v.sort}, ${v.name}, ${v.purpose}, ${v.loan_id}, ${pgArr(v.borrowers)}::uuid[], ${v.approved_amount}, ${v.settled_amount},
          ${v.pre_approved_on}, ${v.formal_on}, ${v.booked_on}, ${v.settled_on}) returning id`)).rows[0] as { id: string };
      await audit(tx, { userId: uid, module: 'pipeline', action: 'create', entity: 'loan_split', entityId: s.id, detail: { lodgement: lid }, ip: req.ip });
      return { id: s.id };
    });
    return out === 'missing' ? reply.code(404).send({ error: 'not_found' }) : out === 'bad' ? reply.code(400).send({ error: 'not_an_applicant' }) : reply.code(201).send(out);
  });

  // Edit one split: only that split changes (this is how a split gets its own date).
  app.patch('/api/pipeline/splits/:sid', { preHandler: requireUser }, async (req, reply) => {
    const sid = Uuid.parse((req.params as any).sid);
    const b = SplitFields.refine((o) => Object.keys(o).length > 0, 'nothing to change').parse(req.body);
    const uid = req.user!.id;
    const out = await asUser(pool(), uid, async (tx) => {
      const s = (await tx.execute(sql`select l.record_id from pipeline.loan_split s join pipeline.lodgement l on l.id = s.lodgement_id where s.id = ${sid}`)).rows[0] as { record_id: string } | undefined;
      if (!s) return 'missing';
      if (b.borrowers && bad(b.borrowers, (await applicants(tx, s.record_id))!)) return 'bad';
      await tx.execute(sql`update pipeline.loan_split set ${setList(b, S_COL)}, updated_at = now() where id = ${sid}`);
      await audit(tx, { userId: uid, module: 'pipeline', action: 'update', entity: 'loan_split', entityId: sid, detail: { fields: Object.keys(b) }, ip: req.ip });
      return 'ok';
    });
    return out === 'ok' ? { ok: true } : out === 'bad' ? reply.code(400).send({ error: 'not_an_applicant' }) : reply.code(404).send({ error: 'not_found' });
  });

  app.delete('/api/pipeline/splits/:sid', { preHandler: requireUser }, async (req, reply) => {
    const sid = Uuid.parse((req.params as any).sid);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      const r = await tx.execute(sql`delete from pipeline.loan_split where id = ${sid} returning id`);
      if (r.rows.length) await audit(tx, { userId: uid, module: 'pipeline', action: 'delete', entity: 'loan_split', entityId: sid, ip: req.ip });
      return r.rows.length > 0;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });
}

// Lodgement 1 (with one split) for an opportunity that arrives already past Deals (an import), built from what the
// record and its status log say, as migration 029 did for everything already in S1. Does nothing if it has one.
export async function firstLodgementFromRecord(tx: Tx, userId: string, recordId: string) {
  const first = (status: string) => sql`(select min(s.at)::date from pipeline.status_change s where s.record_id = r.id and s.to_status = ${status})`;
  const l = (await tx.execute(sql`
    insert into pipeline.lodgement (owner_id, record_id, seq, lender, status, lodged_for, lodged_on, pre_approved_on, formal_on, booked_on, settled_on)
    select ${userId}, r.id, 1, r.lender,
           case when r.grp = 'Lodged' and r.status in ('Lodged', 'MIR', 'Pre-Approved', 'Formal Approval', 'Declined') then r.status
                when r.grp = 'Lodged' then 'Lodged'
                when r.grp = 'Settled' and r.status = 'Settlement Booked' then 'Settlement Booked'
                else 'Settled' end,
           r.value,
           coalesce(r.lodged_on, (select min(s.at)::date from pipeline.status_change s where s.record_id = r.id and s.to_grp = 'Lodged')),
           ${first('Pre-Approved')}, ${first('Formal Approval')}, ${first('Settlement Booked')}, coalesce(r.settled_on, ${first('Settled')})
    from pipeline.record r
    where r.id = ${recordId} and r.grp in ('Lodged', 'Settled', 'Client', 'Discharged')
      and not exists (select 1 from pipeline.lodgement x where x.record_id = r.id)
    returning id, status, formal_on, pre_approved_on, booked_on, settled_on`)).rows[0] as any;
  if (!l) return;
  await tx.execute(sql`
    insert into pipeline.loan_split (owner_id, lodgement_id, name, purpose, loan_id, borrowers, approved_amount, settled_amount, pre_approved_on, formal_on, booked_on, settled_on)
    select ${userId}, ${l.id}, 'Loan 1', r.purpose, r.loan_id,
           array[r.contact_id] || coalesce((select array_agg(a.contact_id order by a.added_at) from pipeline.co_applicant a where a.record_id = r.id and a.contact_id <> r.contact_id), '{}'),
           case when ${l.formal_on}::date is not null or ${l.status} in ('Formal Approval', 'Settlement Booked', 'Settled') then r.value end,
           case when ${l.status} = 'Settled' then r.value end,
           ${l.pre_approved_on}::date, ${l.formal_on}::date, ${l.booked_on}::date, ${l.settled_on}::date
    from pipeline.record r where r.id = ${recordId}`);
}
