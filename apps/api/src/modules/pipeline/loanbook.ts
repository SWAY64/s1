import type { FastifyInstance } from 'fastify';
import { config } from '../../config.js';
import { asUser, poolFor, sql } from '../../core/db.js';
import { requireUser } from '../../core/auth.js';
import { call } from '../../core/services.js';

// The Loan Book (CRM/LOAN-BOOK-PLAN.md, step 4): the milestones as running tallies that never lose a row.
//  - Qualified Leads: one row per opportunity that was ever qualified (its qualified date, kept for ever).
//  - Lodgements: one row per lodgement (removed ones aside), Declined and Withdrawn ones too, with its splits.
//  - Settlements: one row per settled split (splits can settle on different days), with its Settled Amount.
// Everything, every year: the page filters by month and financial year. Read through the user's own rows only.
const pool = () => poolFor('pipeline', config.DATABASE_URL_PIPELINE);
const num = (v: string | null) => (v == null ? null : Number(v));

export async function registerLoanBook(app: FastifyInstance) {
  app.get('/api/loanbook', { preHandler: requireUser }, async (req) => {
    const uid = req.user!.id;
    const data = await asUser(pool(), uid, async (tx) => {
      const records = (await tx.execute(sql`
        select r.id, r.contact_id, r.grp, r.status, r.value, r.qualified_on::text as qualified_on,
               coalesce((select array_agg(a.contact_id order by a.added_at) from pipeline.co_applicant a where a.record_id = r.id), '{}') as co_ids
        from pipeline.record r
        where r.qualified_on is not null or exists (select 1 from pipeline.lodgement l where l.record_id = r.id)`)).rows as
        { id: string; contact_id: string; grp: string; status: string | null; value: string | null; qualified_on: string | null; co_ids: string[] }[];
      const lodgements = (await tx.execute(sql`
        select l.id, l.record_id, l.seq, l.lender, l.status, l.lodged_for, l.lodged_on::text as lodged_on, l.settled_on::text as settled_on
        from pipeline.lodgement l where l.deleted_at is null order by l.lodged_on desc nulls last, l.seq desc`)).rows as
        { id: string; record_id: string; seq: number; lender: string | null; status: string; lodged_for: string | null; lodged_on: string | null; settled_on: string | null }[];
      const splits = (await tx.execute(sql`
        select s.id, s.lodgement_id, s.sort, s.name, s.purpose, s.borrowers, s.approved_amount, s.settled_amount,
               s.settled_on::text as settled_on
        from pipeline.loan_split s join pipeline.lodgement l on l.id = s.lodgement_id
        where l.deleted_at is null order by s.sort, s.created_at`)).rows as
        { id: string; lodgement_id: string; sort: number; name: string | null; purpose: string | null; borrowers: string[]; approved_amount: string | null; settled_amount: string | null; settled_on: string | null }[];
      return { records, lodgements, splits };
    });
    const ids = [...new Set([...data.records.flatMap((r) => [r.contact_id, ...r.co_ids]), ...data.splits.flatMap((s) => s.borrowers)])];
    const names = await call<Record<string, string>>('contacts.names', uid, ids, {});
    const first = (id: string) => (names[id] ?? '').split(' ')[0];
    const rec = new Map(data.records.map((r) => [r.id, { ...r, name: [names[r.contact_id] ?? '—', ...r.co_ids.map(first).filter(Boolean)].join(' & ') }]));
    const lodg = new Map(data.lodgements.map((l) => [l.id, l]));
    const splitsOf = new Map<string, typeof data.splits>();
    for (const s of data.splits) splitsOf.set(s.lodgement_id, [...(splitsOf.get(s.lodgement_id) ?? []), s]);
    const who = (b: string[]) => b.map(first).filter(Boolean);

    return {
      qualified: data.records.filter((r) => r.qualified_on).map((r) => ({
        id: r.id, name: rec.get(r.id)!.name, date: r.qualified_on, value: num(r.value), grp: r.grp, status: r.status,
      })).sort((a, b) => b.date!.localeCompare(a.date!)),
      lodgements: data.lodgements.filter((l) => rec.has(l.record_id)).map((l) => {
        const ss = splitsOf.get(l.id) ?? [];
        const approved = ss.some((s) => s.approved_amount != null) ? ss.reduce((a, s) => a + Number(s.approved_amount ?? 0), 0) : null;
        return {
          id: l.id, recordId: l.record_id, seq: l.seq, name: rec.get(l.record_id)!.name, lender: l.lender, status: l.status,
          lodgedFor: num(l.lodged_for), approved, date: l.lodged_on, settledOn: l.settled_on,
          splits: ss.map((s) => ({ id: s.id, name: s.name, purpose: s.purpose, borrowers: who(s.borrowers), approved: num(s.approved_amount), settled: num(s.settled_amount), settledOn: s.settled_on ?? l.settled_on })),
        };
      }),
      // A split is settled once it has a settled date (its own, or the lodgement's).
      settlements: data.splits.flatMap((s) => {
        const l = lodg.get(s.lodgement_id), date = s.settled_on ?? l?.settled_on;
        if (!l || !date || !rec.has(l.record_id) || l.status === 'Declined' || l.status === 'Withdrawn') return [];
        const n = (splitsOf.get(l.id) ?? []).length;
        return [{
          id: s.id, recordId: l.record_id, name: rec.get(l.record_id)!.name, lender: l.lender, split: s.name || (n > 1 ? `Split ${(splitsOf.get(l.id) ?? []).indexOf(s) + 1}` : null),
          borrowers: who(s.borrowers), amount: num(s.settled_amount), approved: num(s.approved_amount), date,
        }];
      }).sort((a, b) => b.date.localeCompare(a.date)),
    };
  });
}
