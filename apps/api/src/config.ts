import { z } from 'zod';

// Every setting is checked at startup. Missing or weak secrets stop the server
// instead of running half-configured.
const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(4000),
  WEB_ORIGIN: z.string().url(),
  SESSION_SECRET: z.string().min(48, 'SESSION_SECRET must be at least 48 characters'),
  // Initial Call notes encryption: the AWS KMS key in production, a local key in development.
  NOTES_KMS_KEY_ID: z.string().optional().or(z.literal('')),
  NOTES_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'NOTES_KEY must be 32 bytes, base64').optional().or(z.literal('')),
  DATABASE_URL_OWNER: z.string().url().optional(),
  DATABASE_URL_CORE: z.string().url(),
  DATABASE_URL_CONTACTS: z.string().url(),
  DATABASE_URL_PIPELINE: z.string().url(),
  DATABASE_URL_WORKSHOP: z.string().url(),
  // Google sign-in. If unset, the Google routes are off (tests use the local dev sign-in).
  GOOGLE_CLIENT_ID: z.string().regex(/\.apps\.googleusercontent\.com$/).optional().or(z.literal('')),
  GOOGLE_CLIENT_SECRET: z.string().min(20).optional().or(z.literal('')),
  // Only these emails can ever sign in, even if Google lets someone through.
  ALLOWED_EMAILS: z.string().default('').transform((v) => v.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean)),
}).superRefine((c, ctx) => {
  const need = (ok: unknown, message: string) => { if (!ok) ctx.addIssue({ code: 'custom', message }); };
  need(c.NOTES_KMS_KEY_ID || c.NOTES_KEY, 'set NOTES_KMS_KEY_ID (production) or NOTES_KEY (development)');
  if (c.NODE_ENV === 'production') {
    // Production refuses to start unless every protection is switched on.
    need(c.NOTES_KMS_KEY_ID, 'production must encrypt notes with AWS KMS (NOTES_KMS_KEY_ID)');
    need(!c.NOTES_KEY, 'production must not have a local NOTES_KEY');
    need(c.WEB_ORIGIN.startsWith('https://'), 'production WEB_ORIGIN must be https');
    need(c.GOOGLE_CLIENT_ID && c.GOOGLE_CLIENT_SECRET, 'production needs Google sign-in configured');
    need(c.ALLOWED_EMAILS.length > 0, 'production needs ALLOWED_EMAILS');
    need(!c.DATABASE_URL_OWNER, 'production must not give the app the database owner login');
  }
});

export const config = Env.parse(process.env);
export const isDev = config.NODE_ENV !== 'production';
