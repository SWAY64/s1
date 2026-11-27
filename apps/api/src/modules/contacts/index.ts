import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.js';
import { asUser, poolFor, sql } from '../../core/db.js';
import { audit } from '../../core/audit.js';
import { requireUser } from '../../core/auth.js';
import { emit } from '../../core/events.js';
import { provide } from '../../core/services.js';
import type { S1Module } from '../../core/module.js';
import { registerContactDetail } from './detail.js';
import { registerContactImport } from './import.js';

const pool = () => poolFor('contacts', config.DATABASE_URL_CONTACTS);
const BADGES = ['Lead', 'Deal', 'Client', 'Referrer', 'Service', 'Network'] as const;

const NewContact = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().max(80).default(''),
  mobile: z.string().trim().max(30).optional(),
  email: z.string().trim().email().max(200).optional(),
  business: z.string().trim().max(120).optional(),
  category: z.string().trim().max(80).optional(),
  badges: z.array(z.enum(BADGES)).default([]),
  emailConsent: z.boolean().default(false),
  consentSource: z.string().trim().max(120).optional(),
});

export const contactsModule: S1Module = {
  name: 'contacts',
  schema: 'contacts',
  dbUrl: config.DATABASE_URL_CONTACTS,
  async register(app: FastifyInstance) {
    await registerContactDetail(app);
    await registerContactImport(app);

    // Published lookup: other modules get names by id, nothing else.
    provide('contacts.names', async (userId: string, ids: string[]) => {
      if (!ids.length) return {};
      return asUser(pool(), userId, async (tx) => {
        const r = await tx.execute(sql`select id, first_name, last_name from contacts.contact where id in ${ids}`);
        return Object.fromEntries((r.rows as any[]).map((c) => [c.id, `${c.first_name} ${c.last_name}`.trim()]));
      });
    });

    app.get('/api/contacts', { preHandler: requireUser }, async (req) => {
      const q = z.object({ badge: z.enum(BADGES).optional(), search: z.string().max(80).optional() }).parse(req.query);
      return asUser(pool(), req.user!.id, async (tx) => {
        const r = await tx.execute(sql`
          select c.id, c.first_name, c.last_name, c.mobile, c.email, c.business, c.category, c.location,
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

    app.post('/api/contacts', { preHandler: requireUser }, async (req, reply) => {
      const b = NewContact.parse(req.body);
      const uid = req.user!.id;
      const id = await asUser(pool(), uid, async (tx) => {
        const r = await tx.execute(sql`
          insert into contacts.contact (owner_id, first_name, last_name, mobile, email, business, category, email_consent, consent_at, consent_source)
          values (${uid}, ${b.firstName}, ${b.lastName}, ${b.mobile ?? null}, ${b.email ?? null}, ${b.business ?? null}, ${b.category ?? null},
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
