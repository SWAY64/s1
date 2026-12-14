import { describe, expect, it } from 'vitest';
import { meetingTitle, outlookUrl } from './MeetingDialog';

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
    const { dayLabel } = await import('./MeetingDialog');
    expect(dayLabel('2026-12-15')).toBe('Tuesday - 15/12/2026');
  });
});
