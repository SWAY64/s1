import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.js';
import { asUser, poolFor, sql } from '../../core/db.js';
import { audit } from '../../core/audit.js';
import { requireUser } from '../../core/auth.js';
import { cleanContactNotes } from '../../core/sanitize.js';
import { okDob } from './dob.js';
import { PARTNER, setBadge } from './import.js';

// One contact: details, badges, referral terms, and who they're linked to.
const pool = () => poolFor('contacts', config.DATABASE_URL_CONTACTS);
const Uuid = z.string().uuid();
export const text = (max: number) => z.string().trim().max(max).transform((v) => v || null).nullable();

const Patch = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().max(80),
  mobile: text(30),
  email: z.union([z.literal('').transform(() => null), z.string().trim().email().max(200)]).nullable(),
  business: text(120),
  category: text(80),
  location: text(120),
  phone: text(30),
  suburb: text(80),
  state: text(40),
  industry: text(80),
  status: text(80),
  position: text(60),
  businessType: text(60),
  website: text(200),
  city: text(60),
  mobileLabel: z.enum(['Mobile', 'Work', 'Personal', 'Home', 'Other']).nullable(),
  phoneLabel: z.enum(['Mobile', 'Work', 'Personal', 'Home', 'Other']).nullable(),
  emailLabel: z.enum(['Work', 'Personal', 'Other']).nullable(),
  birthday: z.union([z.literal('').transform(() => null), z.string().refine(okDob, 'not a real birthday')]).nullable(),
  // Plain or rich text (rich is cleaned like any note), so it has room for its formatting.
  notes: z.string().trim().max(100000).transform((v) => (v ? cleanContactNotes(v) : null)).nullable(),
  effiEmail: z.union([z.literal('').transform(() => null), z.string().trim().email().max(200)]).nullable(),
  inEffi: z.boolean(),
  // Their record in Effi: any web address (http or https, so never something that runs in the page).
  effiUrl: z.union([z.literal('').transform(() => null), z.string().trim().max(2000).refine((v) => {
    try { const u = new URL(v); return /^https?:$/.test(u.protocol) && u.hostname.includes('.'); } catch { return false; }
  }, 'not_a_web_address')]).nullable(),
  // Spam Act: permission to send marketing email. Ticking it records when.
  emailConsent: z.boolean(),
}).partial().strict().refine((o) => Object.keys(o).length > 0, 'nothing to change');

export const COLUMN: Record<string, string> = {
  firstName: 'first_name', lastName: 'last_name', mobile: 'mobile', email: 'email',
  business: 'business', category: 'category', location: 'location',
  phone: 'phone', suburb: 'suburb', state: 'state', industry: 'industry', status: 'status', position: 'position', businessType: 'business_type', website: 'website', city: 'city', birthday: 'birthday', mobileLabel: 'mobile_label', phoneLabel: 'phone_label', emailLabel: 'email_label', notes: 'notes', inEffi: 'in_effi', effiUrl: 'effi_url', effiEmail: 'effi_email',
};

export async function registerContactDetail(app: FastifyInstance) {
  app.get('/api/contacts/:id', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const out = await asUser(pool(), req.user!.id, async (tx) => {
      const c = (await tx.execute(sql`
        select c.id, c.first_name, c.last_name, c.mobile, c.email, c.business, c.category, c.location,
               c.phone, c.suburb, c.state, c.industry, c.status, c.position, c.business_type, c.website, c.city, c.birthday, c.mobile_label, c.phone_label, c.email_label,
               coalesce((select json_agg(json_build_object('id', m.id, 'kind', m.kind, 'label', m.label, 'value', m.value) order by m.kind, m.created_at) from contacts.method m where m.contact_id = c.id), '[]') as methods, c.notes, c.in_effi, c.effi_url, c.effi_email,
               c.email_consent, c.consent_at, c.consent_source,
               coalesce((select array_agg(b.badge order by b.badge) from contacts.badge b where b.contact_id = c.id), '{}') as badges
        from contacts.contact c where c.id = ${id}`)).rows[0] as any;
      if (!c) return null;
      const t = (await tx.execute(sql`select fee_type, rate_pct, amount, paid_when, gst, agreement, notes from contacts.referral_terms where contact_id = ${id}`)).rows[0] ?? null;
      return { ...c, referral_terms: t };
    });
    return out ?? reply.code(404).send({ error: 'not_found' });
  });

  app.patch('/api/contacts/:id', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const b = Patch.parse(req.body);
    const uid = req.user!.id;
    const fields = Object.keys(b);
    const sets = fields.filter((k) => k !== 'emailConsent').map((k) => sql`${sql.identifier(COLUMN[k])} = ${(b as Record<string, unknown>)[k]}`);
    if (b.emailConsent === true) sets.push(sql`email_consent = true, consent_at = coalesce(consent_at, now()), consent_source = coalesce(consent_source, 'Recorded by hand')`);
    if (b.emailConsent === false) sets.push(sql`email_consent = false, consent_at = null, consent_source = null`);
    const ok = await asUser(pool(), uid, async (tx) => {
      const r = await tx.execute(sql`update contacts.contact set ${sql.join(sets, sql`, `)}, updated_at = now() where id = ${id} returning id`);
      if (!r.rows.length) return false;
      await audit(tx, { userId: uid, module: 'contacts', action: 'update', entity: 'contact', entityId: id, detail: { fields }, ip: req.ip });
      return true;
    });
    return ok ? { ok: true, savedAt: new Date().toISOString() } : reply.code(404).send({ error: 'not_found' });
  });

  // Links in both directions: "out" is this contact's link to someone
  // (Hartley → Accountant → Grace); "in" is someone's link to them.
  app.get('/api/contacts/:id/relationships', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const rows = await asUser(pool(), req.user!.id, async (tx) => {
      if (!(await tx.execute(sql`select 1 from contacts.contact where id = ${id}`)).rows.length) return null;
      return (await tx.execute(sql`
        -- gender: only what S1 has been told by the words used for them (Daughter, Brother…) in any link; else null.
        select r.id, r.label, 'out' as direction, c.id as contact_id, trim(c.first_name || ' ' || c.last_name) as name, c.business, c.mobile, c.email,
               (select case when bool_or(lower(g.label) in ('mother', 'daughter', 'sister')) then 'F'
                      when bool_or(lower(g.label) in ('father', 'son', 'brother')) then 'M' end
             from contacts.relationship g where g.to_id = c.id) as gender
          from contacts.relationship r join contacts.contact c on c.id = r.to_id where r.from_id = ${id}
        union all
        select r.id, r.label, 'in', c.id, trim(c.first_name || ' ' || c.last_name), c.business, c.mobile, c.email,
               (select case when bool_or(lower(g.label) in ('mother', 'daughter', 'sister')) then 'F'
                      when bool_or(lower(g.label) in ('father', 'son', 'brother')) then 'M' end
             from contacts.relationship g where g.to_id = c.id)
          from contacts.relationship r join contacts.contact c on c.id = r.from_id where r.to_id = ${id}
        order by label, name`)).rows;
    });
    return rows ?? reply.code(404).send({ error: 'not_found' });
  });

  // Add or remove badges (Referrer, Service, Network...). Lead, Deal and Client follow the pipeline.
  app.post('/api/contacts/:id/badges', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const kinds = z.enum(['Personal', 'Business', 'Target', 'Referrer', 'JV', 'Service', 'Network']);
    const b = z.object({ add: z.array(kinds).max(7).default([]), remove: z.array(kinds).max(7).default([]) }).strict()
      .refine((o) => o.add.filter((k) => PARTNER.includes(k)).length <= 1, 'one partner stage at most').parse(req.body);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      if (!(await tx.execute(sql`select 1 from contacts.contact where id = ${id}`)).rows.length) return false;
      for (const k of b.remove) await tx.execute(sql`delete from contacts.badge where contact_id = ${id} and badge = ${k}`);
      // Picking a partner stage by hand replaces whichever one they had (up or down the ladder).
      if (b.add.some((k) => PARTNER.includes(k))) await tx.execute(sql`delete from contacts.badge where contact_id = ${id} and badge in ${PARTNER}`);
      for (const k of b.add) await tx.execute(sql`insert into contacts.badge (contact_id, badge) values (${id}, ${k}) on conflict do nothing`);
      await audit(tx, { userId: uid, module: 'contacts', action: 'badges', entity: 'contact', entityId: id, detail: { add: b.add, remove: b.remove }, ip: req.ip });
      return true;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  // Link this contact to another person (for example a co-applicant). The
  // other person is either someone already in Contacts (toId) or new, in
  // which case they are added and linked in one go.
  app.post('/api/contacts/:id/relationships', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const short = (max: number) => z.string().trim().max(max).transform((v) => v || undefined).optional();
    const b = z.object({
      label: z.string().trim().min(1).max(60),
      toId: Uuid.optional(),
      firstName: short(80), lastName: short(80), mobile: short(30),
      email: z.union([z.literal('').transform(() => undefined), z.string().trim().email().max(200)]).optional(),
    }).strict().refine((o) => o.toId || o.firstName, 'a name is needed').parse(req.body);
    const uid = req.user!.id;
    const out = await asUser(pool(), uid, async (tx) => {
      if (!(await tx.execute(sql`select 1 from contacts.contact where id = ${id}`)).rows.length) return null;
      let to = b.toId ?? null;
      if (to) {
        if (to === id || !(await tx.execute(sql`select 1 from contacts.contact where id = ${to}`)).rows.length) return null;
      } else {
        const r = await tx.execute(sql`insert into contacts.contact (owner_id, first_name, last_name, mobile, email)
          values (${uid}, ${b.firstName!}, ${b.lastName ?? ''}, ${b.mobile ?? null}, ${b.email ?? null}) returning id`);
        to = (r.rows[0] as { id: string }).id;
        // (No Lead / Deal / Client label copied across: that comes only from the opportunities they're on.)
        await audit(tx, { userId: uid, module: 'contacts', action: 'create', entity: 'contact', entityId: to, ip: req.ip });
      }
      // The same link already there (made either way round, see contacts.link_key): that one, not a second copy.
      const same = async () => (await tx.execute(sql`select id from contacts.relationship where contacts.link_key(from_id, to_id, label) = contacts.link_key(${id}::uuid, ${to}::uuid, ${b.label})`)).rows[0] as { id: string } | undefined;
      const had = await same();
      if (had) return { id: had.id, contactId: to, created: false, existed: true };
      const rel = await tx.execute(sql`insert into contacts.relationship (from_id, to_id, label) values (${id}, ${to}, ${b.label}) on conflict do nothing returning id`);
      const made = (rel.rows[0] as { id: string } | undefined) ?? await same();
      await audit(tx, { userId: uid, module: 'contacts', action: 'link', entity: 'contact', entityId: id, ip: req.ip });
      return { id: made!.id, contactId: to, created: !b.toId };
    });
    return out ? reply.code(201).send(out) : reply.code(404).send({ error: 'not_found' });
  });

  // Change how two people are linked (Partner, Accountant…), from either person's page.
  app.patch('/api/contacts/:id/relationships/:relId', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const relId = Uuid.parse((req.params as any).relId);
    // mine: the label is what the other person is to this contact, so the link is turned to run from this contact.
    const { label, mine } = z.object({ label: z.string().trim().min(1).max(60), mine: z.boolean().optional() }).strict().parse(req.body);
    const uid = req.user!.id;
    const out = await asUser(pool(), uid, async (tx) => {
      const cur = (await tx.execute(sql`select from_id, to_id from contacts.relationship where id = ${relId} and (from_id = ${id} or to_id = ${id})`)).rows[0] as { from_id: string; to_id: string } | undefined;
      if (!cur) return null;
      const from = mine ? id : cur.from_id, to = mine ? (cur.from_id === id ? cur.to_id : cur.from_id) : cur.to_id;
      // Changed to a label these two already have (either way round): the two become one (that one is kept).
      const other = (await tx.execute(sql`select id from contacts.relationship where id <> ${relId} and contacts.link_key(from_id, to_id, label) = contacts.link_key(${from}::uuid, ${to}::uuid, ${label})`)).rows[0] as { id: string } | undefined;
      if (other) {
        await tx.execute(sql`delete from contacts.relationship where id = ${relId}`);
        await audit(tx, { userId: uid, module: 'contacts', action: 'relabel', entity: 'contact', entityId: id, detail: { merged_into: other.id }, ip: req.ip });
        return { id: other.id, merged: true };
      }
      await tx.execute(sql`update contacts.relationship set label = ${label}, from_id = ${from}, to_id = ${to} where id = ${relId}`);
      await audit(tx, { userId: uid, module: 'contacts', action: 'relabel', entity: 'contact', entityId: id, ip: req.ip });
      return { id: relId, merged: false };
    });
    return out ? { ok: true, ...out } : reply.code(404).send({ error: 'not_found' });
  });

  // Remove a link. The people themselves stay in Contacts.
  app.delete('/api/contacts/:id/relationships/:relId', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const relId = Uuid.parse((req.params as any).relId);
    const uid = req.user!.id;
    const ok = await asUser(pool(), uid, async (tx) => {
      const r = await tx.execute(sql`delete from contacts.relationship where id = ${relId} and (from_id = ${id} or to_id = ${id}) returning id`);
      if (r.rows.length) await audit(tx, { userId: uid, module: 'contacts', action: 'unlink', entity: 'contact', entityId: id, ip: req.ip });
      return r.rows.length > 0;
    });
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });
}
