import { describe, expect, it } from 'vitest';
import { colSlots, withoutCol, withoutRow, type Vals } from './factfindVals';

// Primary (0) + two more applicants (2, 3), each with an answer of their own.
const three: Vals = {
  'app.name': 'Gypsy', 'app.more#': '2',
  'app.more.0.name': 'Chris', 'app.more.1.name': 'Alex',
  'app.rs.0': 'Married:2', 'app.rs.2': 'Married:0', 'app.cit.3': 'NZ citizen',
  'emp.0.type': 'PAYG', 'emp.2.type': 'Self-employed', 'emp.3.type': 'Not working',
  'app.kids#': '0', 'deal.text': '<p>note</p>',
};

describe('withoutCol (removing an applicant)', () => {
  it('removing Applicant 2 keeps Applicant 3, moved up, and everything else', () => {
    const r = withoutCol(three, 2);
    expect(colSlots(r)).toEqual([0, 2]);
    expect(r['app.more.0.name']).toBe('Alex');
    expect(r['app.more.1.name']).toBeUndefined();
    expect(r['app.cit.2']).toBe('NZ citizen');
    expect(r['emp.2.type']).toBe('Not working');
    expect(r['emp.0.type']).toBe('PAYG');
    expect(r['app.rs.0']).toBe('Married:out');
    expect(r['app.name']).toBe('Gypsy');
    expect(r['deal.text']).toBe('<p>note</p>');
  });

  it('removing Applicant 3 keeps Applicant 2 as is', () => {
    const r = withoutCol(three, 3);
    expect(colSlots(r)).toEqual([0, 2]);
    expect(r['app.more.0.name']).toBe('Chris');
    expect(r['app.rs.0']).toBe('Married:2');
    expect(r['emp.2.type']).toBe('Self-employed');
    expect(r['emp.3.type']).toBeUndefined();
  });

  it('works with no dependants key at all', () => {
    const { 'app.kids#': _, ...noKids } = three;
    expect(colSlots(withoutCol(noKids, 2))).toEqual([0, 2]);
  });

  it("takes the removed person's dependants with them, keeps everyone else's", () => {
    const o: Vals = { ...three, 'app.kids#': '3',
      'app.kids.0.of': '0', 'app.kids.0.dob': '2015',
      'app.kids.1.of': '2', 'app.kids.1.dob': '2018',
      'app.kids.2.of': '3', 'app.kids.2.dob': '2020' };
    const r = withoutCol(o, 2);
    expect(r['app.kids#']).toBe('2');
    expect([r['app.kids.0.of'], r['app.kids.0.dob']]).toEqual(['0', '2015']);
    expect([r['app.kids.1.of'], r['app.kids.1.dob']]).toEqual(['2', '2020']);   // Alex's, moved up with Alex
    expect(r['app.kids.2.dob']).toBeUndefined();
  });

  it('removing the spouse place (1) leaves the others in place', () => {
    const o: Vals = { ...three, 'app.p_name': 'Sam', 'app.p_mobile': '0400', 'emp.1.type': 'PAYG' };
    const r = withoutCol(o, 1);
    expect(colSlots(r)).toEqual([0, 2, 3]);
    expect(r['app.p_name']).toBeUndefined();
    expect(r['emp.1.type']).toBeUndefined();
    expect(r['app.more.1.name']).toBe('Alex');
  });
});

describe('withoutRow', () => {
  it('moves later rows up and counts one fewer', () => {
    const r = withoutRow({ 'x#': '3', 'x.0.a': 'A', 'x.1.a': 'B', 'x.2.a': 'C', other: '1' }, 'x', 1);
    expect(r).toEqual({ 'x#': '2', 'x.0.a': 'A', 'x.1.a': 'C', other: '1' });
  });
});
