import { showBin, sql, type Tx } from '../../core/db.js';
import { audit } from '../../core/audit.js';

// Loan Book step 3: the Pipeline board and the lodgements stay in step, so nothing is entered twice.
//  - The opportunity's place on the board follows its leading lodgement (the latest one, not removed and not
//    withdrawn): Lodged, MIR, Pre-Approved, Formal Approval and Declined sit in Lodgements; Settlement Booked and
//    Settled in Settlements. Only while it's a Deal, Lodgement or Settlement: Active Clients and Discharged stay put.
//  - Moving it on the board does the same to the leading lodgement, dating that step if it has no date yet. Moving a
//    Deal into Lodgements opens Lodgement 1; moving a declined one back to a live status starts the next lodgement.
//  - The card's Lender, Lodged and Settled follow the lodgements too (and editing them on the card edits them there).
export const BOARD_OF: Record<string, readonly [string, string]> = {
  Lodged: ['Lodged', 'Lodged'], MIR: ['Lodged', 'MIR'], 'Pre-Approved': ['Lodged', 'Pre-Approved'], 'Formal Approval': ['Lodged', 'Formal Approval'],
  Declined: ['Lodged', 'Declined'], 'Settlement Booked': ['Settled', 'Settlement Booked'], Settled: ['Settled', 'Settled'],
};
const LODGEMENT_OF = Object.fromEntries(Object.entries(BOARD_OF).map(([l, [g, s]]) => [`${g}/${s}`, l]));
// The date each lodgement status is reached on (a lodgement column; the last four are split dates too).
const DATE_OF: Record<string, string> = {
  Lodged: 'lodged_on', MIR: 'mir_on', 'Pre-Approved': 'pre_approved_on', 'Formal Approval': 'formal_on',
  'Settlement Booked': 'booked_on', Settled: 'settled_on', Declined: 'declined_on', Withdrawn: 'withdrawn_on',
};
const SPLIT_COLS = new Set(['pre_approved_on', 'formal_on', 'booked_on', 'settled_on']);
const FOLLOWS = ['Deal', 'Lodged', 'Settled'];

type Lead = { id: string; seq: number; status: string; lender: string | null; settled_on: string | null };
const leading = async (tx: Tx, recordId: string) => (await tx.execute(sql`
  select id, seq, status, lender, settled_on::text from pipeline.lodgement
  where record_id = ${recordId} and deleted_at is null and status <> 'Withdrawn' order by seq desc limit 1`)).rows[0] as Lead | undefined;

export type Moved = { contactId: string; from: { grp: string; status: string }; to: { grp: string; status: string } };

// After a lodgement changes: the card's fields follow, and (move) the board. Returns the move, if there was one, so the
// caller can announce it and update the people's Lead / Deal / Client labels.
export async function followLodgements(tx: Tx, userId: string, recordId: string, move: boolean, ip?: string): Promise<Moved | null> {
  const r = (await tx.execute(sql`select grp, status, contact_id from pipeline.record where id = ${recordId} for update`)).rows[0] as { grp: string; status: string; contact_id: string } | undefined;
  if (!r) return null;
  const l = await leading(tx, recordId);
  // Lodged: the first lodgement's date; Lender and Settled: the leading lodgement's.
  await tx.execute(sql`update pipeline.record set
      lodged_on = coalesce((select min(lodged_on) from pipeline.lodgement where record_id = ${recordId} and deleted_at is null), lodged_on),
      lender = coalesce(${l?.lender ?? null}, lender),
      settled_on = ${l ? sql`${l.settled_on}::date` : sql`settled_on`}
    where id = ${recordId}`);
  // The board moves only when a status changed or a lodgement came or went, never for a date or amount: a deal moved
  // back to Deals by hand stays there while its old declined lodgement is tidied up.
  const to = move && l && FOLLOWS.includes(r.grp) ? BOARD_OF[l.status] : undefined;
  if (!to || (to[0] === r.grp && to[1] === r.status)) return null;
  await tx.execute(sql`update pipeline.record set grp = ${to[0]}, status = ${to[1]}, qualified_on = coalesce(qualified_on, current_date),
    lodged_on = coalesce(lodged_on, current_date), updated_at = now() where id = ${recordId}`);
  await tx.execute(sql`insert into pipeline.status_change (record_id, from_grp, from_status, to_grp, to_status, by_user)
                       values (${recordId}, ${r.grp}, ${r.status}, ${to[0]}, ${to[1]}, ${userId})`);
  await audit(tx, { userId, module: 'pipeline', action: 'status_change', entity: 'record', entityId: recordId, detail: { from: `${r.grp}/${r.status}`, to: `${to[0]}/${to[1]}`, by: 'lodgement' }, ip });
  return { contactId: r.contact_id, from: { grp: r.grp, status: r.status }, to: { grp: to[0], status: to[1] } };
}

// After the opportunity moves on the board: the leading lodgement follows (or a new one starts).
export async function lodgementFollowsBoard(tx: Tx, userId: string, recordId: string, grp: string, status: string, ip?: string) {
  const want = LODGEMENT_OF[`${grp}/${status}`];
  if (!want) return;
  const col = DATE_OF[want];
  const l = await leading(tx, recordId);
  if (l && !(l.status === 'Declined' && want !== 'Declined')) {
    if (l.status === want) return;
    await tx.execute(sql`update pipeline.lodgement set status = ${want}, ${sql.identifier(col)} = coalesce(${sql.identifier(col)}, current_date), updated_at = now() where id = ${l.id}`);
    if (SPLIT_COLS.has(col)) await tx.execute(sql`update pipeline.loan_split set ${sql.identifier(col)} = coalesce(${sql.identifier(col)}, current_date), updated_at = now() where lodgement_id = ${l.id}`);
    await audit(tx, { userId, module: 'pipeline', action: 'update', entity: 'lodgement', entityId: l.id, detail: { fields: ['status'], by: 'board' }, ip });
    return;
  }
  // None yet (a Deal lodged), or the last was declined and it's live again (re-lodged): the next lodgement, lodged
  // today for the opportunity's value with its lender, and one split everyone borrows on.
  await showBin(tx);   // numbering counts removed ones too
  const seq = Number(((await tx.execute(sql`select coalesce(max(seq), 0) + 1 as n from pipeline.lodgement where record_id = ${recordId}`)).rows[0] as { n: number }).n);
  const n = (await tx.execute(sql`
    insert into pipeline.lodgement (owner_id, record_id, seq, lender, status, lodged_for, lodged_on${col === 'lodged_on' ? sql`` : sql`, ${sql.identifier(col)}`})
    select ${userId}, r.id, ${seq}, r.lender, ${want}, r.value, current_date${col === 'lodged_on' ? sql`` : sql`, current_date`}
    from pipeline.record r where r.id = ${recordId} returning id`)).rows[0] as { id: string };
  await tx.execute(sql`
    insert into pipeline.loan_split (owner_id, lodgement_id, name, purpose, loan_id, borrowers, pre_approved_on, formal_on, booked_on, settled_on)
    select ${userId}, l.id, 'Loan 1', r.purpose, r.loan_id,
           array[r.contact_id] || coalesce((select array_agg(a.contact_id order by a.added_at) from pipeline.co_applicant a where a.record_id = r.id and a.contact_id <> r.contact_id), '{}'),
           l.pre_approved_on, l.formal_on, l.booked_on, l.settled_on
    from pipeline.lodgement l join pipeline.record r on r.id = l.record_id where l.id = ${n.id}`);
  await audit(tx, { userId, module: 'pipeline', action: 'create', entity: 'lodgement', entityId: n.id, detail: { record: recordId, by: 'board' }, ip });
}

// The card's Lender, Lodged or Settled edited: the same goes on the lodgements (Lodged on the first, Lender and
// Settled on the leading one, Settled to every split as on the lodgement line). Nothing when it has none.
export async function cardToLodgements(tx: Tx, recordId: string, f: { lender?: string | null; lodgedOn?: string | null; settledOn?: string | null }) {
  const l = await leading(tx, recordId);
  if (!l) return;
  if (f.lender !== undefined) await tx.execute(sql`update pipeline.lodgement set lender = ${f.lender}, updated_at = now() where id = ${l.id}`);
  if (f.settledOn !== undefined) {
    await tx.execute(sql`update pipeline.lodgement set settled_on = ${f.settledOn}, updated_at = now() where id = ${l.id}`);
    await tx.execute(sql`update pipeline.loan_split set settled_on = ${f.settledOn}, updated_at = now() where lodgement_id = ${l.id}`);
  }
  if (f.lodgedOn !== undefined) await tx.execute(sql`update pipeline.lodgement set lodged_on = ${f.lodgedOn}, updated_at = now()
    where id = (select id from pipeline.lodgement where record_id = ${recordId} and deleted_at is null order by seq limit 1)`);
}
