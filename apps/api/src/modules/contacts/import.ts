import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { config } from '../../config.js';
import { asUser, poolFor, sql, type Tx } from '../../core/db.js';
import { audit } from '../../core/audit.js';
import { requireUser } from '../../core/auth.js';
import { provide } from '../../core/services.js';
import { registerImportKind } from '../../core/inspect.js';
import {
  ImportBody, readSheet, splitName, nameKey, emailKey, mobileKey, tidyPhone, looksLikeEmail, parseBool, cut, Warnings,
  type Field, type ImportResult,
} from '../../core/importing.js';

// Importing people from a spreadsheet tab (Referrers, Services, Network), and
// the lookups the Pipeline import uses to find or add clients by name.
const pool = () => poolFor('contacts', config.DATABASE_URL_CONTACTS);

const KINDS: Record<string, 'Referrer' | 'Service' | 'Network'> = { referrers: 'Referrer', services: 'Service', network: 'Network' };

const FIELDS: Field[] = [
  { key: 'business', label: 'Company', aliases: ['Business', 'Company', 'Agency', 'Business Name', 'Company Name', 'Organisation'] },
  { key: 'firstName', label: 'First name', aliases: ['First', 'Given Name'] },
  { key: 'lastName', label: 'Last name', aliases: ['Surname', 'Last', 'Family Name'] },
  { key: 'fullName', label: 'Full name (one column)', aliases: ['Name', 'Full Name', 'Contact', 'Contact Name'] },
  { key: 'mobile', label: 'Mobile', aliases: ['Mobile Number', 'Mob', 'Cell'] },
  { key: 'phone', label: 'Phone', aliases: ['Phone Number', 'Office', 'Office Phone', 'Landline'] },
  { key: 'email', label: 'Email', aliases: ['Email Address', 'E-mail'] },
  { key: 'suburb', label: 'Suburb', aliases: ['City', 'Town'] },
  { key: 'state', label: 'State', aliases: [] },
  { key: 'location', label: 'Location', aliases: ['Area', 'Region'] },
  { key: 'industry', label: 'Industry', aliases: [] },
  { key: 'category', label: 'Category', aliases: ['Type'] },
  { key: 'status', label: 'Status', aliases: [] },
  { key: 'notes', label: 'Notes', aliases: ['Note', 'Comments'] },
  { key: 'inEffi', label: 'In EFFI', aliases: ['In Effi', 'Effi'] },
  { key: 'refFee', label: 'Referral fee confirmed', aliases: ['Ref. Fee Conf.', 'Ref Fee Conf', 'Ref Fee Confirmed', 'Ref. Fee', 'Referral Fee'] },
];

type Known = { id: string; name: string; business: string };

// Everyone the user already has, indexed three ways for spotting the same person.
async function loadKnown(tx: Tx) {
  const r = await tx.execute(sql`select id, first_name, last_name, email, mobile, phone, business from contacts.contact order by created_at, id`);
  const byEmail = new Map<string, string>();
  const byMobile = new Map<string, string>();
  const byName = new Map<string, Known[]>();
  const byBusiness = new Map<string, Known[]>();
  const add = (c: { id: string; first: string; last: string; email?: string | null; mobile?: string | null; phone?: string | null; business?: string | null }) => {
    const k: Known = { id: c.id, name: nameKey(`${c.first} ${c.last}`), business: nameKey(c.business ?? '') };
    if (c.email && !byEmail.has(emailKey(c.email))) byEmail.set(emailKey(c.email), c.id);
    for (const p of [c.mobile, c.phone]) { const m = p ? mobileKey(p) : null; if (m && !byMobile.has(m)) byMobile.set(m, c.id); }
    if (k.name) byName.set(k.name, [...(byName.get(k.name) ?? []), k]);
    if (k.business) byBusiness.set(k.business, [...(byBusiness.get(k.business) ?? []), k]);
  };
  for (const c of r.rows as any[]) add({ id: c.id, first: c.first_name, last: c.last_name, email: c.email, mobile: c.mobile, phone: c.phone, business: c.business });
  return { byEmail, byMobile, byName, byBusiness, add };
}

// A person can be a Lead, then a Deal, then a Client: they hold the furthest one only.
const STAGE = ['Lead', 'Deal', 'Client'];
// The partner ladder: Target Partner → Referral Partner (paid) → JV Partner (one at most). Business (shown as Industry)
// is a Contact Type chip beside it, like Personal, Network and Service.
export const PARTNER = ['Target', 'Referrer', 'JV'];
// Both ladders only move up here: a Client isn't made a Lead again, a JV partner isn't made a Referral Partner.
export async function setBadge(tx: Tx, id: string, badge: string) {
  for (const ladder of [STAGE, PARTNER]) {
    const at = ladder.indexOf(badge);
    if (at < 0) continue;
    const have = (await tx.execute(sql`select badge from contacts.badge where contact_id = ${id}`)).rows.map((b: any) => ladder.indexOf(b.badge));
    if (have.some((h) => h > at)) return;
    for (const lower of ladder.slice(0, at)) await tx.execute(sql`delete from contacts.badge where contact_id = ${id} and badge = ${lower}`);
  }
  await tx.execute(sql`insert into contacts.badge (contact_id, badge) values (${id}, ${badge}) on conflict do nothing`);
}

export async function registerContactImport(app: FastifyInstance) {
  const about = (key: string, label: string, order: number, words: string[], signature: string[]) =>
    registerImportKind({ key, label, to: 'contacts', order, words, fields: FIELDS, signature });
  about('referrers', 'Referrers', 1, ['Referrer', 'Referral Partner', 'Referral Partners', 'Partner', 'Partners'], ['refFee', 'suburb', 'state', 'inEffi']);
  about('services', 'Services', 2, ['Service', 'Service Provider', 'Service Providers', 'Supplier', 'Suppliers'], ['location']);
  about('network', 'Network', 3, ['Networking', 'Networks', 'Contact', 'Contacts'], []);

  // Used by the Pipeline import: find each client by name, adding the ones
  // who aren't there yet (unless this is only a preview).
  provide('contacts.resolveClients', async (userId: string, arg: { people: { name: string; badge: string }[]; create: boolean; batch: string | null }) =>
    asUser(pool(), userId, async (tx) => {
      const known = await loadKnown(tx);
      const out: Record<string, { id: string | null; created: boolean }> = {};
      let created = 0;
      for (const p of arg.people) {
        const key = nameKey(p.name);
        if (!key || out[p.name]) continue;
        const hit = known.byName.get(key)?.[0];
        if (hit) {
          if (arg.create) await setBadge(tx, hit.id, p.badge);
          out[p.name] = { id: hit.id, created: false };
        } else if (!arg.create) {
          out[p.name] = { id: null, created: false };
        } else {
          const n = splitName(p.name);
          const r = await tx.execute(sql`insert into contacts.contact (owner_id, first_name, last_name, import_batch)
            values (${userId}, ${n.first.slice(0, 80)}, ${n.last.slice(0, 80)}, ${arg.batch}) returning id`);
          const id = (r.rows[0] as { id: string }).id;
          await setBadge(tx, id, p.badge);
          known.add({ id, first: n.first, last: n.last });
          out[p.name] = { id, created: true };
          created++;
        }
      }
      if (arg.create) await audit(tx, { userId, module: 'contacts', action: 'import_clients', detail: { batch: arg.batch, created, matched: Object.keys(out).length - created } });
      return out;
    }));

  // Used by the Pipeline import: who is this referrer? Matches a person's name
  // or a business name, and only answers when exactly one contact fits.
  provide('contacts.matchPeople', async (userId: string, names: string[]) =>
    asUser(pool(), userId, async (tx) => {
      const known = await loadKnown(tx);
      const out: Record<string, string | null> = {};
      for (const name of names) {
        const key = nameKey(name);
        const hits = new Set([...(known.byName.get(key) ?? []), ...(known.byBusiness.get(key) ?? [])].map((k) => k.id));
        out[name] = hits.size === 1 ? [...hits][0] : null;
      }
      return out;
    }));

  // Used by the Pipeline import: record "Referred by" links between contacts.
  // Anyone picked as the referrer on a loan becomes a Referrer.
  // Lead / Deal / Client, as worked out by Pipeline from the opportunities each person is on (null: none).
  provide('contacts.setStages', async (userId: string, stages: Record<string, string | null>) =>
    asUser(pool(), userId, async (tx) => {
      for (const [id, s] of Object.entries(stages)) {
        await tx.execute(sql`delete from contacts.badge where contact_id = ${id} and badge in ('Lead', 'Deal', 'Client') and badge is distinct from ${s}`);
        if (s && STAGE.includes(s)) await tx.execute(sql`insert into contacts.badge (contact_id, badge) select ${id}, ${s} where exists (select 1 from contacts.contact where id = ${id}) on conflict do nothing`);
      }
      return true;
    }));
  // Everyone holding a Lead / Deal / Client label (so a label with no opportunity behind it can be taken off).
  provide('contacts.stageHolders', async (userId: string) =>
    asUser(pool(), userId, async (tx) => ((await tx.execute(sql`select distinct contact_id from contacts.badge where badge in ('Lead', 'Deal', 'Client')`)).rows as { contact_id: string }[]).map((r) => r.contact_id)));

  provide('contacts.markReferrer', async (userId: string, id: string) =>
    asUser(pool(), userId, async (tx) => { await setBadge(tx, id, 'Referrer'); return true; }));

  provide('contacts.link', async (userId: string, links: { from: string; to: string; label: string }[]) =>
    asUser(pool(), userId, async (tx) => {
      for (const l of links) {
        if (l.from === l.to) continue;
        await tx.execute(sql`insert into contacts.relationship (from_id, to_id, label)
          select ${l.from}, ${l.to}, ${l.label}
          where exists (select 1 from contacts.contact where id = ${l.from}) and exists (select 1 from contacts.contact where id = ${l.to})
          on conflict do nothing`);
      }
      return true;
    }));

  app.post('/api/contacts/import', { preHandler: requireUser, bodyLimit: 5 * 1024 * 1024 }, async (req): Promise<ImportResult> => {
    const b = ImportBody.parse(req.body);
    const badge = KINDS[b.kind];
    if (!badge) throw Object.assign(new Error('unknown_kind'), { statusCode: 400 });
    const uid = req.user!.id;
    const sheet = readSheet(b.csv, FIELDS, b.mapping);
    const has = (k: string) => sheet.mapping.includes(k);
    const base = {
      dryRun: b.dryRun, batch: null as string | null, headings: sheet.headings, samples: sheet.samples, headerLine: sheet.headerLine,
      fields: FIELDS.map(({ key, label }) => ({ key, label })), mapping: sheet.mapping,
    };
    if (!has('firstName') && !has('fullName') && !has('business')) {
      if (!b.dryRun) throw Object.assign(new Error('name_column_missing'), { statusCode: 400 });
      return { ...base, problem: 'Choose which column holds the name (or the business).', totals: [], warnings: [], warningsTotal: 0, rows: [] };
    }

    const batch = b.dryRun ? null : randomUUID();
    const warn = new Warnings();
    const rows: ImportResult['rows'] = [];
    let added = 0, matched = 0, skipped = 0;

    await asUser(pool(), uid, async (tx) => {
      const known = await loadKnown(tx);
      for (const { line, v } of sheet.rows) {
        const business = cut(v.business, 120);
        let first = cut(v.firstName, 80) ?? '';
        let last = cut(v.lastName, 80) ?? '';
        if (!first && !last && v.fullName) { const n = splitName(v.fullName); first = n.first.slice(0, 80); last = n.last.slice(0, 80); }
        if (!first && last) { first = last; last = ''; }
        if (!first && business) first = business.slice(0, 80);   // a business with no named person
        if (!first) { skipped++; warn.add(line, 'No name or business, so this row is left out.'); continue; }

        let email = v.email ? emailKey(v.email) : null;
        if (email && !looksLikeEmail(email)) { warn.add(line, 'The email doesn’t look right, so it is left blank.'); email = null; }
        const mobile = v.mobile ? tidyPhone(v.mobile).slice(0, 30) : null;
        const phone = v.phone ? tidyPhone(v.phone).slice(0, 30) : null;
        const inEffi = v.inEffi ? parseBool(v.inEffi) === true : false;
        const refFee = v.refFee ? parseBool(v.refFee) : null;   // true / false, or null when it's free text
        const refFeeText = v.refFee && refFee === null ? cut(v.refFee, 200) : null;

        // The same person? Email first, then mobile, then name (at the same business, if both have one).
        const nk = nameKey(`${first} ${last}`);
        const bk = nameKey(business ?? '');
        const mk = mobile ? mobileKey(mobile) : phone ? mobileKey(phone) : null;
        const id = (email && known.byEmail.get(email)) || (mk && known.byMobile.get(mk))
          || known.byName.get(nk)?.find((k) => !k.business || !bk || k.business === bk)?.id || null;

        let cid = id;
        const display = `${first} ${last}`.trim();
        const where = business && business !== display ? business : '';
        if (id) {
          matched++;
          if (rows.length < 12) rows.push({ line, name: display, action: 'Already in S1', detail: where });
          if (b.dryRun) continue;
          // Fill in blanks only: nothing already in S1 is overwritten.
          await tx.execute(sql`update contacts.contact set
              last_name = case when last_name = '' then ${last} else last_name end,
              mobile = coalesce(mobile, ${mobile}), phone = coalesce(phone, ${phone}), email = coalesce(email, ${email}),
              business = coalesce(business, ${business}), category = coalesce(category, ${cut(v.category, 80)}),
              location = coalesce(location, ${cut(v.location, 120)}), suburb = coalesce(suburb, ${cut(v.suburb, 80)}),
              state = coalesce(state, ${cut(v.state, 40)}), industry = coalesce(industry, ${cut(v.industry, 80)}),
              status = coalesce(status, ${cut(v.status, 80)}), notes = coalesce(notes, ${cut(v.notes, 4000)}),
              in_effi = in_effi or ${inEffi}, updated_at = now()
            where id = ${id}`);
          await setBadge(tx, id, badge);
        } else {
          added++;
          if (rows.length < 12) rows.push({ line, name: display, action: 'New', detail: where });
          let newId: string = `preview-${line}`;
          if (!b.dryRun) {
            const r = await tx.execute(sql`
              insert into contacts.contact (owner_id, first_name, last_name, mobile, phone, email, business, category, location, suburb, state, industry, status, notes, in_effi, import_batch)
              values (${uid}, ${first}, ${last}, ${mobile}, ${phone}, ${email}, ${business}, ${cut(v.category, 80)}, ${cut(v.location, 120)}, ${cut(v.suburb, 80)},
                      ${cut(v.state, 40)}, ${cut(v.industry, 80)}, ${cut(v.status, 80)}, ${cut(v.notes, 4000)}, ${inEffi}, ${batch})
              returning id`);
            newId = (r.rows[0] as { id: string }).id;
            await setBadge(tx, newId, badge);
          }
          cid = newId;
          known.add({ id: newId, first, last, email, mobile, phone, business });
        }
        // Referral fee: S1 records that it's agreed (or what the sheet says). Never bank details.
        if (!b.dryRun && badge === 'Referrer' && (refFee === true || refFeeText)) {
          await tx.execute(sql`insert into contacts.referral_terms (contact_id, fee_type, agreement, notes)
            values (${cid}, 'tbc', ${refFee === true}, ${refFeeText}) on conflict (contact_id) do nothing`);
        }
      }
      if (!b.dryRun) await audit(tx, { userId: uid, module: 'contacts', action: 'import', detail: { kind: b.kind, batch, added, matched, skipped }, ip: req.ip });
    });

    return {
      ...base, batch,
      totals: [
        { label: b.dryRun ? 'New contacts to add' : 'New contacts added', n: added, tone: 'good' },
        { label: 'Already in S1 (blanks filled in)', n: matched, tone: 'plain' },
        { label: 'Rows left out', n: skipped, tone: skipped ? 'warn' : 'plain' },
      ],
      warnings: warn.list, warningsTotal: warn.total, rows,
    };
  });
}
