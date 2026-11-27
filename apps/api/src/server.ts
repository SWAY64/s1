import Fastify from 'fastify';
import helmet from '@fastify/helmet';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { ZodError } from 'zod';
import { pathToFileURL } from 'node:url';
import { config, isDev } from './config.js';
import { registerAuth } from './core/auth.js';
import type { S1Module } from './core/module.js';
import { contactsModule } from './modules/contacts/index.js';
import { pipelineModule } from './modules/pipeline/index.js';

// Modules plug in here. Adding one is a line in this list.
const MODULES: S1Module[] = [contactsModule, pipelineModule];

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
    if (code >= 500) req.log.error(err);
    return reply.code(code).send({ error: code >= 500 ? 'server_error' : (err as Error).message });
  });

  await registerAuth(app);
  app.get('/api/health', async () => ({ ok: true }));

  // Each module registers in isolation: one failing to load is logged and
  // skipped, and the rest of S1 keeps working.
  for (const m of MODULES) {
    try {
      await app.register(async (scope) => m.register(scope));
    } catch (err) {
      app.log.error({ err, module: m.name }, 'module failed to load (skipped)');
    }
  }
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = await buildServer();
  await app.listen({ port: config.PORT, host: '127.0.0.1' });
}
