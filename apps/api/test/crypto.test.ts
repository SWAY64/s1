import { describe, it, expect, afterEach } from 'vitest';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { config } from '../src/config.js';
import { seal, open, setKmsForTests, type Kms } from '../src/core/crypto.js';

// Envelope encryption with AWS KMS, using a stand-in for KMS (nothing here
// talks to AWS). The stand-in wraps data keys with its own master key and,
// like real KMS, refuses to unwrap if the encryption context doesn't match.
function fakeKms() {
  const master = randomBytes(32);
  const calls: { op: string; keyId: string; context: Record<string, string> }[] = [];
  const kms: Kms = {
    async generateDataKey(keyId, context) {
      calls.push({ op: 'generate', keyId, context });
      const plaintext = randomBytes(32), iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', master, iv); c.setAAD(Buffer.from(JSON.stringify(context)));
      const body = Buffer.concat([c.update(plaintext), c.final()]);
      return { plaintext, wrapped: Buffer.concat([iv, c.getAuthTag(), body]) };
    },
    async decrypt(keyId, wrapped, context) {
      calls.push({ op: 'decrypt', keyId, context });
      const d = createDecipheriv('aes-256-gcm', master, wrapped.subarray(0, 12)); d.setAAD(Buffer.from(JSON.stringify(context)));
      d.setAuthTag(wrapped.subarray(12, 28));
      return Buffer.concat([d.update(wrapped.subarray(28)), d.final()]);
    },
  };
  return { kms, calls };
}
const cfg = config as { NOTES_KMS_KEY_ID?: string };
afterEach(() => { cfg.NOTES_KMS_KEY_ID = ''; setKmsForTests(null); });

describe('Initial Call notes with the AWS KMS key', () => {
  it('uses a fresh one-time key per save, stored only in wrapped form', async () => {
    const { kms, calls } = fakeKms(); setKmsForTests(kms); cfg.NOTES_KMS_KEY_ID = 'key-123';
    const a = await seal('Salary $185k', 'rec-1');
    const b = await seal('Salary $185k', 'rec-1');
    expect(a.keyId).toBe('kms:key-123');
    expect(a.wrappedKey).toBeInstanceOf(Buffer);
    expect(a.wrappedKey!.equals(b.wrappedKey!)).toBe(false);       // new key every time
    expect(a.ciphertext.equals(b.ciphertext)).toBe(false);
    expect(a.ciphertext.toString('utf8')).not.toContain('185k');
    expect(calls[0]).toEqual({ op: 'generate', keyId: 'key-123', context: { record: 'rec-1' } });
    expect(await open(a, 'rec-1')).toBe('Salary $185k');
  });

  it('cannot be opened for a different record, or with a tampered key or text', async () => {
    const { kms } = fakeKms(); setKmsForTests(kms); cfg.NOTES_KMS_KEY_ID = 'key-123';
    const s = await seal('HECS $18k', 'rec-1');
    await expect(open(s, 'rec-2')).rejects.toThrow();
    const badKey = Buffer.from(s.wrappedKey!); badKey[30] ^= 1;
    await expect(open({ ...s, wrappedKey: badKey }, 'rec-1')).rejects.toThrow();
    const badText = Buffer.from(s.ciphertext); badText[0] ^= 1;
    await expect(open({ ...s, ciphertext: badText }, 'rec-1')).rejects.toThrow();
  });

  it('notes saved with KMS cannot be read where KMS is not configured', async () => {
    const { kms } = fakeKms(); setKmsForTests(kms); cfg.NOTES_KMS_KEY_ID = 'key-123';
    const s = await seal('x', 'rec-1');
    cfg.NOTES_KMS_KEY_ID = '';
    await expect(open(s, 'rec-1')).rejects.toThrow(/KMS key/);
  });
});
