import { config } from '../../config.js';
import { asUser, poolFor, sql } from '../../core/db.js';
import { call } from '../../core/services.js';

// A person's Lead / Deal / Client label comes from the opportunities they're on (as the primary applicant or a
// co-applicant): the furthest stage of any that isn't deleted. On none, they have no label. Worked out here and
// handed to Contacts whenever an opportunity is made, moved, deleted, restored or imported, or its applicants change.
const pool = () => poolFor('pipeline', config.DATABASE_URL_PIPELINE);
type Tx = Parameters<Parameters<typeof asUser>[2]>[0];
export const STAGE_OF: Record<string, 'Lead' | 'Deal' | 'Client'> = { Lead: 'Lead', Deal: 'Deal', Lodged: 'Deal', Settled: 'Client', Client: 'Client', Discharged: 'Client' };
const RANK = { Lead: 1, Deal: 2, Client: 3 } as const;

// Everyone on an opportunity (the primary first). Read before a change that would hide it (deleting).
export const peopleOn = async (tx: Tx, recordId: string) => {
  const r = (await tx.execute(sql`select contact_id, coalesce((select array_agg(a.contact_id) from pipeline.co_applicant a where a.record_id = r.id), '{}') as co
    from pipeline.record r where r.id = ${recordId}`)).rows[0] as { contact_id: string; co: string[] } | undefined;
  return r ? [r.contact_id, ...r.co] : [];
};

export async function syncStages(userId: string, ids: string[]) {
  const people = [...new Set(ids.filter(Boolean))];
  if (!people.length) return;
  const rows = await asUser(pool(), userId, async (tx) => (await tx.execute(sql`
    select r.contact_id as id, r.grp from pipeline.record r where r.contact_id in ${people}
    union all
    select a.contact_id, r.grp from pipeline.co_applicant a join pipeline.record r on r.id = a.record_id where a.contact_id in ${people}`)).rows as { id: string; grp: string }[]);
  const stage: Record<string, 'Lead' | 'Deal' | 'Client' | null> = Object.fromEntries(people.map((p) => [p, null]));
  for (const { id, grp } of rows) {
    const s = STAGE_OF[grp] ?? 'Deal';
    const cur = stage[id];
    if (!cur || RANK[s] > RANK[cur]) stage[id] = s;
  }
  await call('contacts.setStages', userId, stage, false);
}

// Everyone with an opportunity, or a label left from before: used after an import.
export async function syncAllStages(userId: string) {
  const onRecords = await asUser(pool(), userId, async (tx) => ((await tx.execute(sql`
    select contact_id as id from pipeline.record union select a.contact_id from pipeline.co_applicant a`)).rows as { id: string }[]).map((r) => r.id));
  const labelled = await call<string[]>('contacts.stageHolders', userId, null, []);
  await syncStages(userId, [...onRecords, ...labelled]);
}
