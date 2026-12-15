import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { okDob } from './dob.js';
import { config } from '../../config.js';
import { asUser, poolFor, sql, type Tx } from '../../core/db.js';
import { audit } from '../../core/audit.js';
import { requireUser } from '../../core/auth.js';
import { joinContactNotes } from '../../core/sanitize.js';
import { call, provide } from '../../core/services.js';
import { COLUMN, text } from './detail.js';
import { mergeFactFind } from './factfind.js';

// Details chosen in the merge box: which value to keep for each field.
const MergeSet = z.object({
  firstName: z.string().trim().min(1).max(80), lastName: z.string().trim().max(80),
  mobile: text(30), phone: text(30),
  email: z.union([z.literal('').transform(() => null), z.string().trim().email().max(200)]).nullable(),
  business: text(120), category: text(80), industry: text(80), suburb: text(80), state: text(40), status: text(80),
  birthday: z.union([z.literal('').transform(() => null), z.string().refine(okDob, 'not a real birthday')]).nullable(),
}).partial().strict();

// Catching duplicate people.
//
// Two contacts are a likely match when they share:
//   - the same full name (case and spacing ignored), unless both have mobiles and they differ, or
//   - the same mobile (compared on its last 9 digits, so 0412… and +61 412… match), or
//   - the same email (case ignored).
// New people can't be created over a likely match unless the user confirms
// they're someone new (the API answers 409 with the matches). Existing
// duplicates can be merged: one contact keeps everything from both.
const pool = () => poolFor('contacts', config.DATABASE_URL_CONTACTS);
const Uuid = z.string().uuid();

export type Match = { id: string; name: string; business: string | null; badges: string[]; why: ('name' | 'mobile' | 'email')[] };
export type Person = { firstName?: string; lastName?: string; mobile?: string | null; email?: string | null };

const nameKey = (first = '', last = '') => `${first} ${last}`.toLowerCase().replace(/\s+/g, ' ').trim();
const mobileKey = (m?: string | null) => { const d = (m ?? '').replace(/\D/g, ''); return d.length >= 9 ? d.slice(-9) : ''; };
const emailKey = (e?: string | null) => (e ?? '').trim().toLowerCase();

export async function findMatches(tx: Tx, p: Person, exclude?: string): Promise<Match[]> {
  const n = nameKey(p.firstName, p.lastName), m = mobileKey(p.mobile), e = emailKey(p.email);
  if (!n && !m && !e) return [];
  const r = await tx.execute(sql`
    select c.id, trim(c.first_name || ' ' || c.last_name) as name, c.business,
      coalesce((select array_agg(b.badge order by b.badge) from contacts.badge b where b.contact_id = c.id), '{}') as badges,
      (${n} <> '' and regexp_replace(lower(trim(c.first_name || ' ' || c.last_name)), '\\s+', ' ', 'g') = ${n}
        and not (${m} <> '' and length(right(regexp_replace(coalesce(c.mobile, ''), '\\D', '', 'g'), 9)) = 9 and right(regexp_replace(coalesce(c.mobile, ''), '\\D', '', 'g'), 9) <> ${m})) as by_name,
      (${m} <> '' and (right(regexp_replace(coalesce(c.mobile, ''), '\\D', '', 'g'), 9) = ${m} or right(regexp_replace(coalesce(c.phone, ''), '\\D', '', 'g'), 9) = ${m} or exists (select 1 from contacts.method x where x.contact_id = c.id and x.kind = 'phone' and right(regexp_replace(x.value, '\\D', '', 'g'), 9) = ${m}))) as by_mobile,
      (${e} <> '' and (lower(trim(coalesce(c.email, ''))) = ${e} or exists (select 1 from contacts.method x where x.contact_id = c.id and x.kind = 'email' and lower(trim(x.value)) = ${e}))) as by_email
    from contacts.contact c
    where (${exclude ?? null}::uuid is null or c.id <> ${exclude ?? null}::uuid)
      and ((${n} <> '' and regexp_replace(lower(trim(c.first_name || ' ' || c.last_name)), '\\s+', ' ', 'g') = ${n}
             and not (${m} <> '' and length(right(regexp_replace(coalesce(c.mobile, ''), '\\D', '', 'g'), 9)) = 9 and right(regexp_replace(coalesce(c.mobile, ''), '\\D', '', 'g'), 9) <> ${m}))
        or (${m} <> '' and (right(regexp_replace(coalesce(c.mobile, ''), '\\D', '', 'g'), 9) = ${m} or right(regexp_replace(coalesce(c.phone, ''), '\\D', '', 'g'), 9) = ${m} or exists (select 1 from contacts.method x where x.contact_id = c.id and x.kind = 'phone' and right(regexp_replace(x.value, '\\D', '', 'g'), 9) = ${m})))
        or (${e} <> '' and (lower(trim(coalesce(c.email, ''))) = ${e} or exists (select 1 from contacts.method x where x.contact_id = c.id and x.kind = 'email' and lower(trim(x.value)) = ${e}))))
    order by c.created_at limit 5`);
  return (r.rows as any[]).map((x) => ({ id: x.id, name: x.name, business: x.business, badges: x.badges,
    why: [x.by_name && 'name', x.by_mobile && 'mobile', x.by_email && 'email'].filter(Boolean) as Match['why'] }));
}

export async function registerDuplicates(app: FastifyInstance) {
  // For the Lead route in Pipeline: likely matches before a new person is made.
  provide('contacts.matches', async (userId: string, p: Person) => asUser(pool(), userId, (tx) => findMatches(tx, p)));

  // Likely duplicates of one contact (shown on their page).
  app.get('/api/contacts/:id/duplicates', { preHandler: requireUser }, async (req) => {
    const id = Uuid.parse((req.params as any).id);
    return asUser(pool(), req.user!.id, async (tx) => {
      const me = (await tx.execute(sql`select first_name, last_name, mobile, email from contacts.contact where id = ${id}`)).rows[0] as any;
      return me ? findMatches(tx, { firstName: me.first_name, lastName: me.last_name, mobile: me.mobile, email: me.email }, id) : [];
    });
  });

  // Every contact that has a likely duplicate (for the Contacts list filter).
  app.get('/api/contacts/duplicates', { preHandler: requireUser }, async (req) =>
    asUser(pool(), req.user!.id, async (tx) => {
      const r = await tx.execute(sql`
        with k as (
          select id, regexp_replace(lower(trim(first_name || ' ' || last_name)), '\\s+', ' ', 'g') as n,
                 nullif(right(regexp_replace(coalesce(mobile, ''), '\\D', '', 'g'), 9), '') as m,
                 nullif(lower(trim(coalesce(email, ''))), '') as e
          from contacts.contact)
        select distinct a.id from k a join k b on a.id <> b.id
          and ((a.n = b.n and not coalesce(length(a.m) = 9 and length(b.m) = 9 and a.m <> b.m, false))
            or coalesce(length(a.m) = 9 and a.m = b.m, false) or coalesce(a.e = b.e, false))
        union
        select distinct a.id from (
          select id, 'p' as t, right(regexp_replace(coalesce(mobile, ''), '\\D', '', 'g'), 9) as v from contacts.contact
          union all select id, 'p', right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 9) from contacts.contact
          union all select contact_id, 'p', right(regexp_replace(value, '\\D', '', 'g'), 9) from contacts.method where kind = 'phone'
          union all select id, 'e', lower(trim(email)) from contacts.contact where email is not null
          union all select contact_id, 'e', lower(trim(value)) from contacts.method where kind = 'email') a
        join (
          select id, 'p' as t, right(regexp_replace(coalesce(mobile, ''), '\\D', '', 'g'), 9) as v from contacts.contact
          union all select id, 'p', right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 9) from contacts.contact
          union all select contact_id, 'p', right(regexp_replace(value, '\\D', '', 'g'), 9) from contacts.method where kind = 'phone'
          union all select id, 'e', lower(trim(email)) from contacts.contact where email is not null
          union all select contact_id, 'e', lower(trim(value)) from contacts.method where kind = 'email') b
        on a.id <> b.id and a.t = b.t and a.v = b.v and a.v <> '' and (a.t = 'e' or length(a.v) = 9)`);
      return (r.rows as any[]).map((x) => x.id as string);
    }));

  // Merge: `from` is folded into `id`. Its loans, links, badges and referral
  // terms and notes move across; any detail `id` is missing is taken from `from`; then
  // `from` is removed. Logged. Nothing is lost except the duplicate itself.
  app.post('/api/contacts/:id/merge', { preHandler: requireUser }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const { from, set } = z.object({ from: Uuid, set: MergeSet.optional() }).strict().parse(req.body);
    if (from === id) return reply.code(400).send({ error: 'same_contact' });
    const uid = req.user!.id;
    const both = await asUser(pool(), uid, async (tx) =>
      (await tx.execute(sql`select id from contacts.contact where id in (${id}, ${from})`)).rows.length);
    if (both !== 2) return reply.code(404).send({ error: 'not_found' });

    // Loans first (their own module). If that fails, nothing has changed.
    const moved = await call<number | null>('pipeline.reassignContact', uid, { from, to: id }, null);
    if (moved === null) return reply.code(503).send({ error: 'pipeline_unavailable' });

    await asUser(pool(), uid, async (tx) => {
      // Every email and phone either record had, so none is lost (the ones not kept as main become extras).
      const before = (await tx.execute(sql`select email, email_label, mobile, mobile_label, phone, phone_label from contacts.contact where id in (${id}, ${from})`)).rows as any[];
      await tx.execute(sql`update contacts.method set contact_id = ${id} where contact_id = ${from}`);
      await tx.execute(sql`insert into contacts.badge (contact_id, badge) select ${id}, badge from contacts.badge where contact_id = ${from} on conflict do nothing`);
      // Links: point them at the kept contact; drop any that would now link it to itself or repeat one it has.
      await tx.execute(sql`delete from contacts.relationship r where (r.from_id = ${from} and r.to_id = ${id}) or (r.from_id = ${id} and r.to_id = ${from})`);
      // A link the kept contact already has (made either way round: see contacts.link_key) is dropped, not doubled.
      await tx.execute(sql`delete from contacts.relationship r where (r.from_id = ${from} or r.to_id = ${from}) and exists (
        select 1 from contacts.relationship x where (x.from_id = ${id} or x.to_id = ${id})
          and contacts.link_key(x.from_id, x.to_id, x.label) = contacts.link_key(case when r.from_id = ${from} then ${id}::uuid else r.from_id end, case when r.to_id = ${from} then ${id}::uuid else r.to_id end, r.label))`);
      await tx.execute(sql`update contacts.relationship set from_id = ${id} where from_id = ${from}`);
      await tx.execute(sql`update contacts.relationship set to_id = ${id} where to_id = ${from}`);
      await tx.execute(sql`update contacts.note set contact_id = ${id} where contact_id = ${from}`);
      await tx.execute(sql`update contacts.referral_terms set contact_id = ${id} where contact_id = ${from} and not exists (select 1 from contacts.referral_terms where contact_id = ${id})`);
      // Notes from both are kept (as rich text if either one is).
      const nb = (await tx.execute(sql`select id, notes from contacts.contact where id in (${id}, ${from})`)).rows as { id: string; notes: string | null }[];
      const notes = joinContactNotes(nb.find((r) => r.id === id)?.notes ?? null, nb.find((r) => r.id === from)?.notes ?? null);
      // Fill in what the kept contact is missing; notes from both are kept.
      await tx.execute(sql`
        update contacts.contact k set
          mobile = coalesce(nullif(k.mobile, ''), d.mobile), email = coalesce(nullif(k.email, ''), d.email),
          phone = coalesce(nullif(k.phone, ''), d.phone), business = coalesce(nullif(k.business, ''), d.business),
          category = coalesce(nullif(k.category, ''), d.category), location = coalesce(nullif(k.location, ''), d.location),
          suburb = coalesce(nullif(k.suburb, ''), d.suburb), state = coalesce(nullif(k.state, ''), d.state),
          industry = coalesce(nullif(k.industry, ''), d.industry), birthday = coalesce(k.birthday, d.birthday), status = coalesce(nullif(k.status, ''), d.status),
          in_effi = k.in_effi or d.in_effi, effi_url = coalesce(k.effi_url, d.effi_url), effi_email = coalesce(k.effi_email, d.effi_email),
          notes = ${notes},
          email_consent = k.email_consent or d.email_consent,
          consent_at = case when k.email_consent then k.consent_at else d.consent_at end,
          consent_source = case when k.email_consent then k.consent_source else d.consent_source end,
          updated_at = now()
        from contacts.contact d where k.id = ${id} and d.id = ${from}`);
      // Then the values chosen in the merge box, where the person picked them.
      const chosen = Object.entries(set ?? {});
      if (chosen.length) await tx.execute(sql`update contacts.contact set ${sql.join(chosen.map(([k, v]) => sql`${sql.identifier(COLUMN[k])} = ${v}`), sql`, `)} where id = ${id}`);
      const now = (await tx.execute(sql`select email, mobile, phone from contacts.contact where id = ${id}`)).rows[0] as any;
      // Extras that now repeat the main email/phone, or each other, go.
      await tx.execute(sql`delete from contacts.method x where x.contact_id = ${id} and (
          (x.kind = 'email' and lower(trim(x.value)) = lower(trim(coalesce(${now.email}::text, ''))))
          or (x.kind = 'phone' and right(regexp_replace(x.value, '\\D', '', 'g'), 9) in (right(regexp_replace(coalesce(${now.mobile}::text, ''), '\\D', '', 'g'), 9), right(regexp_replace(coalesce(${now.phone}::text, ''), '\\D', '', 'g'), 9)))
          or exists (select 1 from contacts.method y where y.contact_id = x.contact_id and y.kind = x.kind and y.created_at < x.created_at
                     and (case when x.kind = 'email' then lower(trim(y.value)) = lower(trim(x.value)) else right(regexp_replace(y.value, '\\D', '', 'g'), 9) = right(regexp_replace(x.value, '\\D', '', 'g'), 9) end)))`);
      const have = (await tx.execute(sql`select kind, value from contacts.method where contact_id = ${id}`)).rows as any[];
      const digits = (v: string) => v.replace(/\D/g, '').slice(-9);
      const held = (kind: string, v: string) => kind === 'email'
        ? [now.email, ...have.filter((h) => h.kind === 'email').map((h) => h.value)].some((x) => x && x.toLowerCase() === v.toLowerCase())
        : [now.mobile, now.phone, ...have.filter((h) => h.kind === 'phone').map((h) => h.value)].some((x) => x && digits(x) === digits(v));
      const keepAs = async (kind: 'email' | 'phone', v: string | null, label: string | null, fallback: string) => {
        if (!v || held(kind, v)) return;
        await tx.execute(sql`insert into contacts.method (contact_id, kind, label, value) values (${id}, ${kind}, ${label ?? fallback}, ${v})`);
        have.push({ kind, value: v });
      };
      for (const b of before) {
        await keepAs('email', b.email, b.email_label, 'Other');
        await keepAs('phone', b.mobile, b.mobile_label, 'Mobile');
        await keepAs('phone', b.phone, b.phone_label, 'Other');
      }
      await mergeFactFind(tx, from, id);                                      // both Fact Finds kept, as one
      await tx.execute(sql`update contacts.image set contact_id = ${id} where contact_id = ${from}`);   // their pasted images move across too
      await tx.execute(sql`delete from contacts.contact where id = ${from}`);
      await audit(tx, { userId: uid, module: 'contacts', action: 'merge', entity: 'contact', entityId: id, detail: { merged: from, loans: moved, chose: chosen.map(([k]) => k) }, ip: req.ip });
    });
    await call('workshop.reassignContact', uid, { from, to: id }, 0);        // and both Workshop boards
    await call('pipeline.syncStages', uid, [id], false);   // the kept contact's Lead / Deal / Client label, from everything it's now on
    return { ok: true, loans: moved };
  });
}
