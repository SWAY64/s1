import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { config } from '../config.js';

// Encrypts the Initial Call notes as one block (AES-256-GCM).
//
// Production (NOTES_KMS_KEY_ID set): envelope encryption with AWS KMS.
//   Each save asks KMS for a fresh one-time data key. The notes are encrypted
//   with it, and only the KMS-wrapped copy of that key is stored next to them.
//   Reading needs KMS to unwrap it, so a stolen database is unreadable, and
//   KMS keeps its own log of every unwrap.
// Development (NOTES_KEY set): one local key from .env, never used in production.
//
// Either way the ciphertext is bound to its record id, so a block can't be
// copied onto another record.
export type Sealed = { ciphertext: Buffer; iv: Buffer; tag: Buffer; keyId: string; wrappedKey: Buffer | null };

// The two KMS calls we use, so tests can stand in a fake.
export type Kms = {
  generateDataKey(keyId: string, context: Record<string, string>): Promise<{ plaintext: Buffer; wrapped: Buffer }>;
  decrypt(keyId: string, wrapped: Buffer, context: Record<string, string>): Promise<Buffer>;
};

let kms: Kms | null = null;
export function setKmsForTests(fake: Kms | null) { kms = fake; }

async function realKms(): Promise<Kms> {
  const { KMSClient, GenerateDataKeyCommand, DecryptCommand } = await import('@aws-sdk/client-kms');
  const client = new KMSClient({}); // region and credentials come from the server's own role
  return {
    async generateDataKey(keyId, context) {
      const r = await client.send(new GenerateDataKeyCommand({ KeyId: keyId, KeySpec: 'AES_256', EncryptionContext: context }));
      if (!r.Plaintext || !r.CiphertextBlob) throw new Error('KMS returned no data key');
      return { plaintext: Buffer.from(r.Plaintext), wrapped: Buffer.from(r.CiphertextBlob) };
    },
    async decrypt(keyId, wrapped, context) {
      const r = await client.send(new DecryptCommand({ KeyId: keyId, CiphertextBlob: wrapped, EncryptionContext: context }));
      if (!r.Plaintext) throw new Error('KMS returned no key');
      return Buffer.from(r.Plaintext);
    },
  };
}
const getKms = async () => (kms ??= await realKms());

const kmsKeyId = () => config.NOTES_KMS_KEY_ID || '';
const localKey = () => {
  if (!config.NOTES_KEY) throw new Error('no local notes key configured');
  return Buffer.from(config.NOTES_KEY, 'base64');
};

function encrypt(key: Buffer, plain: string, recordId: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(recordId));
  const ciphertext = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return { ciphertext, iv, tag: c.getAuthTag() };
}
function decrypt(key: Buffer, s: { ciphertext: Buffer; iv: Buffer; tag: Buffer }, recordId: string) {
  const d = createDecipheriv('aes-256-gcm', key, s.iv);
  d.setAAD(Buffer.from(recordId));
  d.setAuthTag(s.tag);
  return Buffer.concat([d.update(s.ciphertext), d.final()]).toString('utf8');
}

export async function seal(plain: string, recordId: string): Promise<Sealed> {
  const keyId = kmsKeyId();
  if (keyId) {
    const { plaintext, wrapped } = await (await getKms()).generateDataKey(keyId, { record: recordId });
    try { return { ...encrypt(plaintext, plain, recordId), keyId: 'kms:' + keyId, wrappedKey: wrapped }; }
    finally { plaintext.fill(0); } // don't leave the one-time key in memory
  }
  return { ...encrypt(localKey(), plain, recordId), keyId: 'dev-local', wrappedKey: null };
}

export async function open(s: { ciphertext: Buffer; iv: Buffer; tag: Buffer; wrappedKey?: Buffer | null }, recordId: string): Promise<string> {
  if (s.wrappedKey) {
    const keyId = kmsKeyId();
    if (!keyId) throw new Error('these notes need the KMS key, which is not configured here');
    const key = await (await getKms()).decrypt(keyId, s.wrappedKey, { record: recordId });
    try { return decrypt(key, s, recordId); } finally { key.fill(0); }
  }
  return decrypt(localKey(), s, recordId);
}
