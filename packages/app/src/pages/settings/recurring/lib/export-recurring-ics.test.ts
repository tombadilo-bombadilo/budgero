import type { RecurringTransaction } from '@budgero/core/browser';
import { buildRecurringIcs, slugifyIcsFilename } from './export-recurring-ics';

const usd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const baseTemplate: RecurringTransaction = {
  id: 7,
  budgetId: 3,
  accountId: 1,
  toAccountId: null,
  categoryId: 2,
  splits: null,
  name: 'Rent, Apartment',
  memo: 'Monthly lease; unit 4B',
  amount: 1_500_000 as RecurringTransaction['amount'],
  direction: 'outflow',
  schedule: {
    startDate: '2026-08-31',
    intervalUnit: 'month',
    intervalCount: 1,
  },
  notifyDaysBefore: 2,
  lastOccurrenceDate: null,
  active: true,
  createdAt: '2026-08-01T00:00:00.000Z',
  updatedAt: '2026-08-01T00:00:00.000Z',
};

describe('buildRecurringIcs', () => {
  it('builds a Google Calendar-compatible recurring all-day VEVENT with alarm and escaping', () => {
    const ics = buildRecurringIcs(
      [
        {
          template: baseTemplate,
          accountName: 'Checking',
          categoryName: 'Housing',
          accountLocalizer: usd,
        },
      ],
      { now: new Date('2026-12-31T12:00:00.000Z') }
    );

    expect(ics).toContain('BEGIN:VCALENDAR\r\n');
    expect(ics).toContain('DTSTAMP:20261231T120000Z\r\n');
    expect(ics).toContain('UID:budgero-recurring-3-7@budgero.app\r\n');
    expect(ics).toContain('DTSTART;VALUE=DATE:20260831\r\n');
    expect(ics).toContain('DTEND;VALUE=DATE:20260901\r\n');
    expect(ics).toContain('RRULE:FREQ=MONTHLY\r\n');
    expect(ics).toContain('SUMMARY:Payment: Rent\\, Apartment (-$1\\,500.00)\r\n');
    expect(ics).toContain(
      'DESCRIPTION:Amount: -$1\\,500.00\\nAccount: Checking -> Housing\\nMemo: Monthly lease\\; unit 4B\r\n'
    );
    expect(ics).toContain('TRIGGER:-P2D\r\n');
    expect(ics).toContain('END:VCALENDAR\r\n');
  });

  it('supports interval count, weekly BYDAY, UNTIL, COUNT, and multiple events', () => {
    const ics = buildRecurringIcs([
      {
        template: {
          ...baseTemplate,
          id: 1,
          name: 'Gym',
          memo: '',
          notifyDaysBefore: 0,
          schedule: {
            startDate: '2026-01-05',
            intervalUnit: 'week',
            intervalCount: 2,
            occurrenceCount: 10,
            metadata: { weekdays: [1, 3] },
          },
        },
        accountName: 'Checking',
        categoryName: 'Health',
        accountLocalizer: usd,
      },
      {
        template: {
          ...baseTemplate,
          id: 2,
          name: 'Insurance',
          memo: '',
          active: false,
          schedule: {
            startDate: '2026-01-01',
            intervalUnit: 'year',
            intervalCount: 1,
            endDate: '2028-01-01',
            occurrenceCount: 3,
          },
        },
        accountName: 'Checking',
        categoryName: 'Bills',
        accountLocalizer: usd,
      },
    ]);

    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(ics).toContain('RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=10\r\n');
    expect(ics).toContain('RRULE:FREQ=YEARLY;UNTIL=20280101\r\n');
    expect(ics).toContain('Status: Paused');
    expect(ics).not.toContain('BEGIN:VALARM');
  });
});

describe('slugifyIcsFilename', () => {
  it('turns template names into safe .ics filenames', () => {
    expect(slugifyIcsFilename('Rent, Apartment #4B!')).toBe('rent-apartment-4b.ics');
    expect(slugifyIcsFilename('***')).toBe('recurring-transaction.ics');
  });
});
