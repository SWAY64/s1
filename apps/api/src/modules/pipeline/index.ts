import { linkReferrerCompany } from './sourceLink.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config, isDev } from '../../config.js';
import { dump, load, remap, type Part } from '../../core/backup.js';
import { asUser, poolFor, sql } from '../../core/db.js';
import { audit } from '../../core/audit.js';
import { requireUser } from '../../core/auth.js';
import { emit } from '../../core/events.js';
import { call, provide } from '../../core/services.js';
import { seal, open } from '../../core/crypto.js';
import { sanitizeNotes } from '../../core/sanitize.js';
import type { S1Module } from '../../core/module.js';
import { registerRecordRoutes } from './record.js';
import { registerPipelineImport } from './import.js';
import { registerReportRoutes } from './report.js';
import { registerLoanBook } from './loanbook.js';
import { registerLayoutRoutes } from './layout.js';
import { registerPipelineBin } from './bin.js';
import { registerApplicants } from './applicants.js';
import { registerLodgements, firstLodgementFromRecord } from './lodgements.js';
import { lodgementFollowsBoard } from './follow.js';
import { syncStages, peopleOn } from './stage.js';
import { registerRecordFactFind, openRecordFactFind, bindRecordFactFind } from './factfind.js';
import { cleanStored } from '../../core/factfindDoc.js';

const pool = () => poolFor('pipeline', config.DATABASE_URL_PIPELINE);
const Uuid = z.string().uuid();

export const pipelineModule: S1Module = {
  name: 'pipeline',
  schema: 'pipeline',
  dbUrl: config.DATABASE_URL_PIPELINE,
  sensitive: ['call_notes', 'fact_find'],
  async register(app: FastifyInstance) {
    await registerRecordRoutes(app);
    await registerLayoutRoutes(app);
    await registerPipelineBin(app);
    await registerApplicants(app);
    await registerLodgements(app);
    await registerRecordFactFind(app);
    await registerPipelineImport(app);
    await registerReportRoutes(app);
    await registerLoanBook(app);

    // Published lookup: a person's records, newest first (used by search).
    provide('pipeline.recordsFor', async (userId: string, ids: string[]) => {
      if (!ids.length) return {};
      return asUser(pool(), userId, async (tx) => {
        const r = await tx.execute(sql`
          select r.id, r.contact_id, r.grp, g.label as grp_label, r.status,
                 (exists (select 1 from pipeline.call_notes n where n.record_id = r.id) or exists (select 1 from pipeline.fact_find f where f.record_id = r.id)) as has_notes
          from pipeline.record r join pipeline.grp g on g.key = r.grp
          where r.contact_id in ${ids} order by r.updated_at desc`);
        const out: Record<string, unknown[]> = {};
        for (const x of r.rows as any[]) if ((out[x.contact_id] ??= []).length < 3) out[x.contact_id].push({ id: x.id, grp: x.grp, grpLabel: x.grp_label, status: x.status, hasNotes: x.has_notes });
        return out;
      });
    });

    // A complete copy of the user's pipeline, for "Download a copy". Initial
    // Call notes are decrypted into the file: it is the user's own copy.
    provide('pipeline.export', async (userId: string, arg: { ip?: string }) =>
      asUser(pool(), userId, async (tx) => {
        const sealed = (await tx.execute(sql`select record_id, ciphertext, iv, tag, wrapped_key as "wrappedKey" from pipeline.call_notes`)).rows as any[];
        const notes = [];
        for (const n of sealed) notes.push({ record_id: n.record_id, html: await open(n, n.record_id) });
        // Fact Finds (one per opportunity), decrypted into the file the same way.
        const ffs = [];
        for (const f of (await tx.execute(sql`select record_id from pipeline.fact_find`)).rows as { record_id: string }[]) ffs.push({ record_id: f.record_id, text: (await openRecordFactFind(tx, f.record_id)) ?? '' });
        const data: Part = {
          record: await dump(tx, sql`pipeline.record`), status_change: await dump(tx, sql`pipeline.status_change`),
          note: await dump(tx, sql`pipeline.note`), call_notes: notes, co_applicant: await dump(tx, sql`pipeline.co_applicant`), guarantor: await dump(tx, sql`pipeline.guarantor`), fact_find: ffs,
          lodgement: await dump(tx, sql`pipeline.lodgement`), loan_split: await dump(tx, sql`pipeline.loan_split`),
        };
        await audit(tx, { userId, module: 'pipeline', action: 'export', detail: { records: data.record.length, notes: notes.length }, ip: arg.ip });
        return data;
      }));

    // PREVIEW ONLY: replace the user's pipeline with the one in a downloaded copy.
    if (isDev) provide('pipeline.restore', async (userId: string, arg: { data: Part; people: Record<string, string>; ip?: string }) =>
      asUser(pool(), userId, async (tx) => {
        await tx.execute(sql`delete from pipeline.record`);
        const d = arg.data;
        const person = (v: unknown) => arg.people[String(v)];
        const kept = (d.record ?? []).filter((r) => person(r.contact_id));       // a record needs its client
        const ids = remap(kept.map((r) => r.id));
        const to = (v: unknown) => ids.get(String(v));
        await load(tx, 'pipeline', 'record', kept.map((r) => ({ ...r, id: to(r.id), owner_id: userId, contact_id: person(r.contact_id), referrer_contact_id: r.referrer_contact_id ? person(r.referrer_contact_id) ?? null : null, source_company_id: r.source_company_id ? person(r.source_company_id) ?? null : null })));
        await load(tx, 'pipeline', 'status_change', (d.status_change ?? []).filter((s) => to(s.record_id)).map((s) => ({ ...s, record_id: to(s.record_id), by_user: userId })), ['id']);
        await load(tx, 'pipeline', 'note', (d.note ?? []).filter((n) => to(n.record_id)).map((n) => ({ ...n, record_id: to(n.record_id), by_user: userId })), ['id']);
        await load(tx, 'pipeline', 'co_applicant', (d.co_applicant ?? []).filter((a) => to(a.record_id) && person(a.contact_id)).map((a) => ({ ...a, record_id: to(a.record_id), contact_id: person(a.contact_id) })));
        await load(tx, 'pipeline', 'guarantor', (d.guarantor ?? []).filter((a) => to(a.record_id) && person(a.contact_id)).map((a) => ({ ...a, record_id: to(a.record_id), contact_id: person(a.contact_id) })));
        // Lodgements and their splits, onto the new records (borrowers mapped to the new contacts; unknown ones dropped).
        const lodgements = (d.lodgement ?? []).filter((l) => to(l.record_id));
        const lids = remap(lodgements.map((l) => l.id));
        await load(tx, 'pipeline', 'lodgement', lodgements.map((l) => ({ ...l, id: lids.get(String(l.id)), owner_id: userId, record_id: to(l.record_id) })));
        await load(tx, 'pipeline', 'loan_split', (d.loan_split ?? []).filter((s) => lids.get(String(s.lodgement_id))).map((s) => ({
          ...s, id: undefined, owner_id: userId, lodgement_id: lids.get(String(s.lodgement_id)),
          borrowers: (Array.isArray(s.borrowers) ? s.borrowers : []).map(person).filter(Boolean),
        })), ['id']);
        // A copy made before lodgements existed: build Lodgement 1 from each record, as the release did.
        if (!d.lodgement) for (const id of ids.values()) await firstLodgementFromRecord(tx, userId, id);
        for (const n of d.call_notes ?? []) {
          const id = to(n.record_id);
          if (!id || typeof n.html !== 'string') continue;
          const s = await seal(sanitizeNotes(n.html), id);                         // encrypted again, for its new record
          await tx.execute(sql`insert into pipeline.call_notes (record_id, ciphertext, iv, tag, key_id, wrapped_key) values (${id}, ${s.ciphertext}, ${s.iv}, ${s.tag}, ${s.keyId}, ${s.wrappedKey})`);
        }
        for (const f of d.fact_find ?? []) {
          const id = to(f.record_id);
          if (!id || typeof f.text !== 'string') continue;
          const s = await seal(cleanStored(f.text), bindRecordFactFind(id));     // cleaned and encrypted again, for its new record
          await tx.execute(sql`insert into pipeline.fact_find (record_id, ciphertext, iv, tag, key_id, wrapped_key) values (${id}, ${s.ciphertext}, ${s.iv}, ${s.tag}, ${s.keyId}, ${s.wrappedKey})`);
        }
        await audit(tx, { userId, module: 'pipeline', action: 'restore', detail: { records: ids.size }, ip: arg.ip });
        return Object.fromEntries(ids);
      }));

    // Published lookup: is this record the user's? (Used by Workshop, whose boards hang off records.)
    // Merging two contacts: their loans (and loans they referred) move to the one kept.
    provide('pipeline.reassignContact', async (userId: string, arg: { from: string; to: string }) =>
      asUser(pool(), userId, async (tx) => {
        const a = await tx.execute(sql`update pipeline.record set contact_id = ${arg.to} where contact_id = ${arg.from}`);
        await tx.execute(sql`update pipeline.record set referrer_contact_id = ${arg.to} where referrer_contact_id = ${arg.from}`);
        await tx.execute(sql`update pipeline.record set source_company_id = ${arg.to} where source_company_id = ${arg.from}`);
        await tx.execute(sql`delete from pipeline.co_applicant a where a.contact_id = ${arg.from} and (exists (select 1 from pipeline.co_applicant b where b.record_id = a.record_id and b.contact_id = ${arg.to})
                               or exists (select 1 from pipeline.record r where r.id = a.record_id and r.contact_id = ${arg.to}))`);
        await tx.execute(sql`update pipeline.co_applicant set contact_id = ${arg.to} where contact_id = ${arg.from}`);
        await tx.execute(sql`delete from pipeline.guarantor a where a.contact_id = ${arg.from} and exists (select 1 from pipeline.guarantor b where b.record_id = a.record_id and b.contact_id = ${arg.to})`);
        await tx.execute(sql`update pipeline.guarantor set contact_id = ${arg.to} where contact_id = ${arg.from}`);
        // Splits they borrow on: the kept contact takes their place (once, order kept: primary first).
        await tx.execute(sql`update pipeline.loan_split set borrowers = array(select b from unnest(array_replace(borrowers, ${arg.from}::uuid, ${arg.to}::uuid)) with ordinality t(b, i) group by b order by min(i))
                             where ${arg.from}::uuid = any(borrowers)`);
        return a.rowCount ?? 0;
      }));

    // Before a contact is deleted: how many loans are theirs, and how many they referred.
    provide('pipeline.loansFor', async (userId: string, contactId: string) =>
      asUser(pool(), userId, async (tx) => {
        const r = (await tx.execute(sql`select count(*) filter (where contact_id = ${contactId} or exists (select 1 from pipeline.co_applicant a where a.record_id = pipeline.record.id and a.contact_id = ${contactId}))::int as own, count(*) filter (where referrer_contact_id = ${contactId})::int as referred from pipeline.record`)).rows[0] as { own: number; referred: number };
        return r;
      }));

    // After two contacts are merged: the one kept takes its label from everything it's now on.
    provide('pipeline.syncStages', async (userId: string, ids: string[]) => { await syncStages(userId, ids); return true; });

    provide('pipeline.ownsRecord', async (userId: string, id: string) =>
      asUser(pool(), userId, async (tx) => (await tx.execute(sql`select 1 from pipeline.record where id = ${id}`)).rows.length > 0));

    // New lead: the person (new, or someone already in Contacts) plus a record in Leads.
    app.post('/api/pipeline/leads', { preHandler: requireUser }, async (req, reply) => {
      const short = (max: number) => z.string().trim().max(max).transform((v) => v || undefined).optional();
      const b = z.object({
        contactId: Uuid.optional(),
        firstName: short(80), lastName: short(80), mobile: short(30),
        email: z.union([z.literal('').transform(() => undefined), z.string().trim().email().max(200)]).optional(),
        source: short(80), referrerId: Uuid.optional(), note: short(4000),
        confirmNew: z.boolean().optional(),          // "yes, this is someone new" after being shown likely matches
      }).strict().refine((o) => o.contactId || o.firstName, 'a name is needed').parse(req.body);
      const uid = req.user!.id;
      if (b.referrerId) {
        const known = await call<Record<string, string>>('contacts.names', uid, [b.referrerId], {});
        if (!known[b.referrerId]) return reply.code(400).send({ error: 'unknown_referrer' });
      }
      // A new person: stop if they look like someone already in S1, unless confirmed.
      if (!b.contactId && !b.confirmNew) {
        const matches = await call<unknown[] | null>('contacts.matches', uid, { firstName: b.firstName, lastName: b.lastName, mobile: b.mobile, email: b.email }, null);
        if (matches === null) return reply.code(503).send({ error: 'contacts_unavailable' });
        if (matches.length) return reply.code(409).send({ error: 'possible_duplicate', matches });
      }
      const person = await call<{ id: string; created: boolean } | null | undefined>('contacts.ensurePerson', uid,
        { contactId: b.contactId, firstName: b.firstName, lastName: b.lastName, mobile: b.mobile, email: b.email, badge: 'Lead' }, undefined);
      if (person === undefined) return reply.code(503).send({ error: 'contacts_unavailable' });
      if (person === null) return reply.code(404).send({ error: 'not_found' });
      const id = await asUser(pool(), uid, async (tx) => {
        const r = await tx.execute(sql`insert into pipeline.record (owner_id, contact_id, grp, status, source, referrer_contact_id)
          values (${uid}, ${person.id}, 'Lead', 'NEW!', ${b.source ?? null}, ${b.referrerId ?? null}) returning id`);
        const rid = (r.rows[0] as { id: string }).id;
        await tx.execute(sql`insert into pipeline.status_change (record_id, from_grp, from_status, to_grp, to_status, by_user) values (${rid}, null, null, 'Lead', 'NEW!', ${uid})`);
        if (b.note) await tx.execute(sql`insert into pipeline.note (record_id, body, by_user) values (${rid}, ${b.note}, ${uid})`);
        await audit(tx, { userId: uid, module: 'pipeline', action: 'create', entity: 'record', entityId: rid, ip: req.ip });
        return rid;
      });
      if (b.referrerId) await call('contacts.link', uid, [{ from: person.id, to: b.referrerId, label: 'Referred by' }], false);
      // (Being a referrer no longer makes them a Referral Partner: that's only for people who are paid. Dec 2026.)
      if (b.referrerId) await linkReferrerCompany(uid, id);   // Source links the referrer's company record, if it has one
      await emit({ type: 'pipeline.status_changed', userId: uid, recordId: id, contactId: person.id, from: null, to: { grp: 'Lead', status: 'NEW!' } }, req.log);
      await syncStages(uid, [person.id]);
      return reply.code(201).send({ id, contactId: person.id });
    });

    // Groups and statuses (with counts) for the left-hand list.
    app.get('/api/pipeline/groups', { preHandler: requireUser }, async (req) =>
      asUser(pool(), req.user!.id, async (tx) => {
        const g = await tx.execute(sql`select key, label from pipeline.grp order by sort`);
        const s = await tx.execute(sql`
          select s.grp, s.name, s.colour, count(r.id)::int as n
          from pipeline.status s left join pipeline.record r on r.grp = s.grp and r.status = s.name
          group by s.grp, s.name, s.colour, s.sort order by s.grp, s.sort`);
        // Leads · Qualified also counts the qualified ones that moved on (they stay on the Leads board); copies says how many.
        const moved = Number(((await tx.execute(sql`select count(*)::int as n from pipeline.record where grp <> 'Lead' and qualified_on is not null`)).rows[0] as { n: number }).n);
        for (const y of s.rows as any[]) if (y.grp === 'Lead' && y.name === 'Qualified') { y.n += moved; y.copies = moved; }
        return (g.rows as any[]).map((x) => ({ ...x, statuses: (s.rows as any[]).filter((y) => y.grp === x.key) }));
      }));

    // Records, optionally filtered by group and status. Names come from Contacts by lookup.
    app.get('/api/pipeline', { preHandler: requireUser }, async (req) => {
      const q = z.object({ grp: z.string().max(40).optional(), status: z.string().max(60).optional(), contact: Uuid.optional(), referrer: Uuid.optional() }).parse(req.query);
      const uid = req.user!.id;
      const rows = await asUser(pool(), uid, async (tx) => {
        const r = await tx.execute(sql`
          select r.id, r.contact_id, r.grp, r.status, r.bucket, r.value, r.purpose, r.source, r.referrer_contact_id, r.referrer_text,
                 r.credit_analyst, r.loan_processor, r.received_on, r.call_attempts, r.next_step, r.quickli,
                 exists (select 1 from pipeline.fact_find f where f.record_id = r.id and f.filled is not false) as ff_filled,
                 coalesce((select array_agg(a.contact_id order by a.added_at) from pipeline.co_applicant a where a.record_id = r.id), '{}') as co_ids,
                 coalesce((select array_agg(x.contact_id order by x.added_at) from pipeline.guarantor x where x.record_id = r.id), '{}') as guar_ids
          from pipeline.record r join pipeline.grp g on g.key = r.grp
          where (${q.grp ?? null}::text is null or r.grp = ${q.grp ?? null})
            and (${q.status ?? null}::text is null or r.status = ${q.status ?? null})
            and (${q.contact ?? null}::uuid is null or r.contact_id = ${q.contact ?? null}::uuid
                 or exists (select 1 from pipeline.co_applicant a where a.record_id = r.id and a.contact_id = ${q.contact ?? null}::uuid)
                 or exists (select 1 from pipeline.guarantor x where x.record_id = r.id and x.contact_id = ${q.contact ?? null}::uuid))
            and (${q.referrer ?? null}::uuid is null or r.referrer_contact_id = ${q.referrer ?? null}::uuid)
          order by g.sort, r.received_on desc limit 500`);
        // Qualified leads stay on the Leads board for good (Loan Book): an opportunity that became a Deal, or went
        // further, still shows under Leads · Qualified, marked with where it is now. Only on the Leads board.
        if (q.grp !== 'Lead' || (q.status && q.status !== 'Qualified') || q.contact || q.referrer) return r.rows as any[];
        const c = await tx.execute(sql`
          select r.id, r.contact_id, 'Lead' as grp, 'Qualified' as status, r.grp as now_grp, r.status as now_status, r.bucket, r.value, r.purpose, r.source,
                 r.referrer_contact_id, r.referrer_text, r.credit_analyst, r.loan_processor, r.received_on, r.call_attempts, r.next_step, r.quickli,
                 exists (select 1 from pipeline.fact_find f where f.record_id = r.id and f.filled is not false) as ff_filled,
                 coalesce((select array_agg(a.contact_id order by a.added_at) from pipeline.co_applicant a where a.record_id = r.id), '{}') as co_ids,
                 coalesce((select array_agg(x.contact_id order by x.added_at) from pipeline.guarantor x where x.record_id = r.id), '{}') as guar_ids
          from pipeline.record r where r.grp <> 'Lead' and r.qualified_on is not null order by r.received_on desc limit 500`);
        return [...(r.rows as any[]), ...(c.rows as any[])].sort((a, b) => String(b.received_on).localeCompare(String(a.received_on))).slice(0, 500);
      });
      const ids = [...new Set(rows.flatMap((r) => [r.contact_id, r.referrer_contact_id, ...r.co_ids, ...(r.guar_ids ?? [])]).filter(Boolean))];
      const names = await call<Record<string, string>>('contacts.names', uid, ids, {});
      // "Chris Murphy & Mia": the primary applicant, then co-applicants by first name.
      const first = (n?: string) => (n ?? '').split(' ')[0];
      return rows.map(({ co_ids, guar_ids, ...r }) => ({
        ...r, ...(r.now_grp ? { now: { grp: r.now_grp, status: r.now_status } } : {}), now_grp: undefined, now_status: undefined, name: [names[r.contact_id] ?? '—', ...co_ids.map((c: string) => first(names[c])).filter(Boolean)].join(' & '),
        applicant: names[r.contact_id] ?? '—', co: co_ids.map((c: string) => ({ id: c, name: names[c] ?? '—' })),
        guar: (guar_ids ?? []).map((c: string) => ({ id: c, name: names[c] ?? '—' })),   // guarantors on it (not applicants)
        referrer: r.referrer_contact_id ? names[r.referrer_contact_id] ?? '—' : r.referrer_text ?? null,   // typed-in ones shown too (not counted anywhere)
      }));
    });

    // Change status (and group). Dated in status_change for Reports, audited, announced.
    app.patch('/api/pipeline/:id/status', { preHandler: requireUser }, async (req, reply) => {
      const id = Uuid.parse((req.params as any).id);
      const b = z.object({ grp: z.string().max(40), status: z.string().max(60), attempts: z.number().int().min(1).max(20).optional() }).parse(req.body);
      // Attempting 1, 2, 3…: the number is the call attempt count, picked by hand (only means something on Attempting).
      const setTo = b.status === 'Attempting' ? b.attempts : undefined;
      const uid = req.user!.id;
      const out = await asUser(pool(), uid, async (tx) => {
        const cur = (await tx.execute(sql`select grp, status, contact_id, call_attempts from pipeline.record where id = ${id} for update`)).rows[0] as any;
        if (!cur) return null;
        const ok = (await tx.execute(sql`select 1 from pipeline.status where grp = ${b.grp} and name = ${b.status}`)).rows.length;
        if (!ok) throw Object.assign(new Error('unknown status'), { statusCode: 400 });
        if (cur.grp === b.grp && cur.status === b.status) {
          // Same status, new attempt number (Attempting 1 → 2): just the count; no status log entry, still audited.
          if (setTo == null || setTo === cur.call_attempts) return { ...cur, same: true };
          await tx.execute(sql`update pipeline.record set call_attempts = ${setTo}, updated_at = now() where id = ${id}`);
          await audit(tx, { userId: uid, module: 'pipeline', action: 'update', entity: 'record', entityId: id, detail: { fields: ['callAttempts'] }, ip: req.ip });
          return { ...cur, attemptsOnly: true };
        }
        // Moving into Attempting counts as at least one try (or the number picked); "Log call attempt" adds the rest.
        const attempts = setTo != null ? sql`${setTo}` : b.status === 'Attempting' ? sql`greatest(call_attempts, 1)` : sql`call_attempts`;
        // Reaching Lodgements or Settled dates the record, once: Reports count by these dates.
        const lodged = b.grp === 'Lodged' ? sql`coalesce(lodged_on, current_date)` : sql`lodged_on`;
        const settled = b.grp === 'Settled' && b.status === 'Settled' ? sql`coalesce(settled_on, current_date)` : sql`settled_on`;
        // Set to Qualified, or out of Leads, for the first time: dated once and never cleared (the Loan Book's Qualified Leads).
        const qualified = b.grp !== 'Lead' || b.status === 'Qualified' ? sql`coalesce(qualified_on, current_date)` : sql`qualified_on`;
        await tx.execute(sql`update pipeline.record set grp = ${b.grp}, status = ${b.status}, call_attempts = ${attempts},
          lodged_on = ${lodged}, settled_on = ${settled}, qualified_on = ${qualified}, updated_at = now() where id = ${id}`);
        await tx.execute(sql`insert into pipeline.status_change (record_id, from_grp, from_status, to_grp, to_status, by_user)
                             values (${id}, ${cur.grp}, ${cur.status}, ${b.grp}, ${b.status}, ${uid})`);
        await audit(tx, { userId: uid, module: 'pipeline', action: 'status_change', entity: 'record', entityId: id, detail: { from: `${cur.grp}/${cur.status}`, to: `${b.grp}/${b.status}` }, ip: req.ip });
        // Into Lodgements or Settlements: the leading lodgement follows (or Lodgement 1 opens). Loan Book step 3.
        await lodgementFollowsBoard(tx, uid, id, b.grp, b.status, req.ip);
        return cur;
      });
      if (!out) return reply.code(404).send({ error: 'not_found' });
      if (out.same) return { ok: true, changed: false };
      if (out.attemptsOnly) return { ok: true };
      await emit({ type: 'pipeline.status_changed', userId: uid, recordId: id, contactId: out.contact_id, from: { grp: out.grp, status: out.status }, to: b }, req.log);
      await syncStages(uid, await asUser(pool(), uid, (tx) => peopleOn(tx, id)));   // their Lead / Deal / Client label follows
      return { ok: true };
    });

    // Fact Find notes saved the old way, one per opportunity. Contacts moves them
    // onto the person (re-encrypted there) and then asks for them to be removed here.
    provide('pipeline.legacyNotes', async (userId: string, contactId: string) =>
      asUser(pool(), userId, async (tx) => {
        const rows = (await tx.execute(sql`
          select n.record_id, n.ciphertext, n.iv, n.tag, n.wrapped_key as "wrappedKey", g.label, r.received_on
          from pipeline.call_notes n join pipeline.record r on r.id = n.record_id join pipeline.grp g on g.key = r.grp
          where r.contact_id = ${contactId} order by r.received_on desc, r.created_at desc`)).rows as any[];
        const out = [];
        for (const n of rows) {
          out.push({ recordId: n.record_id as string, label: n.label as string, receivedOn: String(n.received_on), html: await open(n, n.record_id) });
          await audit(tx, { userId, module: 'pipeline', action: 'read_notes', entity: 'record', entityId: n.record_id, detail: { moving_to: contactId } });
        }
        return out;
      }));
    provide('pipeline.dropLegacyNotes', async (userId: string, recordIds: string[]) =>
      recordIds.length ? asUser(pool(), userId, async (tx) => (await tx.execute(sql`delete from pipeline.call_notes where record_id in ${recordIds}`)).rowCount ?? 0) : 0);
    // A person's own opportunities (not ones they co-apply on), for moving old Workshop boards across.
    provide('pipeline.recordIdsFor', async (userId: string, contactId: string) =>
      asUser(pool(), userId, async (tx) => ((await tx.execute(sql`select id from pipeline.record where contact_id = ${contactId} order by received_on desc, created_at desc`)).rows as { id: string }[]).map((r) => r.id)));
  },
};
