import { describe, expect, it } from 'vitest';
import { dobEdit, dobOf, dobShow } from './dob';

describe('contact DOB', () => {
  const y = new Date().getFullYear();
  it('reads a date, a year, a month and year, or an age', () => {
    expect(dobOf('14/07/1988')).toBe('1988-07-14');
    expect(dobOf('1988')).toBe('1988');
    expect(dobOf('07/1988')).toBe('1988-07');
    expect(dobOf('34')).toMatch(/^34y@\d{4}-\d{2}$/);
    expect(dobOf('34yrs')).toMatch(/^34y@/);
    expect(dobOf('banana')).toBe('');
  });
  it('shows the other half worked out', () => {
    expect(dobShow('1988-07-14')).toMatch(/^14 Jul 1988 · \d+$/);
    expect(dobShow('1988-07')).toMatch(/^Jul 1988 · \d+$/);
    expect(dobShow('1988')).toBe(`1988 · ~${y - 1988 - (new Date() < new Date(y, 6, 1) ? 1 : 0)}`);
    expect(dobShow(dobOf('34'))).toBe(`~${y - 34} · 34`);
    expect(dobEdit('1988-07-14')).toBe('14/07/1988');
    expect(dobEdit(dobOf('34'))).toBe('34yrs');
  });
});
