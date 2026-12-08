import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';
import { sanitizeNotes, HIGHLIGHT_OPEN } from '../src/core/sanitize.js';
import { seal } from '../src/core/crypto.js';

// Initial Call notes: what may be stored, saving from two devices, co-applicants,
// and the referral fee tick box. Made-up people only, removed afterwards.
const env = process.env as Record<string, string>;
const WEB = env.WEB_ORIGIN;
let app: FastifyInstance;
let cookie = '';
let otherCookie = '';
let uid = '';
let recordId = '';
let contactId = '';

async function db(url: string, userId: string | null, q: string, params: unknown[] = []) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query('begin');
    if (userId) await c.query("select set_config('app.user_id', $1, true)", [userId]);
    const r = await c.query(q, params);
    await c.query('commit');
    return r;
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { await c.end(); }
}
const req = (method: string, url: string, payload?: unknown, who = cookie) =>
  app.inject({ method: method as any, url, headers: { cookie: who, ...(method === 'GET' ? {} : { origin: WEB }) }, ...(payload !== undefined ? { payload: payload as any } : {}) });
const wipe = async () => {
  await db(env.DATABASE_URL_PIPELINE, uid, 'delete from pipeline.record');
  await db(env.DATABASE_URL_CONTACTS, uid, 'delete from contacts.contact');
};

beforeAll(async () => {
  app = await buildServer();
  const user = async (email: string) => {
    const id = (await db(env.DATABASE_URL_CORE, null, `insert into core.users (email, name) values ($1, 'Call test') on conflict (email) do update set name = excluded.name returning id`, [email])).rows[0].id;
    return { id, cookie: 's1_session=' + encodeURIComponent(app.signCookie(JSON.stringify({ uid: id, exp: Date.now() + 600_000, su: 0 }))) };
  };
  const me = await user('call-test@s1.local');
  uid = me.id; cookie = me.cookie;
  otherCookie = (await user('other-test@s1.local')).cookie;
  await wipe();
  ({ id: recordId, contactId } = (await req('POST', '/api/pipeline/leads', { firstName: 'Xqa', lastName: 'Hollis', mobile: '0400 111 000' })).json());
});
afterAll(async () => { await wipe(); await app.close(); await closeAll(); });

describe('what a note may contain', () => {
  it('keeps plain formatting and removes every attribute', () => {
    expect(sanitizeNotes('<h4 class="x" onclick="steal()">Deal Summary</h4><ul><li><b style="color:red">Goal</b>: <i>buy</i> <u>soon</u></li><ol><li>one</li></ol></ul><p>Line<br>two</p>'))
      .toBe('<h4>Deal Summary</h4><ul><li><b>Goal</b>: <i>buy</i> <u>soon</u></li><ol><li>one</li></ol></ul><p>Line<br>two</p>');
    expect(sanitizeNotes('Earns $212,000 base & super, 5 > 3')).toBe('Earns $212,000 base & super, 5 > 3');
  });

  it('keeps the yellow highlight and nothing else on a span', () => {
    expect(sanitizeNotes('<span style="background-color: rgb(255, 242, 122);">*Confirm</span>')).toBe(`${HIGHLIGHT_OPEN}*Confirm</span>`);
    expect(sanitizeNotes('<span style="background-color:#FFF27A;position:fixed;inset:0" onmouseover="x()">hi</span>')).toBe(`${HIGHLIGHT_OPEN}hi</span>`);
    expect(sanitizeNotes('<mark>hi</mark>')).toBe(`${HIGHLIGHT_OPEN}hi</span>`);
    expect(sanitizeNotes('<span style="background-color: transparent">a</span><span style="color:red">b</span><font color="red">c</font>')).toBe('abc');
    expect(sanitizeNotes('<span style="background:url(javascript:alert(1))">x</span>')).toBe('x');
    expect(sanitizeNotes('<mark>never closed')).toBe(`${HIGHLIGHT_OPEN}never closed</span>`);
  });

  it('keeps a link with only its address (https, http, mailto)', () => {
    expect(sanitizeNotes('<a href="https://example.com/a?b=1&amp;c=2" target="_blank" onclick="x()" class="s1-link">site</a>')).toBe('<a href="https://example.com/a?b=1&amp;c=2">site</a>');
    expect(sanitizeNotes("<a href='mailto:mia@example.com'>Mia</a>")).toBe('<a href="mailto:mia@example.com">Mia</a>');
    expect(sanitizeNotes('<a href="https://x.example/&quot;onmouseover=&quot;y">q</a>')).not.toMatch(/"\s*onmouseover/);
    expect(sanitizeNotes('<a href="https://a.example"><a href="https://b.example">x</a></a>')).toBe('<a href="https://a.example/">x</a>');
    expect(sanitizeNotes('<a href="https://a.example">never closed')).toBe('<a href="https://a.example/">never closed</a>');
    expect(sanitizeNotes('<a href="ftp://a.example">x</a><a>y</a>')).toBe('xy');
  });

  it('removes anything that could run, load or link', () => {
    const attacks = [
      '<script>alert(1)</script>', '<SCRIPT SRC=//evil.example/x.js></SCRIPT>', '<script>alert(1)', '<img src=x onerror=alert(1)>', '<img src=x onerror=alert(1)',
      '<svg onload=alert(1)><circle/></svg>', '<iframe src="javascript:alert(1)"></iframe>', '<a href="javascript:alert(1)">x</a>', '<a href=" JaVaScRiPt:alert(1)">x</a>', '<a href="data:text/html,<script>x</script>">x</a>', '<a href="javascript&colon;alert(1)">x</a>', '<a href="//evil.example">x</a>',
      '<p onclick="alert(1)">x</p>', '<b style="background:url(//evil.example/t.gif)">x</b>', '<style>*{background:url(//evil.example)}</style>', '<object data="x"></object>',
      '<form action="//evil.example"><input name="q"><button>go</button></form>', '<math><mtext><script>alert(1)</script></mtext></math>', '<!--<script>-->alert(1)<!--</script>-->',
      '<div title="a>b" onclick="alert(1)">x</div>', '<scr<script>ipt>alert(1)</scr</script>ipt>', '<meta http-equiv="refresh" content="0;url=//evil.example">', '<link rel=stylesheet href=//evil.example>',
      '<details open ontoggle=alert(1)>x</details>', '<video><source onerror=alert(1)></video>', '<base href="//evil.example/">', '<textarea><script>alert(1)</script></textarea>',
    ];
    for (const a of attacks) {
      const out = sanitizeNotes(a);
      // No tag survives with an attribute, and no tag outside the short safe list survives at all.
      for (const tag of out.matchAll(/<[^>]*>/g)) expect(tag[0], a).toMatch(/^<\/?(p|div|br|b|strong|i|em|u|ul|ol|li|h2|h3|h4)>$|^<span style="background-color: rgb\(255, 242, 122\);">$|^<\/span>$/);   // (a safe link is tested above)
      expect(out, a).not.toMatch(/<(script|img|svg|iframe|a|style|object|form|input|button|math|meta|link|details|video|source|base|textarea)\b/i);
      expect(out.replace(/<[^>]*>/g, ''), a).not.toContain('<');
    }
    // Cleaning twice changes nothing more.
    const mixed = attacks.join('') + '<ul><li><b>Keep</b> this</li></ul>';
    expect(sanitizeNotes(sanitizeNotes(mixed))).toBe(sanitizeNotes(mixed));
    expect(sanitizeNotes(mixed)).toContain('<ul><li><b>Keep</b> this</li></ul>');
  });
});

describe('restoring a backup', () => {
  it('keeps a new Fact Find as one (cleaned) and cleans an old page as notes', async () => {
    const { cleanStored } = await import('../src/modules/contacts/factfind.js');
    const doc = JSON.parse(cleanStored(JSON.stringify({ ff: 2, vals: { 'call.text': '<p>x<script>y</script></p>', 'snap.bank': 'A < B' } })));
    expect(doc).toEqual({ ff: 2, vals: { 'call.text': '<p>x</p>', 'snap.bank': 'A < B' } });
    expect(cleanStored('<p>old<script>z</script></p>')).toBe('<p>old</p>');
    expect(cleanStored('{"ff":2,"vals":{"a":1}}<b>')).toBe('{"ff":2,"vals":{"a":1}}<b>');   // not a valid document: treated as a page (cleaned as notes)
  });
});

describe('saving notes', () => {
  const notes = (who = cookie) => req('GET', `/api/contacts/${contactId}/fact-find`, undefined, who);
  const save = (payload: unknown, who = cookie) => req('PUT', `/api/contacts/${contactId}/fact-find`, payload, who);

  it('starts empty, cleans what it is given, and counts each save', async () => {
    expect((await notes()).json()).toEqual({ html: '', doc: null, rev: 0 });
    const first = await save({ html: '<h4 onclick="x()">Deal Summary</h4><ul><li>Wants a <b>pre-approval</b><script>alert(1)</script></li></ul>', rev: 0 });
    expect(first.statusCode).toBe(200);
    expect(first.json().rev).toBe(1);
    expect((await notes()).json()).toEqual({ html: '<h4>Deal Summary</h4><ul><li>Wants a <b>pre-approval</b></li></ul>', doc: null, rev: 1 });
    expect((await save({ html: '<p>Second</p>', rev: 1 })).json().rev).toBe(2);
  });

  it('a device saving from an older copy is told, and nothing is overwritten', async () => {
    const laptop = (await notes()).json();           // both devices load the same copy
    const phone = (await notes()).json();
    expect((await save({ html: '<p>From the phone</p>', rev: phone.rev })).statusCode).toBe(200);
    const late = await save({ html: '<p>From the laptop</p>', rev: laptop.rev });
    expect(late.statusCode).toBe(409);
    expect((await notes()).json().html).toBe('<p>From the phone</p>');
    // "Keep mine": saving without a number always goes through.
    expect((await save({ html: '<p>From the laptop</p>' })).statusCode).toBe(200);
    expect((await notes()).json().html).toBe('<p>From the laptop</p>');
    expect((await save({ html: 'x', rev: 0 })).statusCode).toBe(409);   // "new" when notes already exist
  });

  it('the new Fact Find saves its answers: notes cleaned, plain answers as typed, the old page kept', async () => {
    const cur = (await notes()).json();
    const doc = { ff: 2, vals: { 'snap.bank': 'ANZ & ING', 'snap.cit': 'No, 3 < 4 visas', 'call.text': '<p>Called <b>Tue</b><img src=x onerror=alert(1)></p>', '#added': 'debt' }, legacy: '<p>old<script>x()</script></p>' };
    const r = await save({ doc, rev: cur.rev });
    expect(r.statusCode).toBe(200);
    const got = (await notes()).json();
    expect(got.html).toBe('');
    expect(got.doc).toEqual({ ff: 2, vals: { 'snap.bank': 'ANZ & ING', 'snap.cit': 'No, 3 < 4 visas', 'call.text': '<p>Called <b>Tue</b></p>', '#added': 'debt' }, legacy: '<p>old</p>' });
    expect((await save({ doc: { ff: 2, vals: { x: 'y' }, extra: 1 } })).statusCode).toBe(400);
    expect((await save({ doc: { ff: 3, vals: {} } })).statusCode).toBe(400);
    expect((await save({ doc, html: '<p>both</p>' })).statusCode).toBe(400);
    const raw = (await db(env.DATABASE_URL_CONTACTS, uid, `select encode(ciphertext, 'escape') as t from contacts.fact_find where contact_id = $1`, [contactId])).rows[0].t;
    expect(raw).not.toContain('ANZ');
  });

  it('stays private, and nothing readable is stored', async () => {
    expect((await notes(otherCookie)).statusCode).toBe(404);
    expect((await save({ html: 'x' }, otherCookie)).statusCode).toBe(404);
    expect((await save({ html: 'x', extra: 1 })).statusCode).toBe(400);
    expect((await save({ html: 'x'.repeat(400_001) })).statusCode).toBe(400);
    await save({ html: '<p>Salary $185,000 and HECS $22k</p>' });
    const raw = (await db(env.DATABASE_URL_CONTACTS, uid, `select encode(ciphertext, 'escape') as t from contacts.fact_find where contact_id = $1`, [contactId])).rows[0].t;
    expect(raw).not.toContain('185,000');
    expect(raw).not.toContain('HECS');
  });
});

describe('notes saved the old way, on an opportunity', () => {
  it('move onto the person the first time their Fact Find opens, and leave the old place', async () => {
    const lead = (await req('POST', '/api/pipeline/leads', { firstName: 'Xqm', lastName: 'Mover' })).json();
    const second = (await req('POST', '/api/pipeline/leads', { contactId: lead.contactId })).json();
    for (const [rid, html] of [[lead.id, '<p>First loan: salary $90k</p>'], [second.id, '<p>Second loan: refinance</p>']] as const) {
      const s = await seal(html, rid);
      await db(env.DATABASE_URL_PIPELINE, uid, 'insert into pipeline.call_notes (record_id, ciphertext, iv, tag, key_id, wrapped_key) values ($1, $2, $3, $4, $5, $6)', [rid, s.ciphertext, s.iv, s.tag, s.keyId, s.wrappedKey]);
    }
    const got = (await req('GET', `/api/contacts/${lead.contactId}/fact-find`)).json();
    expect(got.rev).toBe(1);
    expect(got.html).toContain('First loan: salary $90k');
    expect(got.html).toContain('Second loan: refinance');
    expect(got.html).toMatch(/<p><b>From the \w+ opportunity, received [^<]+<\/b><\/p>/);
    expect((await db(env.DATABASE_URL_PIPELINE, uid, 'select count(*)::int n from pipeline.call_notes where record_id in ($1, $2)', [lead.id, second.id])).rows[0].n).toBe(0);
    // Opening again doesn't add them twice.
    expect((await req('GET', `/api/contacts/${lead.contactId}/fact-find`)).json()).toEqual(got);
    // Deleting an opportunity no longer takes the Fact Find with it.
    await db(env.DATABASE_URL_PIPELINE, uid, 'delete from pipeline.record where id = $1', [lead.id]);
    expect((await req('GET', `/api/contacts/${lead.contactId}/fact-find`)).json().html).toContain('First loan');
  });

  it('a merge keeps both people’s Fact Finds, as one', async () => {
    const a = (await req('POST', '/api/contacts', { firstName: 'Xqk', lastName: 'Keep', confirmNew: true })).json().id;
    const b = (await req('POST', '/api/contacts', { firstName: 'Xqg', lastName: 'Gone', confirmNew: true })).json().id;
    await req('PUT', `/api/contacts/${a}/fact-find`, { html: '<p>Kept notes</p>' });
    await req('PUT', `/api/contacts/${b}/fact-find`, { html: '<p>Duplicate notes</p>' });
    expect((await req('POST', `/api/contacts/${a}/merge`, { from: b })).statusCode).toBe(200);
    const html = (await req('GET', `/api/contacts/${a}/fact-find`)).json().html;
    expect(html).toBe('<p>Kept notes</p><p><b>From the merged contact</b></p><p>Duplicate notes</p>');
  });

  it('a merge into a new Fact Find adds the other person’s notes under its Call Notes', async () => {
    const a = (await req('POST', '/api/contacts', { firstName: 'Xqn', lastName: 'Keep', confirmNew: true })).json().id;
    const b = (await req('POST', '/api/contacts', { firstName: 'Xqo', lastName: 'Gone', confirmNew: true })).json().id;
    await req('PUT', `/api/contacts/${a}/fact-find`, { doc: { ff: 2, vals: { 'snap.bank': 'CBA', 'call.text': '<p>Kept call</p>' } } });
    await req('PUT', `/api/contacts/${b}/fact-find`, { html: '<p>Old page</p>' });
    expect((await req('POST', `/api/contacts/${a}/merge`, { from: b })).statusCode).toBe(200);
    const doc = (await req('GET', `/api/contacts/${a}/fact-find`)).json().doc;
    expect(doc.vals['snap.bank']).toBe('CBA');
    expect(doc.vals['call.text']).toBe('<p>Kept call</p><p><b>From the merged contact</b></p><p>Old page</p>');
  });
});

describe('co-applicants and the referral fee tick box', () => {
  const rels = async () => (await req('GET', `/api/contacts/${contactId}/relationships`)).json();
  let relId = '';
  let partnerId = '';

  it('adds a new person as a co-applicant: their own contact, linked (no Lead / Deal label until they are on an opportunity)', async () => {
    const r = await req('POST', `/api/contacts/${contactId}/relationships`, { label: 'Co-applicant', firstName: 'Xqb', lastName: 'Hollis', mobile: '0400 222 000', email: 'xqb@example.test' });
    expect(r.statusCode).toBe(201);
    ({ id: relId, contactId: partnerId } = r.json());
    expect(r.json().created).toBe(true);
    expect(await rels()).toEqual([{ id: relId, label: 'Co-applicant', direction: 'out', contact_id: partnerId, name: 'Xqb Hollis', business: null, mobile: '0400 222 000', email: 'xqb@example.test', gender: null }]);
    const partner = (await req('GET', `/api/contacts/${partnerId}`)).json();
    expect(partner).toMatchObject({ first_name: 'Xqb', mobile: '0400 222 000', email: 'xqb@example.test', badges: [] });
    // The link shows from the partner's side too.
    expect((await req('GET', `/api/contacts/${partnerId}/relationships`)).json()[0]).toMatchObject({ direction: 'in', name: 'Xqa Hollis', label: 'Co-applicant' });
  });

  it('links someone already in S1 without adding them twice, and can unlink', async () => {
    const again = await req('POST', `/api/contacts/${contactId}/relationships`, { label: 'Co-applicant', toId: partnerId });
    expect(again.statusCode).toBe(201);
    expect(again.json()).toMatchObject({ id: relId, created: false });
    expect(await rels()).toHaveLength(1);
    expect((await req('DELETE', `/api/contacts/${contactId}/relationships/${relId}`)).statusCode).toBe(200);
    expect(await rels()).toEqual([]);
    expect((await req('GET', `/api/contacts/${partnerId}`)).statusCode).toBe(200);   // the person stays
  });

  it('refuses a link to yourself, to nobody, or to someone else’s people', async () => {
    expect((await req('POST', `/api/contacts/${contactId}/relationships`, { label: 'Co-applicant', toId: contactId })).statusCode).toBe(404);
    expect((await req('POST', `/api/contacts/${contactId}/relationships`, { label: 'Co-applicant' })).statusCode).toBe(400);
    expect((await req('POST', `/api/contacts/${contactId}/relationships`, { label: '', firstName: 'Xqz' })).statusCode).toBe(400);
    expect((await req('POST', `/api/contacts/${contactId}/relationships`, { label: 'Co-applicant', firstName: 'Xqz' }, otherCookie)).statusCode).toBe(404);
    expect((await req('DELETE', `/api/contacts/${contactId}/relationships/${relId}`, undefined, otherCookie)).statusCode).toBe(404);
  });

  it('sets and clears who referred the client, and only accepts the user’s own contacts', async () => {
    const ref = (await req('POST', '/api/contacts', { firstName: 'Xqref', lastName: 'Agent', badges: ['Referrer'] })).json().id;
    expect((await req('PATCH', `/api/pipeline/${recordId}`, { referrerId: ref })).statusCode).toBe(200);
    expect((await req('GET', `/api/pipeline/${recordId}`)).json()).toMatchObject({ referrer: 'Xqref Agent', referrer_contact_id: ref });
    expect((await rels()).map((x: any) => x.label)).toEqual(['Referred by']);
    expect((await req('PATCH', `/api/pipeline/${recordId}`, { referrerId: null })).statusCode).toBe(200);
    expect((await req('GET', `/api/pipeline/${recordId}`)).json().referrer).toBeNull();
    expect((await req('PATCH', `/api/pipeline/${recordId}`, { referrerId: '00000000-0000-4000-8000-000000000000' })).statusCode).toBe(400);
  });

  it('remembers whether a referral fee is payable on this loan', async () => {
    expect((await req('GET', `/api/pipeline/${recordId}`)).json().referral_fee_payable).toBe(true);
    expect((await req('PATCH', `/api/pipeline/${recordId}`, { referralFeePayable: false })).statusCode).toBe(200);
    expect((await req('GET', `/api/pipeline/${recordId}`)).json().referral_fee_payable).toBe(false);
  });
});
