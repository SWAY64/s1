import { describe, expect, it } from 'vitest';
import { vCompany, vcard, vcardName } from './vcard';

describe('vcard', () => {
  it('puts the house after the first name', () => {
    const out = vcard({ first: 'Belinda', last: 'Condon' }, null);
    expect(out).toContain('N:Condon;Belinda 🏡;;;\r\n');
    expect(out).toContain('FN:Belinda 🏡 Condon\r\n');
    expect(out.startsWith('BEGIN:VCARD\r\nVERSION:3.0')).toBe(true);
    expect(out.endsWith('END:VCARD\r\n')).toBe(true);
  });
  it('makes Company the referrer first name and their company', () => {
    expect(vCompany({ first: 'Jane', business: 'Smith Realty' }, 'Own Co')).toBe('Jane - Smith Realty');
    expect(vCompany({ first: 'Jane', business: null }, 'Own Co')).toBe('Jane');
    expect(vCompany(null, 'Own Co')).toBe('Own Co');
    expect(vCompany(null, null)).toBe('');
    expect(vcard({ first: 'A', last: 'B' }, { first: 'Jane', business: 'Smith; Co' })).toContain('ORG:Jane - Smith\\; Co\r\n');
  });
  it('carries phones, emails, place and birthday without repeats', () => {
    const out = vcard({ first: 'A', last: 'B', mobile: '0412 345 678', email: 'a@b.com', birthday: '1990-05-02',
      suburb: 'Paddington', state: 'QLD', extra: [{ kind: 'phone', value: '0412345678' }, { kind: 'email', value: 'A@B.com' }, { kind: 'email', value: 'work@b.com' }] }, null);
    expect(out.match(/^TEL/gm)).toHaveLength(1);
    expect(out.match(/^EMAIL/gm)).toHaveLength(2);
    expect(out).toContain('ADR;TYPE=HOME:;;;Paddington;QLD;;Australia');
    expect(out).toContain('BDAY:1990-05-02');
  });
  it('names the file after the person', () => {
    expect(vcardName('Belinda', 'Condon')).toBe('Belinda Condon.vcf');
    expect(vcardName(' ', '')).toBe('Contact.vcf');
  });
});
