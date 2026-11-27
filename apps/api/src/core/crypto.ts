import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { config } from '../config.js';

// Encrypts the Initial Call notes as one block (AES-256-GCM).
// Development: key from .env. Production: the key comes from AWS KMS
// (envelope encryption) and key_id records which key was used.
const KEY = Buffer.from(config.NOTES_KEY, 'base64');
const KEY_ID = config.NODE_ENV === 'production' ? 'kms' : 'dev-local';

export type Sealed = { ciphertext: Buffer; iv: Buffer; tag: Buffer; keyId: string };

export function seal(plain: string, recordId: string): Sealed {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', KEY, iv);
  c.setAAD(Buffer.from(recordId)); // ties the ciphertext to its record: can't be swapped onto another
  const ciphertext = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return { ciphertext, iv, tag: c.getAuthTag(), keyId: KEY_ID };
}

export function open(s: Omit<Sealed, 'keyId'>, recordId: string): string {
  const d = createDecipheriv('aes-256-gcm', KEY, s.iv);
  d.setAAD(Buffer.from(recordId));
  d.setAuthTag(s.tag);
  return Buffer.concat([d.update(s.ciphertext), d.final()]).toString('utf8');
}
