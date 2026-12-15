import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';

// Notes on a person (no loan needed): add, edit, remove, private to their
// owner, and kept when two contacts are merged.
const env = process.env as Record<string, string>;
const WEB = env.WEB_ORIGIN;
let app: FastifyInstance;
const cookies: string[] = [];
const uids: string[] = [];

async function db(q: string, params: unknown[] = []) {
  const c = new pg.Client({ connectionString: env.DATABASE_URL_CORE });
  await c.connect();
  try { return await c.query(q, params); } finally { await c.end(); }
}
const req = (method: string, url: string, who: string, payload?: unknown) =>
  app.inject({ method: method as any, url, headers: { cookie: who, ...(method === 'GET' ? {} : { origin: WEB }) }, ...(payload !== undefined ? { payload: payload as any } : {}) });
const person = async (who: string, firstName: string) => {
  const r = await req('POST', '/api/contacts', who, { firstName, lastName: 'Notetest' + Date.now(), confirmNew: true });
  expect(r.statusCode).toBe(201);
  return r.json().id as string;
};

beforeAll(async () => {
  app = await buildServer();
  for (const email of ['cnotes-a@s1.test', 'cnotes-b@s1.test']) {
    const id: string = (await db(`insert into core.users (email, name) values ($1, 'Notes test') on conflict (email) do update set name = excluded.name returning id`, [email])).rows[0].id;
    uids.push(id);
    cookies.push('s1_session=' + encodeURIComponent(app.signCookie(JSON.stringify({ uid: id, exp: Date.now() + 600_000, su: 0 }))));
  }
});
afterAll(async () => {
  // Test users only: remove the people they made.
  for (const u of uids) for (const [url, table] of [[env.DATABASE_URL_PIPELINE, 'pipeline.record'], [env.DATABASE_URL_CONTACTS, 'contacts.contact']]) {
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    try { await c.query('begin'); await c.query("select set_config('app.user_id', $1, true)", [u]); await c.query("select set_config('app.bin', 'on', true)"); await c.query(`delete from ${table}`); await c.query('commit'); } finally { await c.end(); }
  }
  await app.close(); await closeAll();
});

describe('notes on a person', () => {
  it('adds, edits and removes a note, and only the owner sees it', async () => {
    const [a, b] = cookies;
    const id = await person(a, 'Accountant');
    const add = await req('POST', `/api/contacts/${id}/notes`, a, { body: 'Prefers email' });
    expect(add.statusCode).toBe(201);
    const noteId = add.json().id;
    expect((await req('PATCH', `/api/contacts/${id}/notes/${noteId}`, a, { body: 'Prefers email, mornings' })).statusCode).toBe(200);
    const list = (await req('GET', `/api/contacts/${id}/notes`, a)).json();
    expect(list.map((n: any) => n.body)).toEqual(['Prefers email, mornings']);

    expect((await req('GET', `/api/contacts/${id}/notes`, b)).statusCode).toBe(404);
    expect((await req('POST', `/api/contacts/${id}/notes`, b, { body: 'x' })).statusCode).toBe(404);
    expect((await req('PATCH', `/api/contacts/${id}/notes/${noteId}`, b, { body: 'x' })).statusCode).toBe(404);
    expect((await req('DELETE', `/api/contacts/${id}/notes/${noteId}`, b)).statusCode).toBe(404);

    expect((await req('POST', `/api/contacts/${id}/notes`, a, { body: '   ' })).statusCode).toBe(400);
    expect((await req('DELETE', `/api/contacts/${id}/notes/${noteId}`, a)).statusCode).toBe(200);
    expect((await req('GET', `/api/contacts/${id}/notes`, a)).json()).toEqual([]);
  });

  it('a deleted note waits in Recently deleted (owner only) and can be restored or removed for good', async () => {
    const [a, b] = cookies;
    const id = await person(a, 'Solicitor');
    const noteId = (await req('POST', `/api/contacts/${id}/notes`, a, { body: 'Bin me', type: 'call' })).json().id;
    expect((await req('POST', `/api/contacts/${id}/notes/${noteId}/trash`, b)).statusCode).toBe(404);
    expect((await req('POST', `/api/contacts/${id}/notes/${noteId}/trash`, a)).statusCode).toBe(200);
    expect((await req('GET', `/api/contacts/${id}/notes`, a)).json()).toEqual([]);
    expect(((await req('GET', '/api/contacts/note-bin', a)).json() as any[]).find((n) => n.id === noteId)).toMatchObject({ body: 'Bin me', type: 'call', contact_id: id });
    expect(((await req('GET', '/api/contacts/note-bin', b)).json() as any[]).some((n) => n.id === noteId)).toBe(false);
    expect((await req('POST', `/api/contacts/note-bin/${noteId}/restore`, b)).statusCode).toBe(404);
    expect((await req('POST', `/api/contacts/note-bin/${noteId}/restore`, a)).statusCode).toBe(200);
    expect((await req('GET', `/api/contacts/${id}/notes`, a)).json().map((n: any) => n.id)).toEqual([noteId]);
    await req('POST', `/api/contacts/${id}/notes/${noteId}/trash`, a);
    expect((await req('DELETE', `/api/contacts/note-bin/${noteId}`, b)).statusCode).toBe(404);
    expect((await req('DELETE', `/api/contacts/note-bin/${noteId}`, a)).statusCode).toBe(200);
    expect(((await req('GET', '/api/contacts/note-bin', a)).json() as any[]).some((n) => n.id === noteId)).toBe(false);
  });

  it('keeps the duplicate’s notes when merging', async () => {
    const a = cookies[0];
    const keep = await person(a, 'Keeper'), dupe = await person(a, 'Dupe');
    await req('POST', `/api/contacts/${dupe}/notes`, a, { body: 'From the duplicate' });
    expect((await req('POST', `/api/contacts/${keep}/merge`, a, { from: dupe })).statusCode).toBe(200);
    expect((await req('GET', `/api/contacts/${keep}/notes`, a)).json().map((n: any) => n.body)).toEqual(['From the duplicate']);
  });

  it('keeps the values chosen in the merge box', async () => {
    const a = cookies[0];
    const keep = await person(a, 'Pickme'), dupe = await person(a, 'Other');
    await req('PATCH', `/api/contacts/${keep}`, a, { email: 'old@example.com', business: 'Keep Co' });
    await req('PATCH', `/api/contacts/${dupe}`, a, { email: 'new@example.com', business: 'Dupe Co' });
    expect((await req('POST', `/api/contacts/${keep}/merge`, a, { from: dupe, set: { email: 'new@example.com', firstName: 'Picked' } })).statusCode).toBe(200);
    const c = (await req('GET', `/api/contacts/${keep}`, a)).json();
    expect([c.first_name, c.email, c.business]).toEqual(['Picked', 'new@example.com', 'Keep Co']);
    expect((await req('POST', `/api/contacts/${keep}/merge`, a, { from: dupe, set: { notes: 'x' } })).statusCode).toBe(400);
  });

  it('deletes a contact only when no loans hang off them, and only your own', async () => {
    const [a, b] = cookies;
    const gone = await person(a, 'Deletable');
    await req('POST', `/api/contacts/${gone}/notes`, a, { body: 'Goes with them' });
    expect((await req('DELETE', `/api/contacts/${gone}`, b)).statusCode).toBe(404);
    expect((await req('DELETE', `/api/contacts/${gone}`, a)).statusCode).toBe(200);
    expect((await req('GET', `/api/contacts/${gone}`, a)).statusCode).toBe(404);

    const client = await person(a, 'Haslone');
    expect((await req('POST', '/api/pipeline/leads', a, { contactId: client })).statusCode).toBe(201);
    const r = await req('DELETE', `/api/contacts/${client}`, a);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ error: 'has_loans', own: 1, referred: 0 });
  });

  it('saves a birthday, and refuses one that isn’t a real date', async () => {
    const a = cookies[0];
    const id = await person(a, 'Birthday');
    expect((await req('PATCH', `/api/contacts/${id}`, a, { birthday: '1988-07-14' })).statusCode).toBe(200);
    expect((await req('GET', `/api/contacts/${id}`, a)).json().birthday).toBe('1988-07-14');
    expect((await req('PATCH', `/api/contacts/${id}`, a, { birthday: '14/07/1988' })).statusCode).toBe(400);
    expect((await req('PATCH', `/api/contacts/${id}`, a, { birthday: '2999-01-01' })).statusCode).toBe(400);
    for (const ok of ['1988', '1988-07', '34y@2026-12', '18m@2026-12']) {
      expect((await req('PATCH', `/api/contacts/${id}`, a, { birthday: ok })).statusCode).toBe(200);
      expect((await req('GET', `/api/contacts/${id}`, a)).json().birthday).toBe(ok);
    }
    for (const bad of ['1988-13', '34', '1988-02-30']) expect((await req('PATCH', `/api/contacts/${id}`, a, { birthday: bad })).statusCode).toBe(400);
    expect((await req('PATCH', `/api/contacts/${id}`, a, { birthday: null })).statusCode).toBe(200);
  });

  it('saves contact card settings to the account, checked and private', async () => {
    const [a, b] = cookies;
    const details = { order: ['email', 'mobile', 'birthday'], hidden: ['industry'], hideEmpty: true };
    expect((await req('PUT', '/api/contacts/card-settings/details', a, details)).statusCode).toBe(200);
    expect((await req('GET', '/api/contacts/card-settings', a)).json().details).toEqual(details);
    expect((await req('GET', '/api/contacts/card-settings', b)).json().details).toBeUndefined();
    expect((await req('PUT', '/api/contacts/card-settings/details', a, { ...details, order: ['password'] })).statusCode).toBe(400);
    for (const t of ['prospect', 'active', 'past']) {
      expect((await req('PUT', `/api/contacts/card-settings/details-${t}`, a, { ...details, order: ['effiEmail', 'birthday'] })).statusCode).toBe(200);
      expect((await req('DELETE', `/api/contacts/card-settings/details-${t}`, a)).statusCode).toBe(200);
    }
    expect((await req('PUT', '/api/contacts/card-settings/other', a, details)).statusCode).toBe(400);
    expect((await req('DELETE', '/api/contacts/card-settings/details', a)).statusCode).toBe(200);
    expect((await req('GET', '/api/contacts/card-settings', a)).json().details).toBeUndefined();
  });

  it('keeps labelled extra emails and phones, and can make one the main', async () => {
    const [a, b] = cookies;
    const id = await person(a, 'Methods');
    await req('PATCH', `/api/contacts/${id}`, a, { email: 'work@example.com', emailLabel: 'Work' });
    const add = await req('POST', `/api/contacts/${id}/methods`, a, { kind: 'email', label: 'Personal', value: 'Me@Gmail.com' });
    expect(add.statusCode).toBe(201);
    const mid = add.json().id;
    expect((await req('POST', `/api/contacts/${id}/methods`, a, { kind: 'email', label: 'Home', value: 'x@y.com' })).statusCode).toBe(400);
    expect((await req('POST', `/api/contacts/${id}/methods`, a, { kind: 'phone', label: 'Work', value: 'not a number' })).statusCode).toBe(400);
    expect((await req('POST', `/api/contacts/${id}/methods`, b, { kind: 'phone', label: 'Work', value: '02 9999 0000' })).statusCode).toBe(404);
    let c = (await req('GET', `/api/contacts/${id}`, a)).json();
    expect(c.methods).toEqual([{ id: mid, kind: 'email', label: 'Personal', value: 'me@gmail.com' }]);
    expect((await req('POST', `/api/contacts/${id}/methods/${mid}/main`, a)).statusCode).toBe(200);
    c = (await req('GET', `/api/contacts/${id}`, a)).json();
    expect([c.email, c.email_label, c.methods[0].value, c.methods[0].label]).toEqual(['me@gmail.com', 'Personal', 'work@example.com', 'Work']);
    expect((await req('PATCH', `/api/contacts/${id}/methods/${mid}`, a, { label: 'Other' })).statusCode).toBe(200);
    expect((await req('DELETE', `/api/contacts/${id}/methods/${mid}`, b)).statusCode).toBe(404);
    expect((await req('DELETE', `/api/contacts/${id}/methods/${mid}`, a)).statusCode).toBe(200);
  });

  it('spots duplicates on extra emails, and a merge keeps the email not chosen', async () => {
    const a = cookies[0];
    const keep = await person(a, 'Agent'), dupe = await person(a, 'Agentdupe');
    await req('PATCH', `/api/contacts/${keep}`, a, { email: 'agent@realty.com' });
    await req('POST', `/api/contacts/${keep}/methods`, a, { kind: 'email', label: 'Personal', value: 'agent.home@gmail.com' });
    await req('PATCH', `/api/contacts/${dupe}`, a, { email: 'agent.home@gmail.com', mobile: '0411 222 333' });
    const d = (await req('GET', `/api/contacts/${dupe}/duplicates`, a)).json();
    expect(d.map((x: any) => x.id)).toContain(keep);
    expect((await req('GET', '/api/contacts/duplicates', a)).json()).toEqual(expect.arrayContaining([keep, dupe]));
    expect((await req('POST', `/api/contacts/${keep}/merge`, a, { from: dupe, set: { email: 'agent.home@gmail.com' } })).statusCode).toBe(200);
    const c = (await req('GET', `/api/contacts/${keep}`, a)).json();
    expect(c.email).toBe('agent.home@gmail.com');
    expect(c.mobile).toBe('0411 222 333');
    expect(c.methods.map((m: any) => m.value)).toEqual(['agent@realty.com']);
  });

  it('leaves a referrer as they are: Referral Partner is only picked (for people who are paid)', async () => {
    const a = cookies[0];
    const ref = await person(a, 'Plainref'), client = await person(a, 'Refclient');
    expect((await req('POST', '/api/pipeline/leads', a, { contactId: client, referrerId: ref })).statusCode).toBe(201);
    expect((await req('GET', `/api/contacts/${ref}`, a)).json().badges).toEqual([]);
  });

  it('Contact Type: any chips, one partner step at most (a new one replaces it, up or down)', async () => {
    const a = cookies[0];
    const biz = (await req('POST', '/api/contacts', a, { firstName: 'Ladderbiz', lastName: 'Agent', position: 'Employee', badges: ['Business', 'Network'] })).json().id;
    const c = (await req('GET', `/api/contacts/${biz}`, a)).json();
    expect(c.position).toBe('Employee');
    expect((await req('POST', `/api/contacts/${biz}/badges`, a, { add: ['Personal', 'Referrer'], remove: [] })).statusCode).toBe(200);
    expect((await req('GET', `/api/contacts/${biz}`, a)).json().badges.sort()).toEqual(['Business', 'Network', 'Personal', 'Referrer']);
    expect((await req('POST', `/api/contacts/${biz}/badges`, a, { add: ['JV'], remove: [] })).statusCode).toBe(200);
    expect((await req('POST', `/api/contacts/${biz}/badges`, a, { add: ['Referrer', 'Target'], remove: [] })).statusCode).toBe(400);
    expect((await req('POST', `/api/contacts/${biz}/badges`, a, { add: ['Target'], remove: ['Personal'] })).statusCode).toBe(200);
    expect((await req('GET', `/api/contacts/${biz}`, a)).json().badges.sort()).toEqual(['Business', 'Network', 'Target']);
  });

  it('changes or removes a link from either person’s page', async () => {
    const [a, b] = cookies;
    const x = await person(a, 'Linkfrom'), y = await person(a, 'Linkto');
    const rel = (await req('POST', `/api/contacts/${x}/relationships`, a, { toId: y, label: 'Partner' })).json().id;
    expect((await req('PATCH', `/api/contacts/${y}/relationships/${rel}`, a, { label: 'Accountant' })).statusCode).toBe(200);
    expect((await req('GET', `/api/contacts/${x}/relationships`, a)).json()[0].label).toBe('Accountant');
    expect((await req('PATCH', `/api/contacts/${y}/relationships/${rel}`, b, { label: 'Other' })).statusCode).toBe(404);
    expect((await req('DELETE', `/api/contacts/${y}/relationships/${rel}`, a)).statusCode).toBe(200);
    expect((await req('GET', `/api/contacts/${x}/relationships`, a)).json()).toEqual([]);
  });

  it('saves the order of the side cards for contacts', async () => {
    const a = cookies[0];
    expect((await req('PUT', '/api/contacts/card-settings/side', a, { order: ['links', 'loans', 'refs', 'company'] })).statusCode).toBe(200);
    expect((await req('GET', '/api/contacts/card-settings', a)).json().side.order[0]).toBe('links');
    expect((await req('PUT', '/api/contacts/card-settings/side', a, { order: ['links', 'links'] })).statusCode).toBe(400);
    expect((await req('PUT', '/api/contacts/card-settings/side', a, { order: ['details'] })).statusCode).toBe(400);
    expect((await req('DELETE', '/api/contacts/card-settings/side', a)).statusCode).toBe(200);
  });

  it('edits a link as seen from the other person’s page', async () => {
    const a = cookies[0];
    const chris = await person(a, 'Chrisapp'), mia = await person(a, 'Miaapp');
    const rel = (await req('POST', `/api/contacts/${chris}/relationships`, a, { toId: mia, label: 'Co-applicant' })).json().id;
    let onMia = (await req('GET', `/api/contacts/${mia}/relationships`, a)).json();
    expect(onMia[0]).toMatchObject({ direction: 'in', label: 'Co-applicant' });   // shown on Mia's page as Chris: Primary applicant
    expect((await req('PATCH', `/api/contacts/${mia}/relationships/${rel}`, a, { label: 'Partner', mine: true })).statusCode).toBe(200);
    onMia = (await req('GET', `/api/contacts/${mia}/relationships`, a)).json();
    expect(onMia[0]).toMatchObject({ direction: 'out', label: 'Partner', contact_id: chris });
  });

  it('deletes an opportunity to Recently deleted, restores it, or removes it for good', async () => {
    const [a, b] = cookies;
    const who = await person(a, 'Binclient');
    const rid = (await req('POST', '/api/pipeline/leads', a, { contactId: who })).json().id;
    expect((await req('DELETE', `/api/pipeline/${rid}`, b)).statusCode).toBe(404);
    expect((await req('DELETE', `/api/pipeline/${rid}`, a)).statusCode).toBe(200);
    expect((await req('GET', `/api/pipeline/${rid}`, a)).statusCode).toBe(404);
    expect((await req('GET', `/api/pipeline?contact=${who}`, a)).json()).toEqual([]);
    const bin = (await req('GET', '/api/pipeline/bin', a)).json();
    expect(bin.find((x: any) => x.id === rid)).toMatchObject({ name: expect.stringContaining('Binclient') });
    expect((await req('GET', '/api/pipeline/bin', b)).json().some((x: any) => x.id === rid)).toBe(false);
    expect((await req('POST', `/api/pipeline/${rid}/restore`, a)).statusCode).toBe(200);
    expect((await req('GET', `/api/pipeline/${rid}`, a)).statusCode).toBe(200);
    await req('DELETE', `/api/pipeline/${rid}`, a);
    expect((await req('DELETE', `/api/pipeline/${rid}/forever`, a)).statusCode).toBe(200);
    expect((await req('GET', '/api/pipeline/bin', a)).json().some((x: any) => x.id === rid)).toBe(false);
  });

  it('deletes a contact to Recently deleted and restores them', async () => {
    const a = cookies[0];
    const id = await person(a, 'Bincontact');
    expect((await req('DELETE', `/api/contacts/${id}`, a)).statusCode).toBe(200);
    expect((await req('GET', `/api/contacts/${id}`, a)).statusCode).toBe(404);
    expect((await req('GET', '/api/contacts/bin', a)).json().some((x: any) => x.id === id)).toBe(true);
    expect((await req('POST', `/api/contacts/${id}/restore`, a)).statusCode).toBe(200);
    expect((await req('GET', `/api/contacts/${id}`, a)).statusCode).toBe(200);
  });

  it('puts co-applicants on an opportunity, and shows it on their page', async () => {
    const [a, b] = cookies;
    const chris = await person(a, 'Chrisprim'), mia = await person(a, 'Miaco');
    const rid = (await req('POST', '/api/pipeline/leads', a, { contactId: chris })).json().id;
    expect((await req('POST', `/api/pipeline/${rid}/applicants`, b, { contactId: mia })).statusCode).toBe(400);
    expect((await req('POST', `/api/pipeline/${rid}/applicants`, a, { contactId: chris })).statusCode).toBe(409);
    expect((await req('POST', `/api/pipeline/${rid}/applicants`, a, { contactId: mia })).statusCode).toBe(201);
    const onMia = (await req('GET', `/api/pipeline?contact=${mia}`, a)).json();
    expect(onMia.map((r: any) => r.id)).toEqual([rid]);
    expect(onMia[0].name).toBe(`Chrisprim Notetest${(await req('GET', `/api/contacts/${chris}`, a)).json().last_name.slice(8)} & Miaco`);
    expect((await req('GET', `/api/pipeline/${rid}`, a)).json().co.map((x: any) => x.id)).toEqual([mia]);
    expect((await req('DELETE', `/api/contacts/${mia}`, a)).statusCode).toBe(409);   // still on an opportunity
    expect((await req('DELETE', `/api/pipeline/${rid}/applicants/${mia}`, a)).statusCode).toBe(200);
    expect((await req('GET', `/api/pipeline?contact=${mia}`, a)).json()).toEqual([]);
  });

  it('shows each logged call attempt, dated, in the activity', async () => {
    const a = cookies[0];
    const who = await person(a, 'Callee');
    const rid = (await req('POST', '/api/pipeline/leads', a, { contactId: who })).json().id;
    await req('POST', `/api/pipeline/${rid}/call-attempt`, a);
    await req('POST', `/api/pipeline/${rid}/call-attempt`, a);
    const acts = (await req('GET', `/api/pipeline/${rid}/activity`, a)).json();
    expect(acts.filter((x: any) => x.kind === 'call')).toHaveLength(2);
  });
});

describe('pasted images', () => {
  // A real 1×1 PNG.
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  it('are checked, encrypted, private to their owner, and shown only to them', async () => {
    const [a, b] = cookies;
    const id = await person(a, 'Img');
    const up = await req('POST', `/api/contacts/${id}/images`, a, { mime: 'image/png', data: PNG });
    expect(up.statusCode).toBe(201);
    const img = up.json().id as string;
    const got = await req('GET', `/api/contacts/images/${img}`, a);
    expect(got.statusCode).toBe(200);
    expect(got.headers['content-type']).toBe('image/png');
    expect(got.headers['cache-control']).toBe('private, max-age=86400');
    expect(got.rawPayload.equals(Buffer.from(PNG, 'base64'))).toBe(true);
    // Someone else can't see it or add to this person; a file that isn't an image is refused.
    expect((await req('GET', `/api/contacts/images/${img}`, b)).statusCode).toBe(404);
    expect((await req('POST', `/api/contacts/${id}/images`, b, { mime: 'image/png', data: PNG })).statusCode).toBe(404);
    expect((await req('POST', `/api/contacts/${id}/images`, a, { mime: 'image/png', data: Buffer.from('<svg onload=alert(1)>').toString('base64') })).statusCode).toBe(400);
    expect((await req('POST', `/api/contacts/${id}/images`, a, { mime: 'image/gif', data: PNG })).statusCode).toBe(400);
    // Nothing of the picture is stored readable.
    const c = new pg.Client({ connectionString: env.DATABASE_URL_CONTACTS });
    await c.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.user_id', $1, true)", [uids[0]]);
      expect((await c.query(`select encode(ciphertext, 'base64') as t from contacts.image where id = $1`, [img])).rows[0].t).not.toContain(PNG.slice(0, 20));
      await c.query('commit');
    } finally { await c.end(); }
  });

  it('a note keeps only the image reference (no web address), can be just an image, and takes it when deleted for good', async () => {
    const [a] = cookies;
    const id = await person(a, 'Imgnote');
    const img = (await req('POST', `/api/contacts/${id}/images`, a, { mime: 'image/png', data: PNG })).json().id as string;
    const n = await req('POST', `/api/contacts/${id}/notes`, a, { body: `<p><img src="https://evil.example/x.png" data-s1-img="${img}" onerror="alert(1)"></p>` });
    expect(n.statusCode).toBe(201);
    const notes = (await req('GET', `/api/contacts/${id}/notes`, a)).json();
    expect(notes[0].body).toBe(`<p><img data-s1-img="${img}"></p>`);
    expect((await req('POST', `/api/contacts/${id}/notes`, a, { body: '<p><img src="https://evil.example/x.png"></p>' })).statusCode).toBe(400);   // no stored image: an empty note
    await req('POST', `/api/contacts/${id}/notes/${n.json().id}/trash`, a);
    expect((await req('GET', `/api/contacts/images/${img}`, a)).statusCode).toBe(200);    // in Recently deleted: still there
    expect((await req('DELETE', `/api/contacts/note-bin/${n.json().id}`, a)).statusCode).toBe(200);
    expect((await req('GET', `/api/contacts/images/${img}`, a)).statusCode).toBe(404);    // deleted for good: gone
  });
});
