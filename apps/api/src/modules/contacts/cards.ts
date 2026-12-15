import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.js';
import { asUser, poolFor, sql } from '../../core/db.js';
import { audit } from '../../core/audit.js';
import { requireUser } from '../../core/auth.js';

// Contact card settings ("Edit properties"): which properties the Details
// card shows, in what order, and whether empty ones are hidden. Saved to the
// account, so every contact's card (on any device) follows them.
const pool = () => poolFor('contacts', config.DATABASE_URL_CONTACTS);
export const PROPS = ['mobile', 'phone', 'email', 'business', 'category', 'industry', 'position', 'businessType', 'website', 'city', 'type', 'tags', 'suburb', 'state', 'status', 'birthday', 'consent', 'effi', 'fee', 'effiEmail'] as const;
const Prop = z.enum(PROPS);
const unique = (a: string[]) => new Set(a).size === a.length;
const Details = z.object({
  order: z.array(Prop).max(PROPS.length).refine(unique, 'repeated property'),
  hidden: z.array(Prop).max(PROPS.length).refine(unique, 'repeated property'),
  hideEmpty: z.boolean(),
}).strict();
// The cards down the side of a contact's page (not company pages), in order.
export const SIDE = ['loans', 'refs', 'company', 'links'] as const;
const Side = z.object({ order: z.array(z.enum(SIDE)).max(SIDE.length).refine(unique, 'repeated card') }).strict();
// Details settings can differ by contact type ("details-referrer" and so on); plain "details" is the card from
// before types, which a type with no settings of its own starts from.
// (prospect, active, past: clients, by how far their opportunities have got.)
export const TYPES = ['contact', 'prospect', 'active', 'past', 'personal', 'business', 'target', 'referrer', 'jv', 'network', 'service', 'company'] as const;   // same list as the web's Details types (personal was missing: its eye and cog couldn't save, Sam 15 Dec)
const Key = z.enum(['details', 'side', ...TYPES.map((t) => `details-${t}` as const)]);
const schemaFor = (key: string) => (key === 'side' ? Side : Details);

export async function registerCardSettings(app: FastifyInstance) {
  app.get('/api/contacts/card-settings', { preHandler: requireUser }, async (req) =>
    asUser(pool(), req.user!.id, async (tx) => {
      const r = await tx.execute(sql`select key, settings from contacts.card_settings`);
      return Object.fromEntries((r.rows as any[]).map((x) => [x.key, x.settings]));
    }));

  app.put('/api/contacts/card-settings/:key', { preHandler: requireUser, bodyLimit: 4 * 1024 }, async (req) => {
    const key = Key.parse((req.params as any).key);
    const settings = (schemaFor(key) as z.ZodTypeAny).parse(req.body);
    const uid = req.user!.id;
    await asUser(pool(), uid, async (tx) => {
      await tx.execute(sql`
        insert into contacts.card_settings (owner_id, key, settings) values (${uid}, ${key}, ${JSON.stringify(settings)}::jsonb)
        on conflict (owner_id, key) do update set settings = excluded.settings, updated_at = now()`);
      await audit(tx, { userId: uid, module: 'contacts', action: 'card_settings', detail: { key }, ip: req.ip });
    });
    return { ok: true };
  });

  // Back to the standard card.
  app.delete('/api/contacts/card-settings/:key', { preHandler: requireUser }, async (req) => {
    const key = Key.parse((req.params as any).key);
    await asUser(pool(), req.user!.id, (tx) => tx.execute(sql`delete from contacts.card_settings where key = ${key}`));
    return { ok: true };
  });
}
