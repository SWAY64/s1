import { describe, expect, it } from 'vitest';
import { colSlots, withoutCol, withoutRow, type Vals, propsAsText, taxReturnsText, amountOf, usableEquity, tenureMonths, isStartDate, emailHint, rentPerYear, rentalYield, hasPeriod } from './factfindVals';

// Primary (0) + two more applicants (2, 3), each with an answer of their own.
const three: Vals = {
  'app.name': 'Gypsy', 'app.more#': '2',
  'app.more.0.name': 'Chris', 'app.more.1.name': 'Alex',
  'app.rs.0': 'Married:2', 'app.rs.2': 'Married:0', 'app.cit.3': 'NZ citizen', 'app.living.2': 'Renting', 'app.living.3': 'Own home',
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
    expect(r['app.living.2']).toBe('Own home');
    expect(r['app.living.3']).toBeUndefined();
    expect(r['emp.2.type']).toBe('Not working');
    expect(r['emp.0.type']).toBe('PAYG');
    expect(r['app.rs.0']).toBe('Married:out');
    expect(r['app.name']).toBe('Gypsy');
    expect(r['deal.text']).toBe('<p>note</p>');
  });

  it('their own debts and assets go with them; the next one\'s move up; properties stay', () => {
    const r = withoutCol({ ...three, 'debt.2.list#': '1', 'debt.2.list.0.kind': 'HECS', 'debt.3.list#': '1', 'debt.3.list.0.kind': 'Car loan',
      'asset.3.own#': '1', 'asset.3.own.0.kind': 'Shares', 'asset.list#': '1', 'asset.list.0.address': '1 A St' }, 2);
    expect(r['debt.2.list.0.kind']).toBe('Car loan');
    expect(r['debt.3.list#']).toBeUndefined();
    expect(r['asset.2.own.0.kind']).toBe('Shares');
    expect(r['asset.list.0.address']).toBe('1 A St');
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

  it('writes out older property answers as free text, once', () => {
    const o = { 'asset.list#': '2', 'asset.list.0.value': '750000', 'asset.list.0.loan': 'Has a loan', 'asset.list.0.lender': 'CBA', 'asset.list.0.owing': '400000',
      'asset.list.0.title': 'a1', 'asset.list.0.inc#': '1', 'asset.list.0.inc.0.amt': '650', 'asset.list.0.inc.0.kind': 'Rent',
      'asset.list.0.note': '<p>Reno <b>2024</b></p>', 'asset.list.0.note#open': '1', 'asset.list.1.loan': 'Unencumbered', 'asset.list.1.title': 'split' };
    const out = propsAsText(o, (n) => ['Gypsy', 'Chris'][n]);
    expect(out).toEqual({ 'asset.list#': '2', '#proptext': '1', 'asset.list.0.value': '750,000', 'asset.list.0.lender': 'CBA', 'asset.list.0.owing': '400,000', 'asset.list.0.title': '100% Chris',
      'asset.list.0.inc': 'Rent $650/week', 'asset.list.0.note': '<p>Reno <b>2024</b></p>', 'asset.list.0.note#open': '1', 'asset.list.1.title': '50/50' });
    expect(propsAsText({ ...out, 'asset.list.0.value': '800000' }, () => '')['asset.list.0.value']).toBe('800000');
  });

  it('works out usable equity from typed amounts', () => {
    expect(amountOf('$750,000')).toBe(750000);
    expect(amountOf('750k')).toBe(750000);
    expect(amountOf('1.2m')).toBe(1200000);
    expect(amountOf('about 700')).toBeNull();
    expect(usableEquity('$750,000', '$400,000')).toBe(200000);
    expect(usableEquity('500k', '450k')).toBe(-50000);
    expect(usableEquity('$750,000', '')).toBeNull();
  });
});

describe('hasPeriod', () => {
  it('knows an amount typed with how often', () => {
    for (const t of ['591.17 /f', '591/w', '1,200 /m', '600pw', '600 p.w.', '300 f', '500 fortnightly', '2,000 per term', '8k pa']) expect(hasPeriod(t), t).toBe(true);
    for (const t of ['591.17', '15,000', '5k', '1.2m', 'approx 600', '80k + 20k', '']) expect(hasPeriod(t), t).toBe(false);
  });
});

describe('tenureMonths', () => {
  const now = new Date(2026, 11, 12);
  it('reads a length or a start date', () => {
    expect(tenureMonths('2yrs', now)).toBe(24);
    expect(tenureMonths('6 months', now)).toBe(6);
    expect(tenureMonths('1.5 years', now)).toBe(18);
    expect(tenureMonths('2y 3m', now)).toBe(27);
    expect(tenureMonths('18m', now)).toBe(18);
    expect(tenureMonths('3', now)).toBe(36);
    expect(tenureMonths('15/09/2026', now)).toBe(2);
    expect(tenureMonths('3/2024', now)).toBe(33);
    expect(tenureMonths('2025', now)).toBe(23);
    expect(tenureMonths('1/2027', now)).toBeNull();
    expect(tenureMonths('ages', now)).toBeNull();
    expect(isStartDate('3/2024') && isStartDate('15/03/2024') && !isStartDate('2yrs')).toBe(true);
    expect(tenureMonths('Nov 26', now)).toBe(1);
    expect(tenureMonths('11/26', now)).toBe(1);
    expect(tenureMonths('November 2025', now)).toBe(13);
    expect(tenureMonths('15/3/24', now)).toBe(32);
    expect(tenureMonths("sep '24", now)).toBe(27);
    expect(isStartDate('Nov 26') && isStartDate('11/26') && !isStartDate('nov')).toBe(true);
  });
});

describe('emailHint', () => {
  it('fixes a misspelt provider', () => {
    expect(emailHint('sarahgreen@gmial.com')).toBe('sarahgreen@gmail.com');
    expect(emailHint('sarah@oitlook.com')).toBe('sarah@outlook.com');
    expect(emailHint('sarah@gmail.con')).toBe('sarah@gmail.com');
    expect(emailHint('sarah@bigpond.net.au')).toBe(null);
    expect(emailHint('sarah@azurafinancial.com.au')).toBe(null);
  });
  it('fixes a name one letter off', () => {
    expect(emailHint('sarahgren@gmail.com', 'Sarah Green')).toBe('sarahgreen@gmail.com');
    expect(emailHint('sarah.grene@gmail.com', 'Sarah Green')).toBe('sarah.green@gmail.com');
    expect(emailHint('sarahgreen@gmail.com', 'Sarah Green')).toBe(null);
    expect(emailHint('sg1988@gmail.com', 'Sarah Green')).toBe(null);
    expect(emailHint('sarahgren@gmial.com', 'Sarah Green')).toBe('sarahgreen@gmail.com');
    // three-letter names: one letter changed, beside the other name or at an end (Sam, 13 Dec)
    expect(emailHint('samwad@outlook.com', 'Sam Way')).toBe('samway@outlook.com');
    expect(emailHint('wad.sam@outlook.com', 'Sam Way')).toBe('way.sam@outlook.com');
    expect(emailHint('samway@outlook.com', 'Sam Way')).toBe(null);
    expect(emailHint('bob.lee@gmail.com', 'Bob Lee')).toBe(null);
    expect(emailHint('swaddle88@gmail.com', 'Sam Way')).toBe(null);
    expect(emailHint('samwy@outlook.com', 'Sam Way')).toBe('samway@outlook.com');
    expect(emailHint('samwayy@outlook.com', 'Sam Way')).toBe(null);
    expect(emailHint('samwise@outlook.com', 'Sam Way')).toBe(null);
    // two-letter names (Wu): changed or swapped, beside the first name; a lone letter is an initial, left alone
    expect(emailHint('samwa@gmail.com', 'Sam Wu')).toBe('samwu@gmail.com');
    expect(emailHint('sam.uw@gmail.com', 'Sam Wu')).toBe('sam.wu@gmail.com');
    expect(emailHint('samw@gmail.com', 'Sam Wu')).toBe(null);
    expect(emailHint('samwu@gmail.com', 'Sam Wu')).toBe(null);
    expect(emailHint('awesome.sam@gmail.com', 'Sam Wu')).toBe(null);
  });
  it('leaves non-emails alone', () => {
    expect(emailHint('sarah')).toBe(null);
    expect(emailHint('')).toBe(null);
  });
});

describe('rental yield', () => {
  it('reads the rent however it is typed', () => {
    expect(rentPerYear('650/w')).toBe(33800);
    expect(rentPerYear('$650/wk rent')).toBe(33800);
    expect(rentPerYear('650 pw')).toBe(33800);
    expect(rentPerYear('650 per week')).toBe(33800);
    expect(rentPerYear('$650')).toBe(33800);
    expect(rentPerYear('1,300 per fortnight')).toBe(33800);
    expect(rentPerYear('2,800/m')).toBe(33600);
    expect(rentPerYear('$2.8k pcm')).toBe(33600);
    expect(rentPerYear('33,800 pa')).toBe(33800);
    expect(rentPerYear('$33,800')).toBe(33800);
    expect(rentPerYear('tbc')).toBeNull();
  });
  it('is the yearly rent over the value, to 2 decimals', () => {
    expect(rentalYield('1,200,000', '650/w')).toBe(2.82);
    expect(rentalYield('', '650/w')).toBeNull();
    expect(rentalYield('1.2m', 'tbc')).toBeNull();
  });
});

describe('taxReturnsText (the old Tax Return pills, for the notes)', () => {
  const name = (n: number) => ['Gypsy', 'Faith', 'Chris'][n];
  it('one line per job, with its years', () => {
    expect(taxReturnsText({ 'emp.0.taxable#tr': 'Yes', 'emp.0.taxable#fy': 'FY25', 'emp.0.taxable2#tr': 'Yes', 'emp.2.src.0.taxable#tr': 'Yes', 'emp.2.src.0.taxable#fy': 'FY' }, name))
      .toEqual(['Gypsy, tax return done: FY25, previous year', 'Chris, tax return done: latest year']);
  });
  it('nothing ticked, nothing written', () => expect(taxReturnsText({ 'emp.0.taxable#tr': '', 'emp.0.taxable': '95,000' }, name)).toEqual([]));
});
