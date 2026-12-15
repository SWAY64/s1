import { describe, expect, it } from 'vitest';
import { meetingTitle, outlookUrl } from './meeting';

describe('meeting', () => {
  it('titles one applicant by full name, several by first names', () => {
    expect(meetingTitle(['Belinda Condon'])).toBe('Lending Session | Belinda Condon');
    expect(meetingTitle(['Belinda Condon', 'Mark Condon'])).toBe('Lending Session | Belinda & Mark');
  });
  it('builds the Outlook link with time, note and invitees', () => {
    const start = new Date('2026-12-15T10:00:00+10:00');
    const u = new URL(outlookUrl({ subject: 'Lending Session | Belinda Condon', start, mins: 60, body: ' Bring payslips ', to: ['a@x.com', 'b@y.com'] }));
    expect(u.origin + u.pathname).toBe('https://outlook.office.com/calendar/0/deeplink/compose');
    expect(u.searchParams.get('subject')).toBe('Lending Session | Belinda Condon');
    expect(u.searchParams.get('startdt')).toBe('2026-12-15T00:00:00.000Z');
    expect(u.searchParams.get('enddt')).toBe('2026-12-15T01:00:00.000Z');
    expect(u.searchParams.get('body')).toBe('Bring payslips');
    expect(u.searchParams.get('to')).toBe('a@x.com,b@y.com');
  });
  it('leaves out an empty note and no invitees', () => {
    const u = new URL(outlookUrl({ subject: 'X', start: new Date(), mins: 30, body: '  ', to: [] }));
    expect(u.searchParams.has('body')).toBe(false);
    expect(u.searchParams.has('to')).toBe(false);
  });
});

describe('meeting date', () => {
  it('shows the day', async () => {
    const { dayLabel } = await import('./meeting');
    expect(dayLabel('2026-12-15')).toBe('Tuesday - 15/12/2026');
  });
});

describe('meeting note', () => {
  it('reads times the Aussie way', async () => {
    const { timeLabel, lenLabel } = await import('./meeting');
    expect(timeLabel('14:30')).toBe('2:30pm');
    expect(timeLabel('00:15')).toBe('12:15am');
    expect(timeLabel('10:00')).toBe('10am');
    expect(timeLabel('12:00')).toBe('12pm');
    expect(lenLabel(30)).toBe('30mins');
    expect(lenLabel(60)).toBe('1hr');
    expect(lenLabel(90)).toBe('1.5hrs');
    const { noteDay } = await import('./meeting');
    expect(noteDay('2026-12-15')).toBe('<b>Tuesday</b> - 15 Dec 26');
  });
});

describe('meeting time zones', () => {
  it('turns a state time into the right moment, and reads it in Brisbane', async () => {
    const { startIn, clockIn, zoneOf } = await import('./meeting');
    expect(startIn('2026-12-15', '10:00', 'QLD').toISOString()).toBe('2026-12-15T00:00:00.000Z');
    expect(startIn('2026-12-15', '10:00', 'NSW').toISOString()).toBe('2026-12-14T23:00:00.000Z');   // daylight saving
    expect(startIn('2026-06-15', '10:00', 'NSW').toISOString()).toBe('2026-06-15T00:00:00.000Z');   // winter
    expect(clockIn(startIn('2026-12-15', '10:00', 'NSW'), 'QLD')).toBe('9am');
    expect(clockIn(startIn('2026-12-15', '10:00', 'WA'), 'QLD')).toBe('12pm');
    expect(clockIn(startIn('2026-12-15', '10:00', 'SA'), 'QLD')).toBe('9:30am');
    expect(zoneOf('vic')).toBe('VIC');
    expect(zoneOf(null)).toBe('QLD');
  });
});

describe('docs back by', () => {
  it('is two days before, across months and years', async () => {
    const { docsBackBy, shortWhen } = await import('./meeting');
    expect(docsBackBy('2026-12-15')).toBe('2026-12-13');
    expect(docsBackBy('2027-01-01')).toBe('2026-12-30');
    expect(shortWhen('2026-12-15', '10:00')).toBe('Tue 15/12/26, 10am');
    expect(shortWhen('2026-12-15')).toBe('Tue 15/12/26');
  });
});

describe('time dropdown', () => {
  it('goes to and from the 12-hour clock', async () => {
    const { CLOCKS, clock12, clock24, repick } = await import('./meeting');
    expect([repick('', '2:15'), repick('10:30', '2:15'), repick('19:00', '7:30'), repick('14:15', '9:00')]).toEqual(['14:15', '14:15', '19:30', '09:00']);
    expect([CLOCKS.length, new Set(CLOCKS).size, CLOCKS[0], CLOCKS[20], CLOCKS[47]]).toEqual([48, 48, '7:00', '12:00', '6:45']);
    for (const t of ['00:15', '07:00', '11:45', '12:00', '14:30', '23:45']) { const c = clock12(t); expect(clock24(c.clock, c.pm)).toBe(t); }
    expect(['7:00', '11:45', '12:00', '2:30', '6:45'].map((c) => clock24(c))).toEqual(['07:00', '11:45', '12:00', '14:30', '18:45']);
  });
});
