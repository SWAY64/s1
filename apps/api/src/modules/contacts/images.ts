import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.js';
import { asUser, poolFor, sql } from '../../core/db.js';
import { audit } from '../../core/audit.js';
import { requireUser } from '../../core/auth.js';
import { seal, open } from '../../core/crypto.js';
import { imageIds } from '../../core/sanitize.js';

// Images pasted into a person's notes or onto their Workshop board. The page shrinks them and
// re-draws them first (which also drops hidden photo data such as location); here each one is
// checked to really be an image, then encrypted on its own before it's stored. Only the person's
// owner can load one, and every view is logged. A note or board refers to an image by its id.
const pool = () => poolFor('contacts', config.DATABASE_URL_CONTACTS);
const Uuid = z.string().uuid();
type Tx = Parameters<Parameters<typeof asUser>[2]>[0];
export const bindImage = (id: string) => `image:${id}`;
const MAX = 3 * 1024 * 1024;

// The first bytes of each kind of image we accept (anything else is refused, whatever it calls itself).
const looksLike = (b: Buffer, mime: string) =>
  mime === 'image/png' ? b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    : mime === 'image/jpeg' ? b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
      : mime === 'image/webp' ? b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' : false;

// Notes deleted for good take their images with them.
export async function dropImagesIn(tx: Tx, html: string) {
  const ids = imageIds(html);
  if (ids.length) await tx.execute(sql`delete from contacts.image where id in ${ids}`);
}

export async function registerImages(app: FastifyInstance) {
  app.post('/api/contacts/:id/images', { preHandler: requireUser, bodyLimit: 5 * 1024 * 1024 }, async (req, reply) => {
    const id = Uuid.parse((req.params as any).id);
    const b = z.object({ mime: z.enum(['image/png', 'image/jpeg', 'image/webp']), data: z.string().max(Math.ceil(MAX / 3) * 4 + 4) }).strict().parse(req.body);
    const bytes = Buffer.from(b.data, 'base64');
    if (!bytes.length || bytes.length > MAX) return reply.code(413).send({ error: 'too_big' });
    if (!looksLike(bytes, b.mime)) return reply.code(400).send({ error: 'not_an_image' });
    const uid = req.user!.id;
    const out = await asUser(pool(), uid, async (tx) => {
      if (!(await tx.execute(sql`select 1 from contacts.contact where id = ${id}`)).rows.length) return null;
      const imgId = (await tx.execute(sql`select gen_random_uuid() as id`)).rows[0] as { id: string };
      const s = await seal(bytes.toString('base64'), bindImage(imgId.id));
      await tx.execute(sql`insert into contacts.image (id, contact_id, mime, bytes, ciphertext, iv, tag, key_id, wrapped_key)
        values (${imgId.id}, ${id}, ${b.mime}, ${bytes.length}, ${s.ciphertext}, ${s.iv}, ${s.tag}, ${s.keyId}, ${s.wrappedKey})`);
      await audit(tx, { userId: uid, module: 'contacts', action: 'add_image', entity: 'contact', entityId: id, ip: req.ip });
      return { id: imgId.id };
    });
    return out ? reply.code(201).send(out) : reply.code(404).send({ error: 'not_found' });
  });

  app.get('/api/contacts/images/:imgId', { preHandler: requireUser }, async (req, reply) => {
    const imgId = Uuid.parse((req.params as any).imgId);
    const uid = req.user!.id;
    const got = await asUser(pool(), uid, async (tx) => {
      const r = (await tx.execute(sql`select contact_id, mime, ciphertext, iv, tag, wrapped_key as "wrappedKey" from contacts.image where id = ${imgId}`)).rows[0] as
        { contact_id: string; mime: string; ciphertext: Buffer; iv: Buffer; tag: Buffer; wrappedKey: Buffer | null } | undefined;
      if (!r) return null;
      await audit(tx, { userId: uid, module: 'contacts', action: 'read_image', entity: 'contact', entityId: r.contact_id, ip: req.ip });
      return { mime: r.mime, bytes: Buffer.from(await open(r, bindImage(imgId)), 'base64') };
    });
    if (!got) return reply.code(404).send({ error: 'not_found' });
    // Kept by this browser only (never a shared cache), and only ever shown as the image it is.
    return reply.header('content-type', got.mime).header('cache-control', 'private, max-age=86400').header('x-content-type-options', 'nosniff')
      .header('content-disposition', 'inline').send(got.bytes);
  });
}
