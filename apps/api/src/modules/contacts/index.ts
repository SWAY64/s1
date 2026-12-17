import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config, isDev } from '../../config.js';
import { dump, load, remap, type Part } from '../../core/backup.js';
import { asUser, poolFor, sql } from '../../core/db.js';
import { audit } from '../../core/audit.js';
import { requireUser } from '../../core/auth.js';
import { emit } from '../../core/events.js';
import { provide } from '../../core/services.js';
import { seal, open } from '../../core/crypto.js';
import { sanitizeNotes } from '../../core/sanitize.js';
import type { S1Module } from '../../core/module.js';
import { registerContactDetail } from './detail.js';
import { registerContactImport, setBadge } from './import.js';
import { findMatches, registerDuplicates } from './dupes.js';
import { registerContactNotes } from './notes.js';
import { registerImages, bindImage } from './images.js';
import { registerContactRemove } from './remove.js';
import { registerCardSettings } from './cards.js';
import { registerContactMethods } from './methods.js';
import { registerContactBin } from './bin.js';
import { registerFactFind, bindFactFind, cleanStored } from './factfind.js';

const pool = () => poolFor('contacts', config.DATABASE_URL_CONTACTS);
const BADGES = ['Lead', 'Deal', 'Client', 'Personal', 'Business', 'Target', 'Referrer', 'JV', 'Service', 'Network'] as const;

// % and _ mean "anything" in a search pattern; typed by a person, they are just characters.
const literal = (q: string) => q.replace(/[\\%_]/g, '\\$&');

const NewContact = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().max(80).default(''),
  mobile: z.string().trim().max(30).optional(),
  email: z.string().trim().email().max(200).optional(),
  business: z.string().trim().max(120).optional(),
  category: z.string().trim().max(80).optional(),
  industry: z.string().trim().max(80).optional(),
  position: z.string().trim().max(60).optional(),
  businessType: z.string().trim().max(60).optional(),
  website: z.string().trim().max(200).optional(),
  city: z.string().trim().max(60).optional(),
  badges: z.array(z.enum(BADGES)).default([]),
  emailConsent: z.boolean().default(false),
  consentSource: z.string().trim().max(120).optional(),
  confirmNew: z.boolean().default(false),       // "yes, this is someone new" after being shown likely matches
});

export const contactsModule: S1Module = {
  name: 'contacts',
  schema: 'contacts',
  dbUrl: config.DATABASE_URL_CONTACTS,
  sensitive: ['fact_find'],
  async register(app: FastifyInstance) {
    await registerContactDetail(app);
    await registerContactImport(app);
    await registerDuplicates(app);
    await registerContactNotes(app);
    await registerImages(app);
    await registerContactRemove(app);
    await registerCardSettings(app);
    await registerContactMethods(app);
    await registerContactBin(app);
    await registerFactFind(app);

    // Pictures in opportunity notes (stored here, with a person): dropped when those notes are gone for good.
    provide('contacts.dropImages', async (userId: string, ids: string[]) => {
      const ok = ids.filter((x) => /^[0-9a-f-]{36}$/.test(x));
      if (ok.length) await asUser(pool(), userId, (tx) => tx.execute(sql`delete from contacts.image where id in ${ok}`));
      return true;
    });

    // Published lookup: other modules get names by id, nothing else.
    provide('contacts.names', async (userId: string, ids: string[]) => {
      if (!ids.length) return {};
      return asUser(pool(), userId, async (tx) => {
        const r = await tx.execute(sql`select id, first_name, last_name from contacts.contact where id in ${ids}`);
        return Object.fromEntries((r.rows as any[]).map((c) => [c.id, `${c.first_name} ${c.last_name}`.trim()]));
      });
    });

    // The company record a person works at: their Company (business) matches a company record (no last name, named
    // as its business). Used to link an opportunity's Source to the referrer's company. Null when there isn't one.
    provide('contacts.companyOf', async (userId: string, personId: string) =>
      asUser(pool(), userId, async (tx) => {
        const r = await tx.execute(sql`
          select co.id, co.first_name as name from contacts.contact p
          join contacts.contact co on co.id <> p.id and trim(co.last_name) = '' and co.business is not null
           and lower(trim(co.business)) = lower(trim(co.first_name)) and lower(trim(co.first_name)) = lower(trim(p.business))
          where p.id = ${personId} and trim(coalesce(p.business, '')) <> '' and trim(p.last_name) <> ''
          order by co.created_at limit 1`);
        return (r.rows[0] as { id: string; name: string } | undefined) ?? null;
      }));

    // A complete copy of the user's contacts, for "Download a copy".
    provide('contacts.export', async (userId: string, arg: { ip?: string }) =>
      asUser(pool(), userId, async (tx) => {
        const data: Part = {
          contact: await dump(tx, sql`contacts.contact`), badge: await dump(tx, sql`contacts.badge`),
          referral_terms: await dump(tx, sql`contacts.referral_terms`), relationship: await dump(tx, sql`contacts.relationship`),
          note: await dump(tx, sql`contacts.note`), method: await dump(tx, sql`contacts.method`), fact_find: [], image: [],
        };
        // Fact Finds are decrypted into the file: it is the user's own copy.
        for (const f of (await tx.execute(sql`select contact_id, ciphertext, iv, tag, wrapped_key as "wrappedKey" from contacts.fact_find`)).rows as any[])
          data.fact_find.push({ contact_id: f.contact_id, html: await open(f, bindFactFind(f.contact_id)) });
        // So are pasted images (as base64), keeping their ids so the notes that show them still do.
        for (const i of (await tx.execute(sql`select id, contact_id, mime, ciphertext, iv, tag, wrapped_key as "wrappedKey" from contacts.image`)).rows as any[])
          data.image.push({ id: i.id, contact_id: i.contact_id, mime: i.mime, data: await open(i, bindImage(i.id)) });
        await audit(tx, { userId, module: 'contacts', action: 'export', detail: { contacts: data.contact.length }, ip: arg.ip });
        return data;
      }));

    // PREVIEW ONLY: replace the user's contacts with those in a downloaded copy.
    // Returns old id -> new id, so the pipeline can point its records at the right people.
    if (isDev) provide('contacts.restore', async (userId: string, arg: { data: Part; ip?: string }) =>
      asUser(pool(), userId, async (tx) => {
        await tx.execute(sql`delete from contacts.contact`);
        const d = arg.data;
        const ids = remap((d.contact ?? []).map((c) => c.id));
        const to = (v: unknown) => ids.get(String(v));
        await load(tx, 'contacts', 'contact', (d.contact ?? []).filter((c) => to(c.id)).map((c) => ({ ...c, id: to(c.id), owner_id: userId })));
        await load(tx, 'contacts', 'badge', (d.badge ?? []).filter((b) => to(b.contact_id)).map((b) => ({ ...b, contact_id: to(b.contact_id) })));
        await load(tx, 'contacts', 'referral_terms', (d.referral_terms ?? []).filter((t) => to(t.contact_id)).map((t) => ({ ...t, contact_id: to(t.contact_id) })));
        // Links one at a time: an older copy may hold the same link twice, and the database now keeps only one.
        for (const r of (d.relationship ?? []).filter((x) => to(x.from_id) && to(x.to_id)))
          await tx.execute(sql`insert into contacts.relationship (from_id, to_id, label, created_at) values (${to(r.from_id)!}, ${to(r.to_id)!}, ${String(r.label)}, ${r.created_at ?? new Date().toISOString()}) on conflict do nothing`);
        await load(tx, 'contacts', 'method', (d.method ?? []).filter((m) => to(m.contact_id)).map((m) => ({ ...m, contact_id: to(m.contact_id) })), ['id']);
        await load(tx, 'contacts', 'note', (d.note ?? []).filter((n) => to(n.contact_id)).map((n) => ({ ...n, contact_id: to(n.contact_id), by_user: userId })), ['id']);
        for (const f of d.fact_find ?? []) {
          const id = to(f.contact_id);
          if (!id || typeof f.html !== 'string') continue;
          const s = await seal(cleanStored(f.html), bindFactFind(id));            // cleaned and encrypted again, for the new contact
          await tx.execute(sql`insert into contacts.fact_find (contact_id, ciphertext, iv, tag, key_id, wrapped_key) values (${id}, ${s.ciphertext}, ${s.iv}, ${s.tag}, ${s.keyId}, ${s.wrappedKey})`);
        }
        for (const i of d.image ?? []) {
          const cid = to(i.contact_id), bytes = typeof i.data === 'string' ? Buffer.from(i.data, 'base64') : null;
          if (!cid || !bytes?.length || bytes.length > 3 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(String(i.mime)) || !/^[0-9a-f-]{36}$/.test(String(i.id))) continue;
          const s = await seal(bytes.toString('base64'), bindImage(String(i.id)));     // encrypted again
          await tx.execute(sql`insert into contacts.image (id, contact_id, mime, bytes, ciphertext, iv, tag, key_id, wrapped_key)
            values (${String(i.id)}, ${cid}, ${String(i.mime)}, ${bytes.length}, ${s.ciphertext}, ${s.iv}, ${s.tag}, ${s.keyId}, ${s.wrappedKey}) on conflict (id) do nothing`);
        }
        await audit(tx, { userId, module: 'contacts', action: 'restore', detail: { contacts: ids.size }, ip: arg.ip });
        return Object.fromEntries(ids);
      }));

    // Published lookup: referrers' fee terms by id (used by Reports to work out fees owed).
    provide('contacts.referralTerms', async (userId: string, ids: string[]) => {
      if (!ids.length) return {};
      return asUser(pool(), userId, async (tx) => {
        const r = await tx.execute(sql`select contact_id, fee_type, rate_pct, amount from contacts.referral_terms where contact_id in ${ids}`);
        return Object.fromEntries((r.rows as any[]).map((t) => [t.contact_id, { fee_type: t.fee_type, rate_pct: t.rate_pct, amount: t.amount }]));
      });
    });

    // Published lookup: find people by name, business, email or phone number.
    provide('contacts.search', async (userId: string, arg: { q: string; limit?: number; badge?: string }) => {
      const q = literal(arg.q.trim());
      const digits = arg.q.replace(/\D/g, '');
      const phone = digits.length >= 4 ? digits : null;
      return asUser(pool(), userId, async (tx) => (await tx.execute(sql`
        select c.id, trim(c.first_name || ' ' || c.last_name) as name, c.business, c.category, c.mobile, c.email,
               coalesce((select array_agg(b.badge order by b.badge) from contacts.badge b where b.contact_id = c.id), '{}') as badges
        from contacts.contact c
        where ((c.first_name || ' ' || c.last_name) ilike '%' || ${q} || '%' or c.business ilike '%' || ${q} || '%' or c.email ilike '%' || ${q} || '%'
               or (${phone}::text is not null and regexp_replace(coalesce(c.mobile, '') || ' ' || coalesce(c.phone, ''), '[^0-9]', '', 'g') like '%' || ${phone} || '%')
               or exists (select 1 from contacts.method x where x.contact_id = c.id and (x.value ilike '%' || ${q} || '%'
                 or (${phone}::text is not null and x.kind = 'phone' and regexp_replace(x.value, '[^0-9]', '', 'g') like '%' || ${phone} || '%'))))
          and (${arg.badge ?? null}::text is null or exists (select 1 from contacts.badge b where b.contact_id = c.id and b.badge = ${arg.badge ?? null}))
        order by ((c.first_name || ' ' || c.last_name) ilike ${q} || '%') desc, (c.last_name ilike ${q} || '%') desc, lower(c.first_name), lower(c.last_name)
        limit ${Math.min(arg.limit ?? 8, 20)}`)).rows);
    });

    // Published action: the person behind a new lead. Uses the contact given,
    // or adds a new one. Returns null if the contact given isn't the user's.
    provide('contacts.ensurePerson', async (userId: string, arg: { contactId?: string; firstName?: string; lastName?: string; mobile?: string; email?: string; badge: string }) =>
      asUser(pool(), userId, async (tx) => {
        let id = arg.contactId ?? null;
        if (id) {
          if (!(await tx.execute(sql`select 1 from contacts.contact where id = ${id}`)).rows.length) return null;
        } else {
          const r = await tx.execute(sql`insert into contacts.contact (owner_id, first_name, last_name, mobile, email)
            values (${userId}, ${arg.firstName ?? ''}, ${arg.lastName ?? ''}, ${arg.mobile ?? null}, ${arg.email ?? null}) returning id`);
          id = (r.rows[0] as { id: string }).id;
          await audit(tx, { userId, module: 'contacts', action: 'create', entity: 'contact', entityId: id });
        }
        await setBadge(tx, id, arg.badge);
        return { id, created: !arg.contactId };
      }));

    app.get('/api/contacts', { preHandler: requireUser }, async (req) => {
      const q = z.object({ badge: z.enum(BADGES).optional(), search: z.string().max(80).optional() }).parse(req.query);
      return asUser(pool(), req.user!.id, async (tx) => {
        const r = await tx.execute(sql`
          select c.id, c.first_name, c.last_name, c.mobile, c.email, c.business, c.category, c.location, c.suburb, c.state,
                 c.email_consent, coalesce(array_agg(b.badge order by b.badge) filter (where b.badge is not null), '{}') as badges
          from contacts.contact c left join contacts.badge b on b.contact_id = c.id
          where (${q.search ?? null}::text is null or (c.first_name || ' ' || c.last_name || ' ' || coalesce(c.business,'')) ilike '%' || ${q.search ?? null} || '%')
          group by c.id
          having (${q.badge ?? null}::text is null or ${q.badge ?? null} = any(array_agg(b.badge)))
          order by lower(c.last_name), lower(c.first_name)
          limit 500`);
        return r.rows;
      });
    });

    // How many people sit under each filter on the Contacts page (Everyone + each badge).
    app.get('/api/contacts/counts', { preHandler: requireUser }, async (req) =>
      asUser(pool(), req.user!.id, async (tx) => {
        const total = (await tx.execute(sql`select count(*)::int as n from contacts.contact`)).rows[0] as { n: number };
        const r = await tx.execute(sql`select b.badge, count(distinct b.contact_id)::int as n from contacts.badge b join contacts.contact c on c.id = b.contact_id group by b.badge`);
        return { total: total.n, badges: Object.fromEntries((r.rows as { badge: string; n: number }[]).map((x) => [x.badge, x.n])) };
      }));

    app.post('/api/contacts', { preHandler: requireUser }, async (req, reply) => {
      const b = NewContact.parse(req.body);
      const uid = req.user!.id;
      if (!b.confirmNew) {
        const matches = await asUser(pool(), uid, (tx) => findMatches(tx, b));
        if (matches.length) return reply.code(409).send({ error: 'possible_duplicate', matches });
      }
      const id = await asUser(pool(), uid, async (tx) => {
        const r = await tx.execute(sql`
          insert into contacts.contact (owner_id, first_name, last_name, mobile, email, business, category, industry, position, business_type, website, city, email_consent, consent_at, consent_source)
          values (${uid}, ${b.firstName}, ${b.lastName}, ${b.mobile ?? null}, ${b.email ?? null}, ${b.business ?? null}, ${b.category ?? null},
                  ${b.industry || null}, ${b.position || null}, ${b.businessType || null}, ${b.website || null}, ${b.city || null},
                  ${b.emailConsent}, ${b.emailConsent ? sql`now()` : null}, ${b.consentSource ?? null})
          returning id`);
        const cid = (r.rows[0] as { id: string }).id;
        for (const badge of b.badges) await tx.execute(sql`insert into contacts.badge (contact_id, badge) values (${cid}, ${badge})`);
        await audit(tx, { userId: uid, module: 'contacts', action: 'create', entity: 'contact', entityId: cid, ip: req.ip });
        return cid;
      });
      await emit({ type: 'contacts.created', userId: uid, contactId: id }, req.log);
      return reply.code(201).send({ id });
    });
  },
};
