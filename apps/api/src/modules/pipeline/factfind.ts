import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.js';
import { asUser, poolFor, sql } from '../../core/db.js';
import { audit } from '../../core/audit.js';
import { requireUser } from '../../core/auth.js';
import { call } from '../../core/services.js';
import { seal, open } from '../../core/crypto.js';
import { sanitizeNotes } from '../../core/sanitize.js';
import { FfDoc, addNotes, notesOf, parseStored, storeDoc, swapPrimary } from '../../core/factfindDoc.js';

// Fact Find: one document per opportunity, the same one whichever applicant it's opened from.
// The primary applicant is always first. Stored encrypted; every read is written to the audit log.
// Each save is numbered so two devices can't overwrite each other unnoticed.
//
// The first time an opportunity's Fact Find is opened it's made from what's already there:
//  - another opportunity of the same people that has one (their latest), copied, so a later loan
//    starts from what's known and the earlier deal keeps its Fact Find as it stood; or
//  - the people's own Fact Finds from before (one per person): the primary's as it is, and anything
//    a co-applicant had in theirs added to the Call Notes under their name.
const pool = () => poolFor('pipeline', config.DATABASE_URL_PIPELINE);
const Uuid = z.string().uuid();
type Tx = Parameters<Parameters<typeof asUser>[2]>[0];

// The encrypted block is tied to "the Fact Find of this opportunity", so it can't be swapped with
// another opportunity's, a person's, or any other encrypted block.
export const bindRecordFactFind = (recordId: string) => `factfind:record:${recordId}`;

type Sealed = { ciphertext: Buffer; iv: Buffer; tag: Buffer; wrappedKey: Buffer | null; rev: number };
const read = async (tx: Tx, id: string) =>
  (await tx.execute(sql`select ciphertext, iv, tag, wrapped_key as "wrappedKey", rev, updated_at as "updatedAt" from pipeline.fact_find where record_id = ${id}`)).rows[0] as (Sealed & { updatedAt?: Date }) | undefined;
export async function writeRecordFactFind(tx: Tx, id: string, text: string) {
  const s = await seal(text, bindRecordFactFind(id));
  const r = await tx.execute(sql`
    insert into pipeline.fact_find (record_id, ciphertext, iv, tag, key_id, wrapped_key) values (${id}, ${s.ciphertext}, ${s.iv}, ${s.tag}, ${s.keyId}, ${s.wrappedKey})
    on conflict (record_id) do update set ciphertext = excluded.ciphertext, iv = excluded.iv, tag = excluded.tag, key_id = excluded.key_id, wrapped_key = excluded.wrapped_key,
      rev = pipeline.fact_find.rev + 1, updated_at = now()
    returning rev`);
  return (r.rows[0] as { rev: number }).rev;
}
export const openRecordFactFind = async (tx: Tx, id: string) => { const n = await read(tx, id); return n ? open(n, bindRecordFactFind(id)) : null; };

// The applicants on an opportunity: the primary first, then co-applicants in the order they were added.
const applicantsOf = async (tx: Tx, id: string) => {
  const r = (await tx.execute(sql`select contact_id, coalesce((select array_agg(a.contact_id order by a.added_at) from pipeline.co_applicant a where a.record_id = r.id), '{}') as co
    from pipeline.record r where r.id = ${id}`)).rows[0] as { contact_id: string; co: string[] } | undefined;
  return r ? [r.contact_id, ...r.co] : null;
};

// Make an opportunity's Fact Find the first time it's opened (see the top). Returns nothing when there's
// nothing to start from, so an empty one is only saved once something is typed.
async function makeFirst(uid: string, id: string, people: string[], ip?: string) {
  // Their latest other opportunity with a Fact Find: any opportunity sharing an applicant with this one.
  const from = await asUser(pool(), uid, async (tx) =>
    (await tx.execute(sql`
      select f.record_id from pipeline.fact_find f join pipeline.record r on r.id = f.record_id
      where f.record_id <> ${id} and (r.contact_id in ${people} or exists (select 1 from pipeline.co_applicant a where a.record_id = r.id and a.contact_id in ${people}))
      order by f.updated_at desc limit 1`)).rows[0] as { record_id: string } | undefined);
  let text = '', detail: Record<string, unknown>;
  if (from) {
    text = await asUser(pool(), uid, async (tx) => {
      const t = (await openRecordFactFind(tx, from.record_id)) ?? '';
      await audit(tx, { userId: uid, module: 'pipeline', action: 'read_fact_find', entity: 'record', entityId: from.record_id, detail: { copying_to: id }, ip });
      return t;
    });
    // Links to the other opportunity ("on it as a co-applicant") point here instead, for people on this one.
    const p = parseStored(text);
    if (p.doc) {
      const vals = { ...p.doc.vals };
      for (const k of Object.keys(vals)) if (k.endsWith('#co')) { if (people.includes(vals[k.slice(0, -3) + '#id'] ?? '')) vals[k] = id; else delete vals[k]; }
      text = storeDoc({ ...p.doc, vals });
    }
    detail = { copied_from: from.record_id };
  } else {
    // Each applicant's own Fact Find from before: the primary's as it is, the others' notes added under their name.
    const own = await Promise.all(people.map((p) => call<string>('contacts.personFactFind', uid, p, '')));
    const names = await call<Record<string, string>>('contacts.names', uid, people, {});
    const more = people.slice(1).map((p, i) => ({ html: notesOf(own[i + 1] ?? ''), from: `From ${names[p] ?? 'a co-applicant'}’s Fact Find` })).filter((m) => m.html.trim());
    text = own[0] ?? '';
    if (more.length) text = addNotes(text, more);
    detail = { made_from_people: people.filter((_, i) => (own[i] ?? '').trim()) };
  }
  if (!text.trim()) return;
  await asUser(pool(), uid, async (tx) => {
    // Opened on two devices at once: the first one made wins, the second leaves it be.
    const s = await seal(parseStored(text).doc ? text : sanitizeNotes(text), bindRecordFactFind(id));
    const r = await tx.execute(sql`insert into pipeline.fact_find (record_id, ciphertext, iv, tag, key_id, wrapped_key) values (${id}, ${s.ciphertext}, ${s.iv}, ${s.tag}, ${s.keyId}, ${s.wrappedKey})
      on conflict (record_id) do nothing`);
    if (r.rowCount) await audit(tx, { userId: uid, module: 'pipeline', action: 'make_fact_find', entity: 'record', entityId: id, detail, ip });
  });
}

// "Make primary": the opportunity's Fact Find swaps the two people's places (see swapPrimary).
export async function swapFactFind(tx: Tx, id: string, to: { id: string; name: string }, from: { id: string; name: string }) {
  const text = await openRecordFactFind(tx, id);
  const p = text ? parseStored(text) : null;
  if (!p?.doc) return;
  await writeRecordFactFind(tx, id, storeDoc({ ...p.doc, vals: swapPrimary(p.doc.vals, to, from, id) }));
}

export async function registerRecordFactFind(app: FastifyInstance) {
  app.get('/api/pipeline/:id/fact-find', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const uid = req.user!.id;
    const people = await asUser(pool(), uid, (tx) => applicantsOf(tx, id));
    if (!people) return reply.code(404).send({ error: 'not_found' });
    if (!(await asUser(pool(), uid, async (tx) => !!(await read(tx, id))))) await makeFirst(uid, id, people, req.ip);
    return asUser(pool(), uid, async (tx) => {
      const n = await read(tx, id);
      await audit(tx, { userId: uid, module: 'pipeline', action: 'read_fact_find', entity: 'record', entityId: id, ip: req.ip });
      // rev: which save this is. The page sends it back when saving, so two devices can't overwrite each other unnoticed.
      // doc: the Fact Find's answers; html: an old page (not yet made into answers), or '' when there's nothing yet.
      // savedAt: when it was last saved (shown under its Created date).
      const p = parseStored(n ? await open(n, bindRecordFactFind(id)) : '');
      return { html: p.html, doc: p.doc, rev: n ? n.rev : 0, savedAt: n?.updatedAt ? new Date(n.updatedAt).toISOString() : null };
    });
  });

  app.put('/api/pipeline/:id/fact-find', { preHandler: requireUser, bodyLimit: 1024 * 1024 }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    // rev: the save this device last saw (0 = none yet). Left out, the save always goes through.
    const b = z.object({ doc: FfDoc, rev: z.number().int().min(0).optional() }).strict().parse(req.body);
    const uid = req.user!.id;
    const res = await asUser(pool(), uid, async (tx) => {
      if (!(await tx.execute(sql`select 1 from pipeline.record where id = ${id}`)).rows.length) return 'missing' as const;
      const cur = (await tx.execute(sql`select rev from pipeline.fact_find where record_id = ${id} for update`)).rows[0] as { rev: number } | undefined;
      if (b.rev !== undefined && b.rev !== (cur?.rev ?? 0)) return 'conflict' as const;   // another device saved first
      const rev = await writeRecordFactFind(tx, id, storeDoc(b.doc));
      await audit(tx, { userId: uid, module: 'pipeline', action: 'save_fact_find', entity: 'record', entityId: id, ip: req.ip });
      return rev;
    });
    if (res === 'missing') return reply.code(404).send({ error: 'not_found' });
    if (res === 'conflict') return reply.code(409).send({ error: 'conflict' });
    return { ok: true, rev: res, savedAt: new Date().toISOString() };
  });
}
