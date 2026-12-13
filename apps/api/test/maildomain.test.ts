import { describe, it, expect } from 'vitest';
import { mailDomain, domainOk } from '../src/core/maildomain.js';

// The email domain check. DNS is replaced with fakes, so nothing here asks the internet.
const err = (code: string) => Object.assign(new Error(code), { code });
const fake = (mx: unknown, a: unknown) => ({
  resolveMx: async () => { if (mx instanceof Error) throw mx; return mx as { exchange: string; priority: number }[]; },
  resolve4: async () => { if (a instanceof Error) throw a; return a as string[]; },
}) as any;

describe('mail domain', () => {
  it('yes with a mail server', async () => expect(await mailDomain('gmail.com', fake([{ exchange: 'mx.google.com', priority: 5 }], []))).toBe('yes'));
  it('no when the domain does not exist', async () => expect(await mailDomain('gmial.com.zz', fake(err('ENOTFOUND'), err('ENOTFOUND')))).toBe('no'));
  it('no when it says it takes no mail', async () => expect(await mailDomain('x.com.au', fake([{ exchange: '.', priority: 0 }], []))).toBe('no'));
  it('yes with no mail server but a site', async () => expect(await mailDomain('x.com.au', fake(err('ENODATA'), ['1.2.3.4']))).toBe('yes'));
  it('cannot tell when DNS fails', async () => expect(await mailDomain('x.com.au', fake(err('ESERVFAIL'), []))).toBe(null));
  it('only well-formed domains are asked about', () => {
    expect(domainOk.test('azurafinancial.com.au')).toBe(true);
    expect(domainOk.test('gmail')).toBe(false);
    expect(domainOk.test('a b.com')).toBe(false);
  });
});
