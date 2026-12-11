import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.js';
import { asUser, poolFor, showBin, sql } from '../../core/db.js';
import { audit } from '../../core/audit.js';
import { requireUser } from '../../core/auth.js';
import { DraftBody, NewNoteBody, NoteBody, NoteType } from '../../core/sanitize.js';
import { dropImagesIn } from './images.js';

// Notes on a person (not on one of their loans). Anyone can have them. A person's activity also shows
// other people's notes that @ tag them (each note says whose it is: contact_id).
// The Call / Note panel saves as you type, so notes can be edited and removed.
const pool = () => poolFor('contacts', config.DATABASE_URL_CONTACTS);
const Uuid = z.string().uuid();
const Body = NoteBody;

export async function registerContactNotes(app: FastifyInstance) {
  app.get('/api/contacts/:id/notes', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const rows = await asUser(pool(), req.user!.id, async (tx) => {
      if (!(await tx.execute(sql`select 1 from contacts.contact where id = ${id}`)).rows.length) return null;
      const tag = `<span data-s1-at="c:${id}">`;
      return (await tx.execute(sql`select 'note' as kind, id::text as id, coalesce(edited_at, created_at) as at, created_at as written, body, type, draft, pinned_at, contact_id::text as contact_id from contacts.note
        where contact_id = ${id} or position(${tag} in body) > 0 order by coalesce(edited_at, created_at) desc limit 200`)).rows;
    });
    return rows ?? reply.code(404).send({ error: 'not_found' });
  });

  app.post('/api/contacts/:id/notes', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const { body, type, at } = NewNoteBody.parse(req.body);
    const uid = req.user!.id;
    const note = await asUser(pool(), uid, async (tx) => {
      if (!(await tx.execute(sql`select 1 from contacts.contact where id = ${id}`)).rows.length) return null;
      const r = await tx.execute(sql`insert into contacts.note (contact_id, body, type, by_user, created_at) values (${id}, ${body}, ${type ?? 'note'}, ${uid}, least(coalesce(${at ?? null}::timestamptz, now()), now())) returning id, created_at as at`);
      await audit(tx, { userId: uid, module: 'contacts', action: 'add_note', entity: 'contact', entityId: id, ip: req.ip });
      return r.rows[0];
    });
    return note ? reply.code(201).send(note) : reply.code(404).send({ error: 'not_found' });
  });

  app.patch('/api/contacts/:id/notes/:noteId', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const noteId = Uuid.parse((req.params as any).noteId);
    const { body, type, editedAt } = Body.parse(req.body);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      // Saving the note makes it final: any draft of it is done with.
      const r = await tx.execute(sql`update contacts.note set body = ${body}, type = coalesce(${type ?? null}, type), draft = null,
        edited_at = case when ${editedAt !== undefined} then ${editedAt ?? null}::timestamptz when body is distinct from ${body} then now() else edited_at end where id = ${noteId} and contact_id = ${id} returning id`);
      if (r.rows.length) await audit(tx, { userId: uid, module: 'contacts', action: 'edit_note', entity: 'contact', entityId: id, ip: req.ip });
      return r.rows.length > 0;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  // Re-categorise (Note, Call, SMS, Email) from the note's label: only the type changes, any draft stays.
  app.put('/api/contacts/:id/notes/:noteId/type', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id), noteId = Uuid.parse((req.params as any).noteId);
    const { type } = NoteType.parse(req.body);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      const r = await tx.execute(sql`update contacts.note set type = ${type} where id = ${noteId} and contact_id = ${id} returning id`);
      if (r.rows.length) await audit(tx, { userId: uid, module: 'contacts', action: 'note_type', entity: 'contact', entityId: id, ip: req.ip });
      return r.rows.length > 0;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  // Pin a note to the top of the activity, or unpin it.
  app.put('/api/contacts/:id/notes/:noteId/pin', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id), noteId = Uuid.parse((req.params as any).noteId);
    const { pinned } = z.object({ pinned: z.boolean() }).strict().parse(req.body);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      const r = await tx.execute(sql`update contacts.note set pinned_at = case when ${pinned}::boolean then coalesce(pinned_at, now()) end where id = ${noteId} and contact_id = ${id} returning id`);
      if (r.rows.length) await audit(tx, { userId: uid, module: 'contacts', action: pinned ? 'pin_note' : 'unpin_note', entity: 'contact', entityId: id, ip: req.ip });
      return r.rows.length > 0;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  // A draft edit (clicking away mid-edit): kept beside the note, which stays as it was until Save. null drops it.
  app.put('/api/contacts/:id/notes/:noteId/draft', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id), noteId = Uuid.parse((req.params as any).noteId);
    const { draft } = DraftBody.parse(req.body);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      const r = await tx.execute(sql`update contacts.note set draft = ${draft} where id = ${noteId} and contact_id = ${id} returning id`);
      if (r.rows.length) await audit(tx, { userId: uid, module: 'contacts', action: draft === null ? 'drop_note_draft' : 'save_note_draft', entity: 'contact', entityId: id, ip: req.ip });
      return r.rows.length > 0;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  app.delete('/api/contacts/:id/notes/:noteId', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const noteId = Uuid.parse((req.params as any).noteId);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      const r = await tx.execute(sql`delete from contacts.note where id = ${noteId} and contact_id = ${id} returning id`);
      if (r.rows.length) await audit(tx, { userId: uid, module: 'contacts', action: 'delete_note', entity: 'contact', entityId: id, ip: req.ip });
      return r.rows.length > 0;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  // Delete (from the activity): to Recently deleted for 30 days, not gone yet.
  app.post('/api/contacts/:id/notes/:noteId/trash', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const noteId = Uuid.parse((req.params as any).noteId);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      await showBin(tx);   // the row must stay visible to this step once marked deleted
      const r = await tx.execute(sql`update contacts.note set deleted_at = now() where id = ${noteId} and contact_id = ${id} and deleted_at is null returning id`);
      if (r.rows.length) await audit(tx, { userId: uid, module: 'contacts', action: 'trash_note', entity: 'contact', entityId: id, ip: req.ip });
      return r.rows.length > 0;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  // Recently deleted: notes on people (whose person isn't deleted themselves).
  app.get('/api/contacts/note-bin', { preHandler: requireUser }, async (req) => {
    return asUser(pool(), req.user!.id, async (tx) => {
      await showBin(tx);
      // Gone for good after 30 days, with any images pasted into them.
      for (const n of (await tx.execute(sql`delete from contacts.note where deleted_at < now() - interval '30 days' returning body`)).rows as { body: string }[]) await dropImagesIn(tx, n.body);
      return (await tx.execute(sql`
        select n.id, n.contact_id, n.body, n.type, n.created_at as at, n.deleted_at, trim(c.first_name || ' ' || c.last_name) as name
        from contacts.note n join contacts.contact c on c.id = n.contact_id
        where n.deleted_at is not null and c.deleted_at is null order by n.deleted_at desc`)).rows;
    });
  });

  app.post('/api/contacts/note-bin/:noteId/restore', { preHandler: requireUser }, async (req, reply) => {
    const noteId = Uuid.parse((req.params as any).noteId);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      await showBin(tx);
      const r = await tx.execute(sql`update contacts.note set deleted_at = null where id = ${noteId} and deleted_at is not null returning contact_id`);
      if (r.rows.length) await audit(tx, { userId: uid, module: 'contacts', action: 'restore_note', entity: 'contact', entityId: (r.rows[0] as any).contact_id, ip: req.ip });
      return r.rows.length > 0;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  app.delete('/api/contacts/note-bin/:noteId', { preHandler: requireUser }, async (req, reply) => {
    const noteId = Uuid.parse((req.params as any).noteId);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      await showBin(tx);
      const r = await tx.execute(sql`delete from contacts.note where id = ${noteId} and deleted_at is not null returning contact_id, body`);
      if (r.rows.length) await dropImagesIn(tx, (r.rows[0] as any).body);
      if (r.rows.length) await audit(tx, { userId: uid, module: 'contacts', action: 'delete_note_forever', entity: 'contact', entityId: (r.rows[0] as any).contact_id, ip: req.ip });
      return r.rows.length > 0;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });
}
