import { config } from '../../config.js';
import { asUser, poolFor, sql } from '../../core/db.js';
import { call } from '../../core/services.js';

const pool = () => poolFor('pipeline', config.DATABASE_URL_PIPELINE);

// Source follows the referrer: when an opportunity's Referrer works at a company that has its own record, the Source
// links that company (Source = the company, Referrer = the person there; counted once). Only when the Source isn't
// already linked and is empty, "Referral" or that company's name typed in; a different typed Source is left alone.
// No company record: nothing changes and the Source stays as text.
export async function linkReferrerCompany(userId: string, recordId: string): Promise<boolean> {
  const r = await asUser(pool(), userId, async (tx) =>
    (await tx.execute(sql`select referrer_contact_id, source, source_company_id from pipeline.record where id = ${recordId}`)).rows[0] as
      { referrer_contact_id: string | null; source: string | null; source_company_id: string | null } | undefined);
  if (!r?.referrer_contact_id || r.source_company_id) return false;
  const co = await call<{ id: string; name: string } | null>('contacts.companyOf', userId, r.referrer_contact_id, null);
  if (!co) return false;
  const src = (r.source ?? '').trim().toLowerCase();
  if (src && src !== 'referral' && src !== co.name.trim().toLowerCase()) return false;
  await asUser(pool(), userId, (tx) => tx.execute(sql`update pipeline.record set source_company_id = ${co.id}, source = ${co.name}, updated_at = now()
    where id = ${recordId} and source_company_id is null`));
  return true;
}
