import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.js';
import { asUser, poolFor, sql, type Tx } from '../../core/db.js';
import { audit } from '../../core/audit.js';
import { requireUser } from '../../core/auth.js';

// Extra emails and phones on a contact, each with a label (Work, Personal…).
// The main ones stay on the contact itself; "Make main" swaps an extra with it
// (an extra phone swaps with the mobile).
const pool = () => poolFor('contacts', config.DATABASE_URL_CONTACTS);
const Uuid = z.string().uuid();
export const PHONE_LABELS = ['Mobile', 'Work', 'Personal', 'Home', 'Other'] as const;
export const EMAIL_LABELS = ['Work', 'Personal', 'Other'] as const;
const Phone = z.string().trim().min(3).max(30).regex(/^[+\d()\s-]+$/, 'not a phone number');
const Email = z.string().trim().email().max(200);
const New = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('email'), label: z.enum(EMAIL_LABELS), value: Email }).strict(),
  z.object({ kind: z.literal('phone'), label: z.enum(PHONE_LABELS), value: Phone }).strict(),
]);

const owned = async (tx: Tx, id: string) => (await tx.execute(sql`select 1 from contacts.contact where id = ${id}`)).rows.length > 0;
const method = async (tx: Tx, id: string, mid: string) =>
  (await tx.execute(sql`select id, kind, label, value from contacts.method where id = ${mid} and contact_id = ${id}`)).rows[0] as { id: string; kind: 'email' | 'phone'; label: string; value: string } | undefined;

export async function registerContactMethods(app: FastifyInstance) {
  app.post('/api/contacts/:id/methods', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const b = New.parse(req.body);
    const uid = req.user!.id;
    const out = await asUser(pool(), uid, async (tx) => {
      if (!(await owned(tx, id))) return null;
      const r = await tx.execute(sql`insert into contacts.method (contact_id, kind, label, value) values (${id}, ${b.kind}, ${b.label}, ${b.kind === 'email' ? b.value.toLowerCase() : b.value}) returning id`);
      await audit(tx, { userId: uid, module: 'contacts', action: 'add_method', entity: 'contact', entityId: id, detail: { kind: b.kind }, ip: req.ip });
      return r.rows[0];
    });
    return out ? reply.code(201).send(out) : reply.code(404).send({ error: 'not_found' });
  });

  app.patch('/api/contacts/:id/methods/:mid', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id), mid = Uuid.parse((req.params as any).mid);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      const m = await method(tx, id, mid);
      if (!m) return false;
      const b = (m.kind === 'email'
        ? z.object({ label: z.enum(EMAIL_LABELS), value: Email }).partial().strict()
        : z.object({ label: z.enum(PHONE_LABELS), value: Phone }).partial().strict()).parse(req.body);
      const value = b.value === undefined ? m.value : m.kind === 'email' ? b.value.toLowerCase() : b.value;
      await tx.execute(sql`update contacts.method set label = ${b.label ?? m.label}, value = ${value} where id = ${mid}`);
      await audit(tx, { userId: uid, module: 'contacts', action: 'edit_method', entity: 'contact', entityId: id, ip: req.ip });
      return true;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  app.delete('/api/contacts/:id/methods/:mid', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id), mid = Uuid.parse((req.params as any).mid);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      const r = await tx.execute(sql`delete from contacts.method where id = ${mid} and contact_id = ${id} returning id`);
      if (r.rows.length) await audit(tx, { userId: uid, module: 'contacts', action: 'delete_method', entity: 'contact', entityId: id, ip: req.ip });
      return r.rows.length > 0;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  // Make an extra the main one: it swaps places (and labels) with the main email, or the mobile.
  app.post('/api/contacts/:id/methods/:mid/main', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id), mid = Uuid.parse((req.params as any).mid);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      const m = await method(tx, id, mid);
      if (!m) return false;
      const c = (await tx.execute(sql`select email, email_label, mobile, mobile_label from contacts.contact where id = ${id}`)).rows[0] as any;
      const [col, labelCol, cur, curLabel] = m.kind === 'email' ? ['email', 'email_label', c.email, c.email_label] : ['mobile', 'mobile_label', c.mobile, c.mobile_label];
      const okLabel = (l: string | null) => (m.kind === 'email' ? (EMAIL_LABELS as readonly string[]) : (PHONE_LABELS as readonly string[])).includes(l ?? '') ? l : 'Other';
      await tx.execute(sql`update contacts.contact set ${sql.identifier(col)} = ${m.value}, ${sql.identifier(labelCol)} = ${m.label}, updated_at = now() where id = ${id}`);
      if (cur) await tx.execute(sql`update contacts.method set value = ${cur}, label = ${okLabel(curLabel)} where id = ${mid}`);
      else await tx.execute(sql`delete from contacts.method where id = ${mid}`);
      await audit(tx, { userId: uid, module: 'contacts', action: 'main_method', entity: 'contact', entityId: id, detail: { kind: m.kind }, ip: req.ip });
      return true;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });
}
