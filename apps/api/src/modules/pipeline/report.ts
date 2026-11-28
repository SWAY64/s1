import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.js';
import { asUser, poolFor, sql } from '../../core/db.js';
import { requireUser } from '../../core/auth.js';
import { call } from '../../core/services.js';

// Reports: the month-by-month numbers Sam kept in his sheet, for one
// financial year (July to June).
//
// How each number is counted:
//   Leads        records by the date they were received
//   Deals        records by the date they first moved past Leads
//   Lodgements   records by lodgement date, with their loan amounts
//   Settlements  records by settlement date, with their loan amounts
// Everything is read through the signed-in user's own rows only.
const pool = () => poolFor('pipeline', config.DATABASE_URL_PIPELINE);
const ZONE = 'Australia/Brisbane';                       // "today" and month boundaries follow Sam's clock
const pad = (n: number) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d = 1) => `${y}-${pad(m)}-${pad(d)}`;
const todayHere = () => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(new Date());   // yyyy-mm-dd
const fyOf = (date: string) => { const [y, m] = date.split('-').map(Number); return m >= 7 ? y : y - 1; };
const METRICS = ['leads', 'deals', 'lodgements', 'settlements'] as const;

export async function registerReportRoutes(app: FastifyInstance) {
  app.get('/api/pipeline/report', { preHandler: requireUser }, async (req) => {
    const today = todayHere();
    const q = z.object({ fy: z.coerce.number().int().min(2000).max(2100).optional() }).parse(req.query);
    const fy = q.fy ?? fyOf(today);
    const start = iso(fy, 7), end = iso(fy + 1, 7);
    const months = Array.from({ length: 12 }, (_, i) => iso(fy + (i < 6 ? 0 : 1), ((i + 6) % 12) + 1).slice(0, 7));
    const uid = req.user!.id;

    const data = await asUser(pool(), uid, async (tx) => {
      const byMonth = async (query: ReturnType<typeof sql>) => {
        const n = Array(12).fill(0), v = Array(12).fill(0);
        for (const r of (await tx.execute(query)).rows as { m: string; n: number; v: string | null }[]) { const i = months.indexOf(r.m); if (i >= 0) { n[i] = r.n; v[i] = Number(r.v ?? 0); } }
        return { n, v };
      };
      const leads = await byMonth(sql`select to_char(received_on, 'YYYY-MM') as m, count(*)::int as n, null as v from pipeline.record
        where received_on >= ${start}::date and received_on < ${end}::date group by 1`);
      // The day a record first went past Leads (into Deals, or straight to a later group).
      const deals = await byMonth(sql`select to_char(d, 'YYYY-MM') as m, count(*)::int as n, null as v from (
          select min((s.at at time zone ${ZONE})::date) as d from pipeline.status_change s where s.to_grp <> 'Lead' group by s.record_id) x
        where d >= ${start}::date and d < ${end}::date group by 1`);
      const lodged = await byMonth(sql`select to_char(lodged_on, 'YYYY-MM') as m, count(*)::int as n, coalesce(sum(value), 0) as v from pipeline.record
        where lodged_on >= ${start}::date and lodged_on < ${end}::date group by 1`);
      const settled = await byMonth(sql`select to_char(settled_on, 'YYYY-MM') as m, count(*)::int as n, coalesce(sum(value), 0) as v from pipeline.record
        where settled_on >= ${start}::date and settled_on < ${end}::date group by 1`);

      // Referrers: who sent leads this year, and what settled.
      const refs = (await tx.execute(sql`
        select referrer_contact_id as id,
               count(*) filter (where received_on >= ${start}::date and received_on < ${end}::date)::int as leads,
               count(*) filter (where settled_on >= ${start}::date and settled_on < ${end}::date)::int as settled,
               coalesce(sum(value) filter (where settled_on >= ${start}::date and settled_on < ${end}::date), 0) as volume
        from pipeline.record where referrer_contact_id is not null
        group by 1 having count(*) filter (where (received_on >= ${start}::date and received_on < ${end}::date) or (settled_on >= ${start}::date and settled_on < ${end}::date)) > 0
        order by settled desc, volume desc, leads desc limit 10`)).rows as { id: string; leads: number; settled: number; volume: string }[];

      // Referral fees on loans settled this year: what is still owed, and what has been paid.
      const fees = (await tx.execute(sql`
        select referrer_contact_id as referrer, value, referral_fee, referral_fee_paid_on is not null as paid
        from pipeline.record
        where referrer_contact_id is not null and referral_fee_payable and settled_on >= ${start}::date and settled_on < ${end}::date`)).rows as { referrer: string; value: string | null; referral_fee: string | null; paid: boolean }[];
      const first = (await tx.execute(sql`select least(min(received_on), min(lodged_on), min(settled_on))::text as d from pipeline.record`)).rows[0] as { d: string | null };
      return { leads, deals, lodged, settled, refs, fees, first: first.d };
    });

    const names = await call<Record<string, string>>('contacts.names', uid, [...new Set([...data.refs.map((r) => r.id), ...data.fees.map((f) => f.referrer)])], {});
    // A fee not typed in on the record is worked out from the referrer's saved terms.
    const terms = await call<Record<string, { fee_type: string; rate_pct: string | null; amount: string | null }>>('contacts.referralTerms', uid, [...new Set(data.fees.map((f) => f.referrer))], {});
    const feeOf = (f: (typeof data.fees)[number]) => {
      if (f.referral_fee != null) return Number(f.referral_fee);
      const t = terms[f.referrer];
      return t?.fee_type === 'pct' && t.rate_pct && f.value ? (Number(f.value) * Number(t.rate_pct)) / 100 : t?.fee_type === 'flat' && t.amount ? Number(t.amount) : 0;
    };
    const owed = data.fees.filter((f) => !f.paid), paid = data.fees.filter((f) => f.paid);
    const firstFy = data.first ? fyOf(data.first) : fy;

    return {
      fy, label: `FY ${fy}–${String(fy + 1).slice(2)}`, months, thisMonth: today.slice(0, 7),
      years: Array.from({ length: Math.max(1, fyOf(today) - Math.min(firstFy, fy) + 1) }, (_, i) => fyOf(today) - i),
      rows: { leads: data.leads.n, deals: data.deals.n, lodgements: data.lodged.n, lodgedVolume: data.lodged.v, settlements: data.settled.n, settledVolume: data.settled.v },
      fees: { owedCount: owed.length, owed: owed.reduce((a, f) => a + feeOf(f), 0), paidCount: paid.length, paid: paid.reduce((a, f) => a + feeOf(f), 0) },
      referrers: data.refs.map((r) => ({ id: r.id, name: names[r.id] ?? '—', leads: r.leads, settled: r.settled, volume: Number(r.volume) })),
    };
  });

  // The records behind one number in the report: a month, a quarter or the year.
  app.get('/api/pipeline/report/records', { preHandler: requireUser }, async (req) => {
    const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
    const q = z.object({ metric: z.enum(METRICS), from: day, to: day }).parse(req.query);   // from: first day, to: the day after the last
    const uid = req.user!.id;
    const rows = await asUser(pool(), uid, async (tx) => {
      const pick = q.metric === 'leads' ? sql`r.received_on` : q.metric === 'lodgements' ? sql`r.lodged_on` : q.metric === 'settlements' ? sql`r.settled_on`
        : sql`(select min((s.at at time zone ${ZONE})::date) from pipeline.status_change s where s.record_id = r.id and s.to_grp <> 'Lead')`;
      return (await tx.execute(sql`
        select id, contact_id, grp, status, value, d::text as date from (select r.id, r.contact_id, r.grp, r.status, r.value, ${pick} as d from pipeline.record r) x
        where d >= ${q.from}::date and d < ${q.to}::date order by d, id limit 500`)).rows as any[];
    });
    const names = await call<Record<string, string>>('contacts.names', uid, [...new Set(rows.map((r) => r.contact_id))], {});
    return rows.map((r) => ({ id: r.id, name: names[r.contact_id] ?? '—', grp: r.grp, status: r.status, value: r.value, date: r.date }));
  });
}
