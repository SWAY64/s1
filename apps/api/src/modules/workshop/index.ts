import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config, isDev } from '../../config.js';
import type { Part } from '../../core/backup.js';
import { asUser, poolFor, sql } from '../../core/db.js';
import { audit } from '../../core/audit.js';
import { requireUser } from '../../core/auth.js';
import { call, provide } from '../../core/services.js';
import { seal, open } from '../../core/crypto.js';
import { sanitizeNotes } from '../../core/sanitize.js';
import type { S1Module } from '../../core/module.js';

// Workshop: an open board per person (carried across every loan they have). The whole board is one encrypted block,
// saved as it changes. Each save is numbered so two devices can't overwrite
// each other unnoticed (the same rule as the Fact Find).
const pool = () => poolFor('workshop', config.DATABASE_URL_WORKSHOP);
const Uuid = z.string().uuid();

// What a board may hold. Anything else is refused.
// h: a height the card was pulled to (left out, it fits what's in it).
const at = { id: z.number().int().min(1).max(1e9), x: z.number().min(-1e6).max(1e6), y: z.number().min(-1e6).max(1e6), w: z.number().min(160).max(2400), h: z.number().min(60).max(4000).optional() };
const dollars = z.number().min(0).max(1e10);
const Card = z.discriminatedUnion('t', [
  z.object({ t: z.literal('text'), ...at, body: z.string().max(20_000) }).strict(),
  z.object({ t: z.literal('note'), ...at, body: z.string().max(20_000) }).strict(),
  z.object({ t: z.literal('check'), ...at, items: z.array(z.tuple([z.string().max(300), z.boolean()])).max(100) }).strict(),
  z.object({ t: z.literal('repay'), ...at, loan: dollars, rate: z.number().min(0).max(100), yrs: z.number().min(0).max(60) }).strict(),
  z.object({ t: z.literal('lvr'), ...at, price: dollars, dep: dollars }).strict(),
  // A pasted picture: one of the person's stored (encrypted) images, by id.
  z.object({ t: z.literal('image'), ...at, img: z.string().uuid() }).strict(),
]);
const Board = z.object({
  x: z.number().min(-1e6).max(1e6), y: z.number().min(-1e6).max(1e6), z: z.number().min(0.2).max(3),
  cards: z.array(Card).max(200),
}).strict();
type Board = z.infer<typeof Board>;

// The encrypted block is tied to "the workshop of this record", so it can't be
// swapped with another record's board, or with that record's call notes.
const bind = (recordId: string) => `workshop:${recordId}`;
// The same, for a person's board (the way boards are kept now).
const bindPerson = (contactId: string) => `workshop:contact:${contactId}`;
// Has anything been put on it? An empty note or tick list doesn't count.
const isFilled = (b: Board) => b.cards.some((c) => (c.t === 'text' || c.t === 'note') ? /<img/i.test(c.body) || !!c.body.replace(/<[^>]*>|&nbsp;|\s/g, '') : c.t === 'check' ? c.items.some(([x]) => x.trim()) : true);
type Tx = Parameters<Parameters<typeof asUser>[2]>[0];

// Two boards become one: the second one's cards are placed below the first's, renumbered.
function joinBoards(a: Board | null, b: Board): Board {
  if (!a) return b;
  const bottom = Math.max(0, ...a.cards.map((c) => c.y + 320));
  const top = Math.min(0, ...b.cards.map((c) => c.y));
  let next = Math.max(0, ...a.cards.map((c) => c.id)) + 1;
  const cards = [...a.cards, ...b.cards.map((c) => ({ ...c, id: next++, y: Math.min(1e6, c.y - top + bottom) }))].slice(0, 200);
  return { ...a, cards };
}
async function saveBoard(tx: Tx, uid: string, id: string, board: Board) {
  const s = await seal(JSON.stringify(board), bindPerson(id));
  const r = await tx.execute(sql`
    insert into workshop.contact_board (contact_id, owner_id, ciphertext, iv, tag, key_id, wrapped_key, filled) values (${id}, ${uid}, ${s.ciphertext}, ${s.iv}, ${s.tag}, ${s.keyId}, ${s.wrappedKey}, ${isFilled(board)})
    on conflict (contact_id) do update set filled = excluded.filled, ciphertext = excluded.ciphertext, iv = excluded.iv, tag = excluded.tag, key_id = excluded.key_id, wrapped_key = excluded.wrapped_key,
      rev = workshop.contact_board.rev + 1, updated_at = now()
    returning rev`);
  return (r.rows[0] as { rev: number }).rev;
}

export const workshopModule: S1Module = {
  name: 'workshop',
  schema: 'workshop',
  dbUrl: config.DATABASE_URL_WORKSHOP,
  sensitive: ['board'],
  async register(app: FastifyInstance) {
    // A complete copy of the user's boards, for "Download a copy" (decrypted into the file).
    provide('workshop.export', async (userId: string, arg: { ip?: string }) =>
      asUser(pool(), userId, async (tx) => {
        const sealed = (await tx.execute(sql`select record_id, ciphertext, iv, tag, wrapped_key as "wrappedKey" from workshop.board`)).rows as any[];
        const board = [];
        for (const b of sealed) board.push({ record_id: b.record_id, board: JSON.parse(await open(b, bind(b.record_id))) });
        const contact_board = [];
        for (const b of (await tx.execute(sql`select contact_id, ciphertext, iv, tag, wrapped_key as "wrappedKey" from workshop.contact_board`)).rows as any[])
          contact_board.push({ contact_id: b.contact_id, board: JSON.parse(await open(b, bindPerson(b.contact_id))) });
        await audit(tx, { userId, module: 'workshop', action: 'export', detail: { boards: board.length + contact_board.length }, ip: arg.ip });
        return { board, contact_board } as Part;
      }));

    // PREVIEW ONLY: replace the user's boards with those in a downloaded copy.
    if (isDev) provide('workshop.restore', async (userId: string, arg: { data: Part; records: Record<string, string>; people: Record<string, string>; ip?: string }) =>
      asUser(pool(), userId, async (tx) => {
        await tx.execute(sql`delete from workshop.board`);
        await tx.execute(sql`delete from workshop.contact_board`);
        let n = 0;
        for (const b of arg.data.board ?? []) {
          const id = arg.records[String(b.record_id)];
          const ok = Board.safeParse(b.board);
          if (!id || !ok.success) continue;                                        // only a proper board, for a record that came across
          const s = await seal(JSON.stringify(ok.data), bind(id));
          await tx.execute(sql`insert into workshop.board (record_id, owner_id, ciphertext, iv, tag, key_id, wrapped_key) values (${id}, ${userId}, ${s.ciphertext}, ${s.iv}, ${s.tag}, ${s.keyId}, ${s.wrappedKey})`);
          n++;
        }
        for (const b of arg.data.contact_board ?? []) {
          const id = arg.people[String(b.contact_id)];
          const ok = Board.safeParse(b.board);
          if (!id || !ok.success) continue;                                        // only a proper board, for a person who came across
          await saveBoard(tx, userId, id, ok.data);
          n++;
        }
        await audit(tx, { userId, module: 'workshop', action: 'restore', detail: { boards: n }, ip: arg.ip });
        return n;
      }));

    // A board belongs to a person. Contacts says whether they are the user's.
    const mine = async (uid: string, id: string) => call<boolean | undefined>('contacts.owns', uid, id, undefined);

    // Boards saved the old way (one per opportunity) are added to the person's
    // board the first time it's opened, re-encrypted for them, then removed.
    const moveOldBoards = async (uid: string, id: string, ip?: string) => {
      const recs = await call<string[]>('pipeline.recordIdsFor', uid, id, []);
      if (!recs.length) return;
      await asUser(pool(), uid, async (tx) => {
        const old = (await tx.execute(sql`select record_id, ciphertext, iv, tag, wrapped_key as "wrappedKey" from workshop.board where record_id in ${recs} order by updated_at desc for update`)).rows as any[];
        if (!old.length) return;
        const cur = (await tx.execute(sql`select ciphertext, iv, tag, wrapped_key as "wrappedKey" from workshop.contact_board where contact_id = ${id} for update`)).rows[0] as any;
        let board: Board | null = cur ? JSON.parse(await open(cur, bindPerson(id))) : null;
        for (const o of old) board = joinBoards(board, JSON.parse(await open(o, bind(o.record_id))));
        await saveBoard(tx, uid, id, board!);
        await tx.execute(sql`delete from workshop.board where record_id in ${old.map((o) => o.record_id)}`);
        await audit(tx, { userId: uid, module: 'workshop', action: 'move_board', entity: 'contact', entityId: id, detail: { from_records: old.map((o) => o.record_id) }, ip });
      });
    };

    // Merging two people: the board of the one going away joins the one kept.
    provide('workshop.reassignContact', async (userId: string, arg: { from: string; to: string }) =>
      asUser(pool(), userId, async (tx) => {
        const gone = (await tx.execute(sql`select ciphertext, iv, tag, wrapped_key as "wrappedKey" from workshop.contact_board where contact_id = ${arg.from} for update`)).rows[0] as any;
        if (!gone) return 0;
        const kept = (await tx.execute(sql`select ciphertext, iv, tag, wrapped_key as "wrappedKey" from workshop.contact_board where contact_id = ${arg.to} for update`)).rows[0] as any;
        const board = joinBoards(kept ? JSON.parse(await open(kept, bindPerson(arg.to))) : null, JSON.parse(await open(gone, bindPerson(arg.from))));
        await saveBoard(tx, userId, arg.to, board);
        await tx.execute(sql`delete from workshop.contact_board where contact_id = ${arg.from}`);
        return 1;
      }));
    // A person removed for good: their board goes too.
    provide('workshop.purgeFor', async (userId: string, contactId: string) =>
      asUser(pool(), userId, async (tx) => (await tx.execute(sql`delete from workshop.contact_board where contact_id = ${contactId}`)).rowCount ?? 0));

    app.get('/api/workshop/:id', { preHandler: requireUser }, async (req, reply) => {
      const id = Uuid.parse((req.params as any).id);
      const uid = req.user!.id;
      const ok = await mine(uid, id);
      if (ok === undefined) return reply.code(503).send({ error: 'contacts_unavailable' });
      if (!ok) return reply.code(404).send({ error: 'not_found' });
      await moveOldBoards(uid, id, req.ip);
      return asUser(pool(), uid, async (tx) => {
        const b = (await tx.execute(sql`select ciphertext, iv, tag, wrapped_key as "wrappedKey", rev from workshop.contact_board where contact_id = ${id}`)).rows[0] as any;
        if (!b) return { board: null, rev: 0 };
        await audit(tx, { userId: uid, module: 'workshop', action: 'read_board', entity: 'contact', entityId: id, ip: req.ip });
        const board = JSON.parse(await open(b, bindPerson(id))) as Board;
        await tx.execute(sql`update workshop.contact_board set filled = ${isFilled(board)} where contact_id = ${id} and filled is null`);
        return { board, rev: b.rev as number };
      });
    });

    // Whether there's anything on their board, for the tools row (nothing is opened). An old board not moved yet counts.
    app.get('/api/workshop/:id/filled', { preHandler: requireUser }, async (req) => {
      const id = Uuid.parse((req.params as any).id), uid = req.user!.id;
      const recs = await call<string[]>('pipeline.recordIdsFor', uid, id, []);
      return asUser(pool(), uid, async (tx) => ({
        filled: !!(await tx.execute(sql`select 1 from workshop.contact_board where contact_id = ${id} and filled is not false`)).rows.length
          || (recs.length > 0 && !!(await tx.execute(sql`select 1 from workshop.board where record_id in ${recs} limit 1`)).rows.length),
      }));
    });

    app.put('/api/workshop/:id', { preHandler: requireUser, bodyLimit: 512 * 1024 }, async (req, reply) => {
      const id = Uuid.parse((req.params as any).id);
      const b = z.object({ board: Board, rev: z.number().int().min(0).optional() }).strict().parse(req.body);
      // Text on a card is rich text: keep plain formatting only, nothing that can run or load.
      const board: Board = { ...b.board, cards: b.board.cards.map((c) => (c.t === 'text' || c.t === 'note' ? { ...c, body: sanitizeNotes(c.body) } : c)) };
      const uid = req.user!.id;
      const ok = await mine(uid, id);
      if (ok === undefined) return reply.code(503).send({ error: 'contacts_unavailable' });
      if (!ok) return reply.code(404).send({ error: 'not_found' });
      const res = await asUser(pool(), uid, async (tx) => {
        const cur = (await tx.execute(sql`select rev from workshop.contact_board where contact_id = ${id} for update`)).rows[0] as { rev: number } | undefined;
        if (b.rev !== undefined && b.rev !== (cur?.rev ?? 0)) return 'conflict' as const;   // another device saved first
        const rev = await saveBoard(tx, uid, id, board);
        await audit(tx, { userId: uid, module: 'workshop', action: 'save_board', entity: 'contact', entityId: id, ip: req.ip });
        return rev;
      });
      if (res === 'conflict') return reply.code(409).send({ error: 'conflict' });
      return { ok: true, rev: res, filled: isFilled(board), savedAt: new Date().toISOString() };
    });
  },
};
