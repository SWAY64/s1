import { config } from './config.js';
import { asUser, closeAll, poolFor, sql } from './core/db.js';
import { drizzle } from 'drizzle-orm/node-postgres';

// MADE-UP DATA ONLY. Fills the local database with the mockup's fictional
// clients so screens have something to show. Refuses to run in production.
if (config.NODE_ENV === 'production') throw new Error('seed refuses to run in production');

const core = drizzle(poolFor('core', config.DATABASE_URL_CORE));
const uid = ((await core.execute(sql`
  insert into core.users (email, name) values ('dev@s1.local', 'Sam (dev)')
  on conflict (email) do update set name = excluded.name returning id`)).rows[0] as { id: string }).id;

const contacts = poolFor('contacts', config.DATABASE_URL_CONTACTS);
const pipeline = poolFor('pipeline', config.DATABASE_URL_PIPELINE);

const already = await asUser(contacts, uid, async (tx) => (await tx.execute(sql`select count(*)::int as n from contacts.contact`)).rows[0] as { n: number });
// Relationships are added on their own, so an existing workshop database picks them up too.
async function seedRelationships() {
  await asUser(contacts, uid, async (tx) => {
    const has = (await tx.execute(sql`select count(*)::int as n from contacts.relationship`)).rows[0] as { n: number };
    if (has.n > 0) return;
    const id = async (first: string, last: string) =>
      ((await tx.execute(sql`select id from contacts.contact where first_name = ${first} and last_name = ${last} limit 1`)).rows[0] as { id: string } | undefined)?.id;
    const links: [string, string, string, string, string][] = [
      ['Olivia & James', 'Hartley', 'Referred by', 'Mark', 'Ellison'],
      ['Olivia & James', 'Hartley', 'Accountant', 'Grace', 'Whitfield'],
      ['Olivia & James', 'Hartley', 'Building & pest', 'Pete', 'Sullivan'],
      ['Mei Lin', 'Zhou', 'Referred by', 'Grace', 'Whitfield'],
      ['Rahul', 'Mehta', 'Referred by', 'Mark', 'Ellison'],
      ['George', 'Papadakis', 'Referred by', 'Mark', 'Ellison'],
    ];
    let n = 0;
    for (const [af, al, label, bf, bl] of links) {
      const from = await id(af, al), to = await id(bf, bl);
      if (from && to) { await tx.execute(sql`insert into contacts.relationship (from_id, to_id, label) values (${from}, ${to}, ${label})`); n++; }
    }
    console.log(`seed: added ${n} made-up relationships`);
  });
}

if (already.n > 0) { await seedRelationships(); console.log('seed: contacts already present'); await closeAll(); process.exit(0); }

type P = { first: string; last: string; badges: string[]; biz?: string; cat?: string; terms?: { type: string; rate?: number; amount?: number } };
const people: Record<string, P> = {
  mark: { first: 'Mark', last: 'Ellison', badges: ['Referrer'], biz: 'Harbour Property Co', cat: 'Sales agent', terms: { type: 'pct', rate: 0.15 } },
  sophie: { first: 'Sophie', last: 'Tran', badges: ['Referrer'], biz: 'Tran Realty', cat: 'Sales agent', terms: { type: 'flat', amount: 500 } },
  grace: { first: 'Grace', last: 'Whitfield', badges: ['Referrer', 'Client'], biz: 'Whitfield Advisory', cat: 'Accountant', terms: { type: 'none' } },
  pete: { first: 'Pete', last: 'Sullivan', badges: ['Service'], biz: 'Sullivan Inspections', cat: 'Building & pest' },
};
const clients: [string, string, string, string, string, number, number, string | null, string][] = [
  // first, last, grp, status, bucket, value, daysAgo, referrer, next step
  ['Olivia & James', 'Hartley', 'Deal', 'Docs Missing', 'Fast-Track', 1450000, 4, 'mark', 'Chase missing payslips'],
  ['Daniel', 'Okafor', 'Lead', 'NEW!', 'Fast-Track', 2100000, 0, 'sophie', 'First call'],
  ['Mei Lin', 'Zhou', 'Deal', 'Docs Received', 'Pre-Approval', 5200000, 9, 'grace', 'Present options'],
  ['Ben & Hannah', 'Clarke', 'Lead', 'Attempting', 'Pre-Approval', 980000, 6, null, 'Call, attempt 3'],
  ['Rahul', 'Mehta', 'Deal', 'Strategy Accepted', 'Pre-Approval', 1250000, 15, 'mark', 'Prepare lodgement'],
  ['Chloe', 'Bennett', 'Lead', 'Docs Requested', 'Early Stages', 650000, 12, null, 'Docs reminder 2'],
  ['Tom & Aisha', 'Rahman', 'Lodged', 'Lodged', 'Fast-Track', 1720000, 21, 'sophie', 'Check lender for conditions'],
  ['George', 'Papadakis', 'Lead', 'TBC', 'Early Stages', 600000, 1, 'mark', 'Initial call 2:30pm'],
  ['Emma', 'Fitzgerald', 'Settled', 'Settled', 'Pre-Approval', 1100000, 48, 'sophie', 'Pay referral fee'],
  ['Noah & Grace', 'Kim', 'Lodged', 'Pre-Approved', 'Pre-Approval', 1350000, 26, null, 'Check in on house hunt'],
];

const ids: Record<string, string> = {};
await asUser(contacts, uid, async (tx) => {
  const add = async (p: P) => {
    const id = ((await tx.execute(sql`insert into contacts.contact (owner_id, first_name, last_name, business, category, mobile)
      values (${uid}, ${p.first}, ${p.last}, ${p.biz ?? null}, ${p.cat ?? null}, '0400 555 000') returning id`)).rows[0] as { id: string }).id;
    for (const b of p.badges) await tx.execute(sql`insert into contacts.badge values (${id}, ${b})`);
    if (p.terms) await tx.execute(sql`insert into contacts.referral_terms (contact_id, fee_type, rate_pct, amount, paid_when)
      values (${id}, ${p.terms.type}, ${p.terms.rate ?? null}, ${p.terms.amount ?? null}, 'On settlement')`);
    return id;
  };
  for (const [k, p] of Object.entries(people)) ids[k] = await add(p);
  for (const c of clients) ids[c[0] + c[1]] = await add({ first: c[0], last: c[1], badges: [c[2] === 'Lead' ? 'Lead' : ['Settled'].includes(c[2]) ? 'Client' : 'Deal'] });
});

await asUser(pipeline, uid, async (tx) => {
  for (const [first, last, grp, status, bucket, value, days, ref, next] of clients) {
    const r = (await tx.execute(sql`insert into pipeline.record (owner_id, contact_id, grp, status, bucket, value, purpose, source, referrer_contact_id, received_on, call_attempts, next_step)
      values (${uid}, ${ids[first + last]}, ${grp}, ${status}, ${bucket}, ${value}, 'OO Purchase', ${ref ? 'Agent' : 'Website'}, ${ref ? ids[ref] : null},
              current_date - ${days}::int, ${status === 'Attempting' ? 2 : 0}, ${next}) returning id`)).rows[0] as { id: string };
    await tx.execute(sql`insert into pipeline.status_change (record_id, to_grp, to_status, by_user) values (${r.id}, ${grp}, ${status}, ${uid})`);
  }
});

await seedRelationships();
console.log(`seed: added ${Object.keys(people).length + clients.length} made-up contacts and ${clients.length} pipeline records`);
await closeAll();
