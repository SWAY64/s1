import Fastify from 'fastify';
import helmet from '@fastify/helmet';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { z, ZodError } from 'zod';
import { config, isDev } from './config.js';
import { registerAuth, requireUser } from './core/auth.js';
import { registerBackup } from './core/backup.js';
import { registerAddress } from './core/address.js';
import { registerMailDomain } from './core/maildomain.js';
import { inspectFile, importKinds } from './core/inspect.js';
import { poolFor } from './core/db.js';
import type { S1Module } from './core/module.js';
import { call } from './core/services.js';
import { contactsModule } from './modules/contacts/index.js';
import { pipelineModule } from './modules/pipeline/index.js';
import { workshopModule } from './modules/workshop/index.js';

// Modules plug in here. Adding one is a line in this list.
const MODULES: S1Module[] = [contactsModule, pipelineModule, workshopModule];

export async function buildServer() {
  const app = Fastify({
    logger: { level: isDev ? 'info' : 'warn', redact: ['req.headers.cookie', 'req.headers.authorization'] },
    trustProxy: !isDev,
    bodyLimit: 256 * 1024,
  });

  await app.register(helmet, {
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    hsts: !isDev,
  });
  await app.register(cookie, { secret: config.SESSION_SECRET });
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute' });

  // State-changing requests must come from S1's own web app (blocks cross-site requests).
  app.addHook('onRequest', async (req, reply) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const origin = req.headers.origin;
      if (origin && origin !== config.WEB_ORIGIN) return reply.code(403).send({ error: 'bad_origin' });
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) return reply.code(400).send({ error: 'invalid', issues: err.issues.map((i) => i.message) });
    const code = (err as any).statusCode ?? 500;
    // A database error can quote the row it refused. Log what failed and where,
    // never the row itself, so client details can't end up in the server log.
    if (code >= 500) {
      const e = err as any;
      req.log.error(e.severity ? { db: { code: e.code, message: e.message, table: e.table, column: e.column, constraint: e.constraint }, stack: e.stack } : err);
    }
    return reply.code(code).send({ error: code >= 500 ? 'server_error' : (err as Error).message });
  });

  await registerAuth(app);
  // Liveness: the process is up.
  app.get('/api/health', async () => ({ ok: true }));
  // Readiness: every module's own database login can actually connect and query.
  // Reports only which part failed, never why (no connection details leak).
  app.get('/api/ready', async (_req, reply) => {
    const checks: [string, string][] = [['core', config.DATABASE_URL_CORE], ...MODULES.map((m): [string, string] => [m.name, m.dbUrl])];
    const failed: string[] = [];
    for (const [name, url] of checks) {
      try { await poolFor(name, url).query('select 1'); } catch (err) { app.log.error({ err, part: name }, 'readiness check failed'); failed.push(name); }
    }
    if (!failed.length) return { ok: true };
    // Only the server itself (the install script) is told which part failed.
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(_req.ip);
    return reply.code(503).send(local ? { ok: false, failed } : { ok: false });
  });

  // Each module registers in isolation: one failing to load is logged and
  // skipped, and the rest of S1 keeps working.
  for (const m of MODULES) {
    try {
      await app.register(async (scope) => m.register(scope));
    } catch (err) {
      app.log.error({ err, module: m.name }, 'module failed to load (skipped)');
    }
  }

  await registerBackup(app);
  await registerAddress(app);
  await registerMailDomain(app);

  // Search: people from Contacts, each with their records from the Pipeline.
  // The core only joins the two answers; each module searches its own data.
  app.get('/api/search', { preHandler: requireUser }, async (req) => {
    const { q, badge } = z.object({ q: z.string().trim().min(2).max(80), badge: z.string().max(20).optional() }).parse(req.query);
    const uid = req.user!.id;
    const people = await call<{ id: string }[]>('contacts.search', uid, { q, badge }, []);
    const records = await call<Record<string, unknown[]>>('pipeline.recordsFor', uid, people.map((p) => p.id), {});
    return people.map((p) => ({ ...p, records: records[p.id] ?? [] }));
  });

  // Many names at once: who could each one be? Used when importing a batch of
  // Fact Find documents, to line each document up with a person.
  app.post('/api/search/match', { preHandler: requireUser }, async (req) => {
    const { names } = z.object({ names: z.array(z.string().max(160)).max(600) }).strict().parse(req.body);
    const uid = req.user!.id;
    const out: Record<string, { id: string }[]> = {};
    for (const raw of new Set(names)) {
      const q = raw.trim();
      out[raw] = q.length >= 2 ? await call<{ id: string }[]>('contacts.search', uid, { q, limit: 4 }, []) : [];
    }
    const ids = [...new Set(Object.values(out).flat().map((p) => p.id))];
    const records = await call<Record<string, { hasNotes?: boolean }[]>>('pipeline.recordsFor', uid, ids, {});
    // hasNotes: they already have a Fact Find (or old notes still waiting to move onto them).
    const noted = new Set(await call<string[]>('contacts.hasFactFind', uid, ids, []));
    return Object.fromEntries(Object.entries(out).map(([k, people]) => [k, people.map((p) => ({ ...p, records: records[p.id] ?? [], hasNotes: noted.has(p.id) || (records[p.id] ?? []).some((r) => r.hasNotes) }))]));
  });

  // Import, step one: work out what a dropped file holds. Reads only; each
  // part is then previewed and imported by the module that owns that kind.
  app.post('/api/import/inspect', { preHandler: requireUser, bodyLimit: 5 * 1024 * 1024 }, async (req) => {
    const { csv } = z.object({ csv: z.string().min(1).max(4_000_000) }).strict().parse(req.body);
    return { ...inspectFile(csv), kinds: importKinds().map(({ key, label, to, order }) => ({ key, label, to, order })) };
  });
  return app;
}
