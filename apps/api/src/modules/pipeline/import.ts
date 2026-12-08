import { firstLodgementFromRecord } from './lodgements.js';
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { config } from '../../config.js';
import { asUser, poolFor, sql } from '../../core/db.js';
import { audit } from '../../core/audit.js';
import { requireUser } from '../../core/auth.js';
import { call } from '../../core/services.js';
import { syncAllStages } from './stage.js';
import { registerImportKind } from '../../core/inspect.js';
import {
  ImportBody, readSheet, parseDate, parseMoney, nameKey, normHead, cut, Warnings, dropRoleTag,
  type Field, type ImportResult,
} from '../../core/importing.js';

// Importing a pipeline tab (Leads, Deals, Lodgements, Settlements).
//
// One loan is one record that moves along, so a row in a later tab moves the
// client's existing record forward rather than adding a second one:
//   - the client has a record at an earlier stage  -> it is moved forward
//   - the same loan is already at this stage       -> left alone (blanks filled in)
//   - otherwise                                    -> a new record
// Importing the same file twice therefore adds nothing the second time.
const pool = () => poolFor('pipeline', config.DATABASE_URL_PIPELINE);

const KINDS: Record<string, { grp: string; status: string; badge: string }> = {
  leads: { grp: 'Lead', status: 'TBC', badge: 'Lead' },
  deals: { grp: 'Deal', status: 'Docs Missing', badge: 'Deal' },
  lodgements: { grp: 'Lodged', status: 'Lodged', badge: 'Deal' },
  settlements: { grp: 'Settled', status: 'Settled', badge: 'Client' },
};
const BADGE_FOR: Record<string, string> = { Lead: 'Lead', Deal: 'Deal', Lodged: 'Deal', Settled: 'Client', Client: 'Client', Discharged: 'Client' };

const FIELDS: Field[] = [
  { key: 'clientName', label: 'Client name', aliases: ['Client', 'Name', 'Customer', 'Applicant', 'Borrower'] },
  { key: 'received', label: 'Date received', aliases: ['Date', 'Received', 'Lead Date', 'Enquiry Date'] },
  { key: 'status', label: 'Status', aliases: ['Deal Status', 'Lead Status', 'Stage'] },
  { key: 'bucket', label: 'Bucket (priority)', aliases: ['Priority', 'Bucket'] },
  { key: 'value', label: 'Loan amount', aliases: ['Amount', 'Value', 'Loan Size', 'Deal Value', 'Loan'] },
  { key: 'purpose', label: 'Purpose', aliases: ['Loan Purpose'] },
  { key: 'source', label: 'Source', aliases: ['Lead Source'] },
  { key: 'referrer', label: 'Referrer', aliases: ['Referred By', 'Referral Partner'] },
  { key: 'creditAnalyst', label: 'Credit Analyst', aliases: ['Support', 'CA', 'Analyst'] },
  { key: 'loanProcessor', label: 'Loan Processor', aliases: ['LP', 'Processor'] },
  { key: 'broker', label: 'Broker', aliases: [] },
  { key: 'lender', label: 'Lender', aliases: ['Bank'] },
  { key: 'lodgedOn', label: 'Lodgement date', aliases: ['Lodged', 'Lodged Date', 'Date Lodged', 'Lodgment Date'] },
  { key: 'settledOn', label: 'Settlement date', aliases: ['Settled', 'Settled Date', 'Date Settled'] },
  // Not picked automatically: a loan ID can be a loan account number, and S1
  // holds no account numbers unless Sam chooses to bring this column in.
  { key: 'loanId', label: 'Loan ID', aliases: [], manual: true },
  { key: 'referralFee', label: 'Referral fee', aliases: ['Ref Fee', 'Ref. Fee'] },
  { key: 'referralFeePaidOn', label: 'Referral fee paid date', aliases: ['Referral Paid Date', 'Ref Paid Date', 'Referral Fee Paid', 'Fee Paid Date'] },
  { key: 'comments', label: 'Comments (added as a note)', aliases: ['Comments', 'Comment', 'Notes', 'Note'] },
  { key: 'nextStep', label: 'Next step', aliases: ['Next Action', 'Action'] },
];

type Existing = { id: string; contact: string; grp: string; status: string; value: number | null; received: string | null; lodged: string | null; settled: string | null; loanId: string | null };
type Target = { grp: string; status: string };
// Credit Analyst / Loan Processor: the name without its (CA) / (LP) marker.
const staff = (raw: string | undefined) => cut(dropRoleTag(raw ?? ''), 80);

const tkey = (t: Target) => `${t.grp}|${t.status}`;

function bucketOf(raw: string): string | null {
  const k = normHead(raw);
  return k.includes('fast') ? 'Fast-Track' : k.startsWith('pre') ? 'Pre-Approval' : k.includes('early') ? 'Early Stages' : null;
}
const attemptsIn = (raw: string) => { const m = /attempt\w*\s*#?\s*(\d+)/i.exec(raw); return m ? Math.min(Number(m[1]), 99) : /attempt/i.test(raw) ? 1 : 0; };

export async function registerPipelineImport(app: FastifyInstance) {
  const about = (key: string, label: string, order: number, words: string[], signature: string[]) =>
    registerImportKind({ key, label, to: 'pipeline', order, words, fields: FIELDS, signature });
  about('leads', 'Leads', 4, ['Lead', 'Prospect', 'Prospects', 'Enquiry', 'Enquiries'], []);
  about('deals', 'Deals', 5, ['Deal', 'Opportunity', 'Opportunities'], []);
  about('lodgements', 'Lodgements', 6, ['Lodgement', 'Lodged', 'Lodgment', 'Lodgments'], ['lodgedOn']);
  about('settlements', 'Settlements', 7, ['Settlement', 'Settled'], ['settledOn', 'referralFeePaidOn']);

  app.post('/api/pipeline/import', { preHandler: requireUser, bodyLimit: 5 * 1024 * 1024 }, async (req): Promise<ImportResult> => {
    const b = ImportBody.parse(req.body);
    const kind = KINDS[b.kind];
    if (!kind) throw Object.assign(new Error('unknown_kind'), { statusCode: 400 });
    const uid = req.user!.id;
    const sheet = readSheet(b.csv, FIELDS, b.mapping);
    const base = {
      dryRun: b.dryRun, batch: null as string | null, headings: sheet.headings, samples: sheet.samples, headerLine: sheet.headerLine,
      fields: FIELDS.map(({ key, label }) => ({ key, label })), mapping: sheet.mapping,
    };

    // Statuses as they are set up in S1 now.
    const setup = await asUser(pool(), uid, async (tx) => ({
      groups: (await tx.execute(sql`select key, label, sort from pipeline.grp order by sort`)).rows as { key: string; label: string; sort: number }[],
      statuses: (await tx.execute(sql`select s.grp, s.name from pipeline.status s join pipeline.grp g on g.key = s.grp order by g.sort, s.sort`)).rows as { grp: string; name: string }[],
    }));
    const order = Object.fromEntries(setup.groups.map((g) => [g.key, g.sort]));
    const label = Object.fromEntries(setup.groups.map((g) => [g.key, g.label]));
    const valid = new Set(setup.statuses.map((s) => tkey({ grp: s.grp, status: s.name })));
    const parse = (s: string | undefined): Target | null => { if (!s || !valid.has(s)) return null; const i = s.indexOf('|'); return { grp: s.slice(0, i), status: s.slice(i + 1) }; };
    const fallback = parse(b.defaultStatus) ?? { grp: kind.grp, status: kind.status };

    // Best guess for a status as typed in the sheet: this tab's own statuses first.
    const guess = (raw: string): Target | null => {
      const k = normHead(raw);
      if (!k) return null;
      if (/^attempt/.test(k)) return { grp: 'Lead', status: 'Attempting' };
      const pools = [setup.statuses.filter((s) => s.grp === kind.grp), setup.statuses];
      for (const list of pools) {
        const hit = list.find((s) => normHead(s.name) === k)
          ?? list.find((s) => k.length >= 4 && (normHead(s.name).startsWith(k) || k.startsWith(normHead(s.name))));
        if (hit) return { grp: hit.grp, status: hit.name };
      }
      return null;
    };
    const counts = new Map<string, number>();
    for (const r of sheet.rows) if (r.v.clientName) counts.set(r.v.status ?? '', (counts.get(r.v.status ?? '') ?? 0) + 1);
    const targetOf = (raw: string): Target => parse(b.statusMap?.[raw]) ?? guess(raw) ?? fallback;
    const statusValues = sheet.mapping.includes('status')
      ? [...counts].sort((a, c) => c[1] - a[1]).slice(0, 80).map(([value, n]) => ({ value, n, to: value ? tkey(targetOf(value)) : tkey(fallback), matched: !value || !!(parse(b.statusMap?.[value]) ?? guess(value)) }))
      : undefined;
    const shared = { ...base, statusValues, defaultStatus: tkey(fallback) };

    if (!sheet.mapping.includes('clientName')) {
      if (!b.dryRun) throw Object.assign(new Error('name_column_missing'), { statusCode: 400 });
      return { ...shared, problem: 'Choose which column holds the client’s name.', totals: [], warnings: [], warningsTotal: 0, rows: [] };
    }

    // Read every row first, so nothing is written if the file can't be understood.
    const warn = new Warnings();
    const today = new Date();
    let skipped = 0, assumedYears = 0;
    const date = (line: number, raw: string | undefined, what: string) => {
      if (!raw) return null;
      const d = parseDate(raw, b.dayFirst, today);
      if (!d.iso) warn.add(line, `The ${what} “${raw.slice(0, 30)}” couldn’t be read, so it is left blank.`);
      if (d.assumedYear) assumedYears++;
      return d.iso;
    };
    const money = (line: number, raw: string | undefined, what: string) => {
      if (!raw) return null;
      const n = parseMoney(raw);
      if (n === null) warn.add(line, `The ${what} “${raw.slice(0, 30)}” isn’t an amount, so it is left blank.`);
      return n;
    };
    const parsed = sheet.rows.flatMap(({ line, v }) => {
      const name = cut(v.clientName, 160);
      if (!name || !nameKey(name)) { skipped++; warn.add(line, 'No client name, so this row is left out.'); return []; }
      const target = v.status ? targetOf(v.status) : fallback;
      let bucket: string | null = null;
      if (v.bucket) { bucket = bucketOf(v.bucket); if (!bucket) warn.add(line, `“${v.bucket.slice(0, 30)}” isn’t one of S1’s buckets, so the bucket is left blank.`); }
      return [{
        line, name, target, bucket,
        received: date(line, v.received, 'date received'), lodged: date(line, v.lodgedOn, 'lodgement date'),
        settled: date(line, v.settledOn, 'settlement date'), feePaid: date(line, v.referralFeePaidOn, 'referral paid date'),
        value: money(line, v.value, 'loan amount'), fee: money(line, v.referralFee, 'referral fee'),
        purpose: cut(v.purpose, 80), source: cut(v.source, 80), referrer: cut(v.referrer, 160),
        creditAnalyst: staff(v.creditAnalyst), loanProcessor: staff(v.loanProcessor), broker: cut(v.broker, 80), lender: cut(v.lender, 80),
        loanId: cut(v.loanId, 60), comments: cut(v.comments, 3900), nextStep: cut(v.nextStep, 200),
        attempts: target.status === 'Attempting' ? Math.max(1, attemptsIn(v.status ?? '')) : 0,
      }];
    });
    if (assumedYears) warn.add(0, `${assumedYears} date${assumedYears === 1 ? ' has' : 's have'} no year in the sheet, so the most recent year was assumed. To be exact: in Google Sheets, select the date column, then Format > Number > Date, and download again.`);

    // Clients and referrers come from Contacts, by name. Contacts adds the
    // clients who aren't there yet (not in a preview).
    const batch = b.dryRun ? null : randomUUID();
    const first = new Map<string, string>();
    for (const r of parsed) if (!first.has(r.name)) first.set(r.name, BADGE_FOR[r.target.grp] ?? kind.badge);
    const people = await call<Record<string, { id: string | null; created: boolean }> | null>(
      'contacts.resolveClients', uid, { people: [...first].map(([name, badge]) => ({ name, badge })), create: !b.dryRun, batch }, null);
    if (!people) throw Object.assign(new Error('contacts_unavailable'), { statusCode: 503 });
    const refNames = [...new Set(parsed.map((r) => r.referrer).filter((x): x is string => !!x))];
    const refs = await call<Record<string, string | null>>('contacts.matchPeople', uid, refNames, {});
    const newContacts = new Set(Object.entries(people).filter(([, p]) => p.created || !p.id).map(([n]) => nameKey(n))).size;
    const lostRefs = refNames.filter((n) => !refs[n]);

    let added = 0, moved = 0, same = 0;
    const rows: ImportResult['rows'] = [];
    const links: { from: string; to: string; label: string }[] = [];
    const eq = (a: number | null, c: number | null) => a == null || c == null || Math.abs(a - c) < 0.5;
    const recent = (a: Existing, c: Existing) => (c.received ?? '').localeCompare(a.received ?? '');

    await asUser(pool(), uid, async (tx) => {
      const have = new Map<string, Existing[]>();
      const all = await tx.execute(sql`select id, contact_id, grp, status, value, received_on::text as received, lodged_on::text as lodged, settled_on::text as settled, loan_id from pipeline.record`);
      for (const e of all.rows as any[]) {
        const x: Existing = { id: e.id, contact: e.contact_id, grp: e.grp, status: e.status, value: e.value == null ? null : Number(e.value), received: e.received, lodged: e.lodged, settled: e.settled, loanId: e.loan_id };
        have.set(x.contact, [...(have.get(x.contact) ?? []), x]);
      }

      for (const r of parsed) {
        const contact = people[r.name]?.id ?? `new:${nameKey(r.name)}`;
        const list = have.get(contact) ?? [];
        const ord = order[r.target.grp];
        const at = (e: Existing) => order[e.grp] ?? 0;

        // Is this loan already here, at this stage or further on?
        let dup: Existing | undefined;
        let from: Existing | undefined;
        if (ord <= order.Deal) {
          const sameDay = list.filter((e) => !r.received || e.received === r.received);
          dup = sameDay.find((e) => at(e) >= ord);
          if (!dup) from = sameDay.filter((e) => at(e) < ord).sort(recent)[0];
        } else if (r.target.grp === 'Lodged') {
          const here = list.filter((e) => at(e) >= ord && eq(e.value, r.value));
          dup = (r.lodged && here.find((e) => e.lodged === r.lodged)) || here.find((e) => !r.lodged || !e.lodged);
          if (!dup) from = list.filter((e) => at(e) < ord).sort(recent)[0];
        } else if (r.target.grp === 'Settled') {
          const here = list.filter((e) => at(e) >= ord);
          dup = (r.loanId && here.find((e) => e.loanId === r.loanId))
            || (r.settled && here.find((e) => e.settled === r.settled && eq(e.value, r.value)))
            || here.find((e) => eq(e.value, r.value) && (!r.settled || !e.settled))
            || undefined;
          if (!dup) {
            const earlier = list.filter((e) => at(e) < ord);
            const lodged = earlier.filter((e) => e.grp === 'Lodged');
            from = lodged.find((e) => e.value != null && r.value != null && Math.abs(e.value - r.value) < 0.5) ?? lodged.sort(recent)[0] ?? earlier.sort(recent)[0];
          }
        } else {
          dup = list.find((e) => at(e) >= ord);
          if (!dup) from = list.filter((e) => at(e) < ord).sort((a, c) => at(c) - at(a))[0];
        }

        const referrerId = r.referrer ? refs[r.referrer] ?? null : null;
        const stageDate = r.target.grp === 'Settled' ? r.settled : r.target.grp === 'Lodged' ? r.lodged : r.received;
        const whereTo = `${label[r.target.grp]} · ${r.target.status}`;
        const show = (action: string, detail: string) => { if (rows.length < 12) rows.push({ line: r.line, name: r.name, action, detail }); };

        if (dup) {
          same++;
          show('Already in S1', `${label[dup.grp]} · ${dup.status}`);
          dup.lodged ??= r.lodged; dup.settled ??= r.settled; dup.value ??= r.value; dup.loanId ??= r.loanId;
          if (b.dryRun) continue;
          // Fill in blanks only.
          await tx.execute(sql`update pipeline.record set
              value = coalesce(value, ${r.value}::numeric), bucket = coalesce(bucket, ${r.bucket}), purpose = coalesce(purpose, ${r.purpose}), source = coalesce(source, ${r.source}),
              referrer_contact_id = coalesce(referrer_contact_id, ${referrerId}::uuid), referral_fee = coalesce(referral_fee, ${r.fee}::numeric),
              referral_fee_paid_on = coalesce(referral_fee_paid_on, ${r.feePaid}::date), credit_analyst = coalesce(credit_analyst, ${r.creditAnalyst}),
              loan_processor = coalesce(loan_processor, ${r.loanProcessor}), broker = coalesce(broker, ${r.broker}), lender = coalesce(lender, ${r.lender}),
              lodged_on = coalesce(lodged_on, ${r.lodged}::date), settled_on = coalesce(settled_on, ${r.settled}::date), loan_id = coalesce(loan_id, ${r.loanId}),
              next_step = coalesce(next_step, ${r.nextStep}), updated_at = now()
            where id = ${dup.id}`);
          continue;
        }

        let id: string;
        if (from) {
          moved++;
          show('Move forward', `${label[from.grp]} · ${from.status} → ${whereTo}`);
          id = from.id;
          if (!b.dryRun) {
            // The later tab is the truth for the loan itself; everything else only fills blanks.
            await tx.execute(sql`update pipeline.record set grp = ${r.target.grp}, status = ${r.target.status},
                qualified_on = case when ${r.target.grp} <> 'Lead' or ${r.target.status} = 'Qualified' then coalesce(qualified_on, current_date) else qualified_on end,
                value = coalesce(${r.value}::numeric, value), lender = coalesce(${r.lender}, lender), broker = coalesce(${r.broker}, broker),
                lodged_on = coalesce(${r.lodged}::date, lodged_on), settled_on = coalesce(${r.settled}::date, settled_on), loan_id = coalesce(${r.loanId}, loan_id),
                referral_fee = coalesce(${r.fee}::numeric, referral_fee), referral_fee_paid_on = coalesce(${r.feePaid}::date, referral_fee_paid_on),
                bucket = coalesce(bucket, ${r.bucket}), purpose = coalesce(purpose, ${r.purpose}), source = coalesce(source, ${r.source}),
                referrer_contact_id = coalesce(referrer_contact_id, ${referrerId}::uuid), credit_analyst = coalesce(credit_analyst, ${r.creditAnalyst}),
                loan_processor = coalesce(loan_processor, ${r.loanProcessor}), next_step = coalesce(next_step, ${r.nextStep}),
                call_attempts = greatest(call_attempts, ${r.attempts}::int), updated_at = now()
              where id = ${from.id}`);
            await tx.execute(sql`insert into pipeline.status_change (record_id, from_grp, from_status, to_grp, to_status, at, by_user)
              values (${from.id}, ${from.grp}, ${from.status}, ${r.target.grp}, ${r.target.status},
                      coalesce((${stageDate}::date + time '12:00') at time zone 'Australia/Sydney', now()), ${uid})`);
          }
          from.grp = r.target.grp; from.status = r.target.status;
          from.value = r.value ?? from.value; from.lodged = r.lodged ?? from.lodged; from.settled = r.settled ?? from.settled; from.loanId = r.loanId ?? from.loanId;
        } else {
          added++;
          show('New', whereTo);
          const received = r.received ?? r.lodged ?? r.settled;
          id = `preview-${r.line}`;
          if (!b.dryRun) {
            const ins = await tx.execute(sql`
              insert into pipeline.record (owner_id, contact_id, grp, status, bucket, value, purpose, source, referrer_contact_id, referral_fee, referral_fee_paid_on,
                                           credit_analyst, loan_processor, broker, lender, received_on, call_attempts, next_step, lodged_on, settled_on, loan_id, import_batch)
              values (${uid}, ${contact}::uuid, ${r.target.grp}, ${r.target.status}, ${r.bucket}, ${r.value}::numeric, ${r.purpose}, ${r.source}, ${referrerId}::uuid,
                      ${r.fee}::numeric, ${r.feePaid}::date, ${r.creditAnalyst}, ${r.loanProcessor}, ${r.broker}, ${r.lender},
                      coalesce(${received}::date, current_date), ${r.attempts}::int, ${r.nextStep}, ${r.lodged}::date, ${r.settled}::date, ${r.loanId}, ${batch}::uuid)
              returning id`);
            id = (ins.rows[0] as { id: string }).id;
            await tx.execute(sql`insert into pipeline.status_change (record_id, from_grp, from_status, to_grp, to_status, at, by_user)
              values (${id}, null, null, ${r.target.grp}, ${r.target.status},
                      coalesce((${stageDate ?? received}::date + time '12:00') at time zone 'Australia/Sydney', now()), ${uid})`);
            // Arriving Qualified or past Leads: qualified on the day received; past Deals: Lodgement 1 from what the row says.
            if (r.target.grp !== 'Lead' || r.target.status === 'Qualified') await tx.execute(sql`update pipeline.record set qualified_on = received_on where id = ${id}`);
            await firstLodgementFromRecord(tx, uid, id);
          }
          have.set(contact, [...list, { id, contact, grp: r.target.grp, status: r.target.status, value: r.value, received, lodged: r.lodged, settled: r.settled, loanId: r.loanId }]);
        }

        if (!b.dryRun) {
          if (r.comments) await tx.execute(sql`insert into pipeline.note (record_id, body, by_user) values (${id}, ${r.comments}, ${uid})`);
          if (r.referrer && !referrerId) await tx.execute(sql`insert into pipeline.note (record_id, body, by_user) values (${id}, ${'Referrer in the sheet: ' + r.referrer}, ${uid})`);
          if (referrerId) links.push({ from: contact, to: referrerId, label: 'Referred by' });
        }
      }
      if (!b.dryRun) await audit(tx, { userId: uid, module: 'pipeline', action: 'import', detail: { kind: b.kind, batch, added, moved, same, skipped }, ip: req.ip });
    });

    if (links.length) await call('contacts.link', uid, links, false);
    if (!b.dryRun) await syncAllStages(uid);   // everyone's Lead / Deal / Client label from what they're now on
    for (const n of lostRefs.slice(0, 15)) warn.add(0, `Referrer “${n}” isn’t in Contacts, so it is kept as a note on the record. Import Referrers first to link them.`, 'refs');
    if (lostRefs.length > 15) warn.add(0, `…and ${lostRefs.length - 15} more referrers not in Contacts.`, 'refs');

    return {
      ...shared, batch,
      totals: [
        { label: b.dryRun ? 'New records to add' : 'New records added', n: added, tone: 'good' },
        { label: b.dryRun ? 'Records to move forward from an earlier stage' : 'Records moved forward from an earlier stage', n: moved, tone: 'good' },
        { label: 'Already in S1 (blanks filled in)', n: same, tone: 'plain' },
        { label: b.dryRun ? 'Clients to add to Contacts' : 'Clients added to Contacts', n: newContacts, tone: 'plain' },
        { label: 'Referrers not found in Contacts', n: lostRefs.length, tone: lostRefs.length ? 'warn' : 'plain', tag: 'refs' },
        { label: 'Rows left out', n: skipped, tone: skipped ? 'warn' : 'plain' },
      ],
      warnings: warn.list, warningsTotal: warn.total, rows,
    };
  });
}
