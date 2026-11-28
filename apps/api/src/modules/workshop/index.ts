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

// Workshop: an open board per client. The whole board is one encrypted block,
// saved as it changes. Each save is numbered so two devices can't overwrite
// each other unnoticed (the same rule as Initial Call notes).
const pool = () => poolFor('workshop', config.DATABASE_URL_WORKSHOP);
const Uuid = z.string().uuid();

// What a board may hold. Anything else is refused.
const at = { id: z.number().int().min(1).max(1e9), x: z.number().min(-1e6).max(1e6), y: z.number().min(-1e6).max(1e6), w: z.number().min(160).max(900) };
const dollars = z.number().min(0).max(1e10);
const Card = z.discriminatedUnion('t', [
  z.object({ t: z.literal('text'), ...at, body: z.string().max(20_000) }).strict(),
  z.object({ t: z.literal('note'), ...at, body: z.string().max(20_000) }).strict(),
  z.object({ t: z.literal('check'), ...at, items: z.array(z.tuple([z.string().max(300), z.boolean()])).max(100) }).strict(),
  z.object({ t: z.literal('repay'), ...at, loan: dollars, rate: z.number().min(0).max(100), yrs: z.number().min(0).max(60) }).strict(),
  z.object({ t: z.literal('lvr'), ...at, price: dollars, dep: dollars }).strict(),
]);
const Board = z.object({
  x: z.number().min(-1e6).max(1e6), y: z.number().min(-1e6).max(1e6), z: z.number().min(0.2).max(3),
  cards: z.array(Card).max(200),
}).strict();
type Board = z.infer<typeof Board>;

// The encrypted block is tied to "the workshop of this record", so it can't be
// swapped with another record's board, or with that record's call notes.
const bind = (recordId: string) => `workshop:${recordId}`;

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
        await audit(tx, { userId, module: 'workshop', action: 'export', detail: { boards: board.length }, ip: arg.ip });
        return { board } as Part;
      }));

    // PREVIEW ONLY: replace the user's boards with those in a downloaded copy.
    if (isDev) provide('workshop.restore', async (userId: string, arg: { data: Part; records: Record<string, string>; ip?: string }) =>
      asUser(pool(), userId, async (tx) => {
        await tx.execute(sql`delete from workshop.board`);
        let n = 0;
        for (const b of arg.data.board ?? []) {
          const id = arg.records[String(b.record_id)];
          const ok = Board.safeParse(b.board);
          if (!id || !ok.success) continue;                                        // only a proper board, for a record that came across
          const s = await seal(JSON.stringify(ok.data), bind(id));
          await tx.execute(sql`insert into workshop.board (record_id, owner_id, ciphertext, iv, tag, key_id, wrapped_key) values (${id}, ${userId}, ${s.ciphertext}, ${s.iv}, ${s.tag}, ${s.keyId}, ${s.wrappedKey})`);
          n++;
        }
        await audit(tx, { userId, module: 'workshop', action: 'restore', detail: { boards: n }, ip: arg.ip });
        return n;
      }));

    // A board belongs to a pipeline record. Pipeline says whether it is the user's.
    const mine = async (uid: string, id: string) => call<boolean | undefined>('pipeline.ownsRecord', uid, id, undefined);

    app.get('/api/workshop/:id', { preHandler: requireUser }, async (req, reply) => {
      const id = Uuid.parse((req.params as any).id);
      const uid = req.user!.id;
      const ok = await mine(uid, id);
      if (ok === undefined) return reply.code(503).send({ error: 'pipeline_unavailable' });
      if (!ok) return reply.code(404).send({ error: 'not_found' });
      return asUser(pool(), uid, async (tx) => {
        const b = (await tx.execute(sql`select ciphertext, iv, tag, wrapped_key as "wrappedKey", rev from workshop.board where record_id = ${id}`)).rows[0] as any;
        if (!b) return { board: null, rev: 0 };
        await audit(tx, { userId: uid, module: 'workshop', action: 'read_board', entity: 'record', entityId: id, ip: req.ip });
        return { board: JSON.parse(await open(b, bind(id))) as Board, rev: b.rev as number };
      });
    });

    app.put('/api/workshop/:id', { preHandler: requireUser, bodyLimit: 512 * 1024 }, async (req, reply) => {
      const id = Uuid.parse((req.params as any).id);
      const b = z.object({ board: Board, rev: z.number().int().min(0).optional() }).strict().parse(req.body);
      // Text on a card is rich text: keep plain formatting only, nothing that can run or load.
      const board: Board = { ...b.board, cards: b.board.cards.map((c) => (c.t === 'text' || c.t === 'note' ? { ...c, body: sanitizeNotes(c.body) } : c)) };
      const uid = req.user!.id;
      const ok = await mine(uid, id);
      if (ok === undefined) return reply.code(503).send({ error: 'pipeline_unavailable' });
      if (!ok) return reply.code(404).send({ error: 'not_found' });
      const res = await asUser(pool(), uid, async (tx) => {
        const cur = (await tx.execute(sql`select rev from workshop.board where record_id = ${id} for update`)).rows[0] as { rev: number } | undefined;
        if (b.rev !== undefined && b.rev !== (cur?.rev ?? 0)) return 'conflict' as const;   // another device saved first
        const s = await seal(JSON.stringify(board), bind(id));
        const r = await tx.execute(sql`
          insert into workshop.board (record_id, owner_id, ciphertext, iv, tag, key_id, wrapped_key) values (${id}, ${uid}, ${s.ciphertext}, ${s.iv}, ${s.tag}, ${s.keyId}, ${s.wrappedKey})
          on conflict (record_id) do update set ciphertext = excluded.ciphertext, iv = excluded.iv, tag = excluded.tag, key_id = excluded.key_id, wrapped_key = excluded.wrapped_key,
            rev = workshop.board.rev + 1, updated_at = now()
          returning rev`);
        await audit(tx, { userId: uid, module: 'workshop', action: 'save_board', entity: 'record', entityId: id, ip: req.ip });
        return (r.rows[0] as { rev: number }).rev;
      });
      if (res === 'conflict') return reply.code(409).send({ error: 'conflict' });
      return { ok: true, rev: res, savedAt: new Date().toISOString() };
    });
  },
};
