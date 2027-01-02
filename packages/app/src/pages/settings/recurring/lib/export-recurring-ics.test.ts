import type { RecurringTransaction } from '@budgero/core/browser';
import {
  buildRecurringIcs,
  buildRecurringIcsFiles,
  slugifyIcsFilename,
} from './export-recurring-ics';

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
  it('builds a Google Calendar-compatible recurring all-day VEVENT with escaping and no VALARM', () => {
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
    const unfolded = ics.replace(/\r\n /g, '');
    expect(unfolded).toContain(
      'DESCRIPTION:Amount: -$1\\,500.00\\nAccount: Checking -> Housing\\nMemo: Monthly lease\\; unit 4B\r\n'
    );
    expect(ics).not.toContain('BEGIN:VALARM');
    expect(ics).toContain('END:VCALENDAR\r\n');
  });

  it('folds long lines to at most 75 UTF-8 octets without splitting multi-byte chars', () => {
    const ics = buildRecurringIcs([
      {
        template: {
          ...baseTemplate,
          name: 'Über-long payment €€€€€€€€€€€€',
          memo: `Line 1\rLine 2\r\nLine 3\n${'é'.repeat(40)}`,
        },
        accountName: 'Checking',
        categoryName: 'Housing',
        accountLocalizer: usd,
      },
    ]);

    const encoder = new TextEncoder();
    for (const line of ics.split('\r\n')) {
      expect(encoder.encode(line).length).toBeLessThanOrEqual(75);
    }

    const unfolded = ics.replace(/\r\n /g, '');
    expect(unfolded).toContain(`Line 1\\nLine 2\\nLine 3\\n${'é'.repeat(40)}`);
  });

  it('never splits backslash escape sequences across a fold boundary', () => {
    // Pad the first description line so the escaped \n falls right on octet 74-75.
    const ics = buildRecurringIcs([
      {
        template: {
          ...baseTemplate,
          name: 'Test',
          amount: 7_990 as RecurringTransaction['amount'],
          memo: `${'x'.repeat(24)}\nAfter newline`,
          notifyDaysBefore: 0,
        },
        accountName: 'a'.repeat(47),
        categoryName: 'b'.repeat(20),
        accountLocalizer: usd,
      },
    ]);

    const encoder = new TextEncoder();
    for (const line of ics.split('\r\n')) {
      expect(encoder.encode(line).length).toBeLessThanOrEqual(75);
      expect(line.endsWith('\\')).toBe(false);
    }
  });

  it('preserves emojis while stripping zero-width chars and normalizing whitespace', () => {
    const eur = new Intl.NumberFormat('en-IE', {
      style: 'currency',
      currency: 'EUR',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

    const ics = buildRecurringIcs([
      {
        template: {
          ...baseTemplate,
          id: 19,
          name: 'Groceries.rr',
          amount: 7_990 as RecurringTransaction['amount'],
          memo: '  🎄\u00A0On\u200B\u200C\u2060\u180E the 4th → 100% 💆🏼‍♀️ 👩‍💻 👶🏻  ',
          notifyDaysBefore: 0,
        },
        accountName: '🇮🇪 IE - ACC House - 590',
        categoryName: '💸bm ☎️ Utilities - eresds - Phone',
        accountLocalizer: eur,
      },
    ]);

    const unfolded = ics.replace(/\r\n /g, '');
    expect(unfolded).toContain('SUMMARY:Payment: Groceries.rr (-€7.99)\r\n');
    expect(unfolded).toContain(
      'DESCRIPTION:Amount: -€7.99\\nAccount: 🇮🇪 IE - ACC House - 590 -> 💸bm ☎️ Utilities - eresds - Phone\\nMemo: 🎄 On the 4th → 100% 💆🏼‍♀️ 👩‍💻 👶🏻\r\n'
    );
  });

  it('guards against invalid RRULE values and non-integer VALARM triggers', () => {
    const ics = buildRecurringIcs([
      {
        template: {
          ...baseTemplate,
          id: 9,
          notifyDaysBefore: 1.5,
          schedule: {
            startDate: '2026-06-01',
            intervalUnit: 'week',
            intervalCount: 1.5,
            endDate: '2026-05-01',
            occurrenceCount: 2.5,
            metadata: { weekdays: [1, 1, 9, -1, 3, 1.5] },
          },
        },
        accountName: 'Checking',
        categoryName: 'Bills',
        accountLocalizer: usd,
      },
    ]);

    expect(ics).toContain('RRULE:FREQ=WEEKLY;BYDAY=MO,WE\r\n');
    expect(ics).not.toContain('INTERVAL=');
    expect(ics).not.toContain('UNTIL=');
    expect(ics).not.toContain('COUNT=');
    expect(ics).not.toContain('BEGIN:VALARM');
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

describe('buildRecurringIcsFiles', () => {
  it('splits exports into chunks of at most 30 events', () => {
    const items = Array.from({ length: 58 }, (_, i) => ({
      template: { ...baseTemplate, id: i + 1 },
      accountName: 'Checking',
      categoryName: 'Housing',
      accountLocalizer: usd,
    }));

    const files = buildRecurringIcsFiles(items);
    expect(files).toHaveLength(2);
    expect(files[0].filename).toBe('budgero-recurring-transactions-1.ics');
    expect(files[1].filename).toBe('budgero-recurring-transactions-2.ics');
    expect(files[0].content.match(/BEGIN:VEVENT/g)).toHaveLength(30);
    expect(files[1].content.match(/BEGIN:VEVENT/g)).toHaveLength(28);

    const single = buildRecurringIcsFiles(items.slice(0, 30));
    expect(single).toHaveLength(1);
    expect(single[0].filename).toBe('budgero-recurring-transactions.ics');
  });
});

describe('slugifyIcsFilename', () => {
  it('turns template names into safe .ics filenames', () => {
    expect(slugifyIcsFilename('Rent, Apartment #4B!')).toBe('rent-apartment-4b.ics');
    expect(slugifyIcsFilename('***')).toBe('recurring-transaction.ics');
  });
});
