import { z } from 'zod';

// Every setting is checked at startup. Missing or weak secrets stop the server
// instead of running half-configured.
const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(4000),
  WEB_ORIGIN: z.string().url(),
  SESSION_SECRET: z.string().min(48, 'SESSION_SECRET must be at least 48 characters'),
  NOTES_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'NOTES_KEY must be 32 bytes, base64'),
  DATABASE_URL_OWNER: z.string().url().optional(),
  DATABASE_URL_CORE: z.string().url(),
  DATABASE_URL_CONTACTS: z.string().url(),
  DATABASE_URL_PIPELINE: z.string().url(),
  // Google sign-in. If unset, the Google routes are off (tests use the local dev sign-in).
  GOOGLE_CLIENT_ID: z.string().regex(/\.apps\.googleusercontent\.com$/).optional().or(z.literal('')),
  GOOGLE_CLIENT_SECRET: z.string().min(20).optional().or(z.literal('')),
  // Only these emails can ever sign in, even if Google lets someone through.
  ALLOWED_EMAILS: z.string().default('').transform((v) => v.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean)),
});

export const config = Env.parse(process.env);
export const isDev = config.NODE_ENV !== 'production';
