import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.js';
import { asUser, poolFor, sql } from '../../core/db.js';
import { audit } from '../../core/audit.js';
import { requireUser } from '../../core/auth.js';
import { call, provide } from '../../core/services.js';
import { seal, open } from '../../core/crypto.js';
import { sanitizeNotes } from '../../core/sanitize.js';

// Fact Find: one document per person, carried across every loan they have.
// Stored encrypted; every read is written to the audit log. Each save is
// numbered so two devices can't overwrite each other unnoticed.
const pool = () => poolFor('contacts', config.DATABASE_URL_CONTACTS);
const Uuid = z.string().uuid();
type Tx = Parameters<Parameters<typeof asUser>[2]>[0];

// The encrypted block is tied to "the Fact Find of this person", so it can't be
// swapped with someone else's, or with any other encrypted block.
export const bindFactFind = (contactId: string) => `factfind:${contactId}`;
const day = (d: string) => new Date(d).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);

type Sealed = { ciphertext: Buffer; iv: Buffer; tag: Buffer; wrappedKey: Buffer | null; rev: number };
const read = async (tx: Tx, id: string) =>
  (await tx.execute(sql`select ciphertext, iv, tag, wrapped_key as "wrappedKey", rev from contacts.fact_find where contact_id = ${id}`)).rows[0] as Sealed | undefined;
async function write(tx: Tx, id: string, html: string) {
  const s = await seal(html, bindFactFind(id));
  const r = await tx.execute(sql`
    insert into contacts.fact_find (contact_id, ciphertext, iv, tag, key_id, wrapped_key) values (${id}, ${s.ciphertext}, ${s.iv}, ${s.tag}, ${s.keyId}, ${s.wrappedKey})
    on conflict (contact_id) do update set ciphertext = excluded.ciphertext, iv = excluded.iv, tag = excluded.tag, key_id = excluded.key_id, wrapped_key = excluded.wrapped_key,
      rev = contacts.fact_find.rev + 1, updated_at = now()
    returning rev`);
  return (r.rows[0] as { rev: number }).rev;
}
// Two documents become one: what's there first, then the rest under a heading saying where it came from.
const join = (first: string, more: { html: string; from: string }[]) =>
  [first, ...more.filter((m) => m.html.trim()).map((m) => (first.trim() || more.length > 1 ? `<p><b>${esc(m.from)}</b></p>` : '') + m.html)].filter((x) => x.trim()).join('');

// The new Fact Find is stored as its answers (one value per question, "income.0.base" and so on), plus
// the old page it was made from (legacy), kept so nothing typed before is ever lost. Old ones are one
// rich text page. Both are encrypted the same way. Answers that hold formatting (notes) are cleaned
// like any other notes; plain answers are stored as typed.
export const FfDoc = z.object({
  ff: z.literal(2),
  vals: z.record(z.string().min(1).max(120), z.string().max(60_000)).refine((o) => Object.keys(o).length <= 3000, 'too many answers'),
  legacy: z.string().max(400_000).optional(),
}).strict();
export type FfDoc = z.infer<typeof FfDoc>;
const RICH = /<[a-z!/]/i;   // looks like formatting (a tag), not just a "<" typed in a sentence
export function cleanDoc(d: FfDoc): FfDoc {
  const vals: Record<string, string> = {};
  for (const [k, val] of Object.entries(d.vals)) vals[k] = RICH.test(val) ? sanitizeNotes(val) : val;
  return { ff: 2, vals, ...(d.legacy ? { legacy: sanitizeNotes(d.legacy) } : {}) };
}
// What's stored, read back: the new kind or an old page.
export const parseStored = (text: string): { doc: FfDoc | null; html: string } => {
  if (text.startsWith('{"ff":2')) { try { return { doc: cleanDoc(FfDoc.parse(JSON.parse(text))), html: '' }; } catch { /* not a valid document: treat as a page */ } }
  return { doc: null, html: text };
};
const storeDoc = (d: FfDoc) => JSON.stringify(cleanDoc(d));
// Anything stored again from elsewhere (a backup being restored): a document stays one, a page is cleaned as notes.
export const cleanStored = (text: string) => { const p = parseStored(text); return p.doc ? storeDoc(p.doc) : sanitizeNotes(p.html); };
// Adds a page of notes to what's stored: under the Call Notes of a new Fact Find, or after an old page.
const addNotes = (stored: string, more: { html: string; from: string }[]) => {
  const p = parseStored(stored);
  if (!p.doc) return sanitizeNotes(join(p.html, more));
  const call = p.doc.vals['call.text'] ?? '';
  return storeDoc({ ...p.doc, vals: { ...p.doc.vals, 'call.text': sanitizeNotes(join(call, more.map((m) => ({ ...m, html: m.html })))) } });
};

// Notes saved the old way (one per opportunity) are added to the person's
// Fact Find, re-encrypted for them, then removed from the old place.
async function moveOldNotes(uid: string, id: string, ip?: string) {
  const old = await call<{ recordId: string; label: string; receivedOn: string; html: string }[] | null>('pipeline.legacyNotes', uid, id, null);
  if (!old?.length) return;
  await asUser(pool(), uid, async (tx) => {
    await tx.execute(sql`select 1 from contacts.contact where id = ${id} for update`);   // one move at a time per person
    const cur = await read(tx, id);
    const had = cur ? await open(cur, bindFactFind(id)) : '';
    await write(tx, id, addNotes(had, old.map((o) => ({ html: o.html, from: `From the ${o.label} opportunity, received ${day(o.receivedOn)}` }))));
    await audit(tx, { userId: uid, module: 'contacts', action: 'move_fact_find', entity: 'contact', entityId: id, detail: { from_records: old.map((o) => o.recordId) }, ip });
  });
  await call('pipeline.dropLegacyNotes', uid, old.map((o) => o.recordId), 0);
}

// Merging two people: the one going away has their Fact Find added to the one kept.
export async function mergeFactFind(tx: Tx, from: string, to: string) {
  const gone = await read(tx, from);
  if (!gone) return;
  const kept = await read(tx, to);
  const a = kept ? await open(kept, bindFactFind(to)) : '';
  const b = parseStored(await open(gone, bindFactFind(from)));
  // The one going away: its old page, or its new Fact Find's notes (Call Notes, then the page it came from).
  const goneHtml = b.doc ? [b.doc.vals['call.text'] ?? '', b.doc.legacy ?? ''].filter((x) => x.trim()).join('') : b.html;
  await write(tx, to, a ? addNotes(a, [{ html: goneHtml, from: 'From the merged contact' }]) : (b.doc ? storeDoc(b.doc) : sanitizeNotes(b.html)));
  await tx.execute(sql`delete from contacts.fact_find where contact_id = ${from}`);
}

export async function registerFactFind(app: FastifyInstance) {
  app.get('/api/contacts/:id/fact-find', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const uid = req.user!.id;
    const exists = await asUser(pool(), uid, async (tx) => (await tx.execute(sql`select 1 from contacts.contact where id = ${id}`)).rows.length > 0);
    if (!exists) return reply.code(404).send({ error: 'not_found' });
    await moveOldNotes(uid, id, req.ip);
    return asUser(pool(), uid, async (tx) => {
      const n = await read(tx, id);
      await audit(tx, { userId: uid, module: 'contacts', action: 'read_fact_find', entity: 'contact', entityId: id, ip: req.ip });
      // rev: which save this is. The page sends it back when saving, so two devices can't overwrite each other unnoticed.
      // doc: the new Fact Find's answers; html: an old page (not yet made into answers), or '' when there's nothing yet.
      const p = parseStored(n ? await open(n, bindFactFind(id)) : '');
      return { html: p.html, doc: p.doc, rev: n ? n.rev : 0 };
    });
  });

  app.put('/api/contacts/:id/fact-find', { preHandler: requireUser, bodyLimit: 1024 * 1024 }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    // rev: the save this device last saw (0 = none yet). Left out, the save always goes through.
    // doc: the new Fact Find (its answers); html: an old-style page.
    const b = z.object({ html: z.string().max(400_000).optional(), doc: FfDoc.optional(), rev: z.number().int().min(0).optional() }).strict()
      .refine((o) => !!o.doc !== (o.html !== undefined), 'one of html or doc').parse(req.body);
    const html = b.doc ? storeDoc(b.doc) : sanitizeNotes(b.html!);
    const uid = req.user!.id;
    const res = await asUser(pool(), uid, async (tx) => {
      if (!(await tx.execute(sql`select 1 from contacts.contact where id = ${id}`)).rows.length) return 'missing' as const;
      const cur = (await tx.execute(sql`select rev from contacts.fact_find where contact_id = ${id} for update`)).rows[0] as { rev: number } | undefined;
      if (b.rev !== undefined && b.rev !== (cur?.rev ?? 0)) return 'conflict' as const;   // another device saved first
      const rev = await write(tx, id, html);
      await audit(tx, { userId: uid, module: 'contacts', action: 'save_fact_find', entity: 'contact', entityId: id, ip: req.ip });
      return rev;
    });
    if (res === 'missing') return reply.code(404).send({ error: 'not_found' });
    if (res === 'conflict') return reply.code(409).send({ error: 'conflict' });
    return { ok: true, rev: res, savedAt: new Date().toISOString() };
  });

  // Published lookup: is this contact the user's? (Used by Workshop, whose boards hang off people.)
  provide('contacts.owns', async (userId: string, id: string) =>
    asUser(pool(), userId, async (tx) => (await tx.execute(sql`select 1 from contacts.contact where id = ${id}`)).rows.length > 0));

  // Which people have a Fact Find (for "has notes" marks).
  provide('contacts.hasFactFind', async (userId: string, ids: string[]) =>
    ids.length ? asUser(pool(), userId, async (tx) => ((await tx.execute(sql`select contact_id from contacts.fact_find where contact_id in ${ids}`)).rows as { contact_id: string }[]).map((r) => r.contact_id)) : []);
}
