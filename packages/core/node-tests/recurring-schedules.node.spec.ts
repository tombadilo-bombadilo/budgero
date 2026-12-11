/**
 * Characterization tests for recurring schedule generation and reminder
 * candidates: daily and weekly units (incl. interval > 1), end dates and
 * occurrence counts, the backfill fast-forward, month/year boundaries, DST
 * dates, schedule normalisation and listNotificationCandidates.
 *
 * "Today" is pinned with setClock at 06:00 UTC, which is the same calendar day
 * in every zone from UTC-10 to UTC+13, so the results do not depend on TZ.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseAdapter, NodeSqlJsAdapter, ServiceManager, asMilli, setClock } from '../src';
import type { RecurringSchedule } from '../src/services/recurring/types';

/** 06:00 UTC on the given day (same local date from UTC-10 to UTC+13). */
const at = (iso: string) => Date.parse(`${iso}T06:00:00Z`);

afterEach(() => setClock(null));

async function setup(today: string) {
  setClock(at(today));
  const adapter = await NodeSqlJsAdapter.create();
  const sm = new ServiceManager();
  await sm.initialize(adapter as DatabaseAdapter);
  const services = sm.getServices();
  const budgetId = await services.budgets.createBudget({
    name: 'Schedules',
    display_currency: 'USD',
    badge_icon: 'dollar',
    number_format: '123,456.78',
    create_default_categories: true,
  });
  const account = await services.accounts.createAccount(
    'Checking',
    budgetId,
    'checking',
    'USD',
    asMilli(0),
    {},
    true
  );
  const groupId = services.categories.addCategoryGroup('Bills Group', budgetId);
  const categoryId = services.categories.addCategory(groupId, budgetId, 'Utilities');
  return { services, budgetId, account, categoryId };
}

type Env = Awaited<ReturnType<typeof setup>>;

function create(
  env: Env,
  schedule: RecurringSchedule,
  extra: { name?: string; notifyDaysBefore?: number; active?: boolean; budgetId?: number } = {}
) {
  return env.services.recurring.createRecurringTransaction({
    budgetId: extra.budgetId ?? env.budgetId,
    accountId: env.account.ID,
    categoryId: env.categoryId,
    name: extra.name ?? 'Bill',
    amount: asMilli(25_000),
    direction: 'outflow',
    schedule,
    notifyDaysBefore: extra.notifyDaysBefore,
    active: extra.active,
  });
}

function dueDates(env: Env, templateId: number, toDate?: string): string[] {
  return env.services.recurring
    .listOccurrences(env.budgetId, toDate ? { toDate } : {})
    .filter((o) => o.recurringTransactionId === templateId)
    .map((o) => o.dueDate);
}

describe('weekly schedules', () => {
  it('every week crosses a month end and the US/EU DST dates on fixed UTC days', async () => {
    const env = await setup('2026-03-02');
    // 2026-03-08 (US) and 2026-03-29 (EU) are DST switch days.
    const template = await create(env, {
      startDate: '2026-03-01',
      intervalUnit: 'week',
      endDate: '2026-04-12',
    });
    expect(dueDates(env, template.id)).toEqual([
      '2026-03-01',
      '2026-03-08',
      '2026-03-15',
      '2026-03-22',
      '2026-03-29',
      '2026-04-05',
      '2026-04-12', // end date is inclusive
    ]);
    expect(env.services.recurring.getRecurringTransaction(template.id).lastOccurrenceDate).toBe(
      '2026-04-12'
    );
  });

  it('every second week crosses the year boundary and stops at occurrenceCount', async () => {
    const env = await setup('2026-12-10');
    const template = await create(env, {
      startDate: '2026-12-17',
      intervalUnit: 'week',
      intervalCount: 2,
      occurrenceCount: 4,
    });
    expect(dueDates(env, template.id)).toEqual([
      '2026-12-17',
      '2026-12-31',
      '2027-01-14',
      '2027-01-28',
    ]);
  });

  it('keeps only the first weekday in metadata and fills the anchors from the start date', async () => {
    const env = await setup('2026-03-02');
    const template = await create(env, {
      startDate: '2026-03-04', // a Wednesday
      intervalUnit: 'week',
      intervalCount: 0, // clamped to 1
      metadata: { weekdays: [3, 5, 1] },
    });
    expect(template.schedule).toEqual({
      startDate: '2026-03-04',
      intervalUnit: 'week',
      intervalCount: 1,
      endDate: null,
      occurrenceCount: null,
      metadata: { weekdays: [3], anchorDay: 4, anchorMonth: 2, weekday: 3 },
    });
    expect(dueDates(env, template.id, '2026-03-31')).toEqual([
      '2026-03-04',
      '2026-03-11',
      '2026-03-18',
      '2026-03-25',
    ]);
  });
});

describe('daily schedules', () => {
  it('every third day crosses February in a non-leap year and ends on the end date', async () => {
    const env = await setup('2026-02-20');
    const template = await create(env, {
      startDate: '2026-02-26',
      intervalUnit: 'day',
      intervalCount: 3,
      endDate: '2026-03-10',
    });
    expect(dueDates(env, template.id)).toEqual([
      '2026-02-26',
      '2026-03-01',
      '2026-03-04',
      '2026-03-07',
      '2026-03-10',
    ]);
  });

  it('every day includes 29 February in a leap year and stops at occurrenceCount', async () => {
    const env = await setup('2028-02-20');
    const template = await create(env, {
      startDate: '2028-02-27',
      intervalUnit: 'day',
      occurrenceCount: 4,
    });
    expect(dueDates(env, template.id)).toEqual([
      '2028-02-27',
      '2028-02-28',
      '2028-02-29',
      '2028-03-01',
    ]);
  });

  it('an open-ended daily series fills every day up to the end of the 6-month horizon', async () => {
    const env = await setup('2026-03-02');
    const template = await create(env, { startDate: '2026-03-02', intervalUnit: 'day' });
    const dates = dueDates(env, template.id);
    // 2026-03-02 .. 2026-09-30 (horizon = end of the month six months ahead).
    expect(dates).toHaveLength(213);
    expect(dates[0]).toBe('2026-03-02');
    expect(dates.at(-1)).toBe('2026-09-30');
    expect(new Set(dates).size).toBe(213);
  });

  it('removes weekday metadata from non-week schedules', async () => {
    const env = await setup('2026-03-02');
    const template = await create(env, {
      startDate: '2026-03-02',
      intervalUnit: 'day',
      intervalCount: 7.9, // truncated to 7
      endDate: '2026-03-20',
      metadata: { weekdays: [1, 2] },
    });
    expect(template.schedule.intervalCount).toBe(7);
    expect(template.schedule.metadata).toEqual({ anchorDay: 2, anchorMonth: 2, weekday: 1 });
    expect(dueDates(env, template.id)).toEqual(['2026-03-02', '2026-03-09', '2026-03-16']);
  });
});

describe('backfill fast-forward', () => {
  it('skips history older than 30 days before today and keeps the weekly rhythm', async () => {
    const env = await setup('2026-03-02');
    // Wednesdays from 2025-01-01; the backfill threshold is 2026-01-31.
    const template = await create(env, { startDate: '2025-01-01', intervalUnit: 'week' });
    const dates = dueDates(env, template.id, '2026-03-31');
    expect(dates).toEqual([
      '2026-02-04',
      '2026-02-11',
      '2026-02-18',
      '2026-02-25',
      '2026-03-04',
      '2026-03-11',
      '2026-03-18',
      '2026-03-25',
    ]);
  });

  it('creates no occurrence when the end date passed during the fast-forward', async () => {
    const env = await setup('2026-03-02');
    const template = await create(env, {
      startDate: '2025-01-01',
      intervalUnit: 'week',
      endDate: '2025-06-01',
    });
    expect(dueDates(env, template.id)).toEqual([]);
    expect(
      env.services.recurring.getRecurringTransaction(template.id).lastOccurrenceDate
    ).toBeNull();
  });

  it('creates no occurrence when occurrenceCount ran out during the fast-forward', async () => {
    const env = await setup('2026-03-02');
    const template = await create(env, {
      startDate: '2025-12-01',
      intervalUnit: 'day',
      intervalCount: 10,
      occurrenceCount: 3,
    });
    expect(dueDates(env, template.id)).toEqual([]);
  });

  it('counts fast-forwarded dates against occurrenceCount', async () => {
    const env = await setup('2026-03-02');
    // Series: 01-01, 01-15, 01-29 (skipped, < 2026-01-31), 02-12, 02-26, ...
    const template = await create(env, {
      startDate: '2026-01-01',
      intervalUnit: 'week',
      intervalCount: 2,
      occurrenceCount: 5,
    });
    expect(dueDates(env, template.id)).toEqual(['2026-02-12', '2026-02-26']);
  });
});

describe('month and year schedules', () => {
  it('a month schedule anchored on the 31st clamps to short months and returns to 31', async () => {
    const env = await setup('2026-01-10');
    const template = await create(env, {
      startDate: '2026-01-31',
      intervalUnit: 'month',
      occurrenceCount: 5,
    });
    expect(dueDates(env, template.id)).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
      '2026-05-31',
    ]);
  });

  it('a yearly schedule on 29 February falls on 28 February in common years', async () => {
    const env = await setup('2028-02-01');
    const template = await create(env, {
      startDate: '2028-02-29',
      intervalUnit: 'year',
      occurrenceCount: 3,
    });
    expect(dueDates(env, template.id, '2033-01-01')).toEqual([
      '2028-02-29',
      '2029-02-28',
      '2030-02-28',
    ]);
  });
});

describe('schedule validation', () => {
  it('rejects a missing schedule, an unknown unit, bad dates and bad counts', async () => {
    const env = await setup('2026-03-02');
    const cases: [unknown, string][] = [
      [undefined, 'Schedule is required'],
      [{ startDate: '2026-03-02', intervalUnit: 'hour' }, 'Unsupported interval unit'],
      [{ startDate: '', intervalUnit: 'day' }, 'Missing schedule.startDate'],
      [{ startDate: 'nope', intervalUnit: 'day' }, 'Invalid schedule.startDate: nope'],
      [
        { startDate: '2026-03-02', intervalUnit: 'day', endDate: '2026-03-01' },
        'End date must be on or after the start date',
      ],
      [
        { startDate: '2026-03-02', intervalUnit: 'day', occurrenceCount: 0 },
        'Occurrence count must be a positive whole number',
      ],
    ];
    for (const [schedule, message] of cases) {
      await expect(create(env, schedule as RecurringSchedule)).rejects.toThrow(message);
    }
    expect(env.services.recurring.listRecurringTransactions(env.budgetId, true)).toEqual([]);
  });
});

describe('listNotificationCandidates', () => {
  async function seeded() {
    const env = await setup('2026-03-02');
    const otherBudget = await env.services.budgets.createBudget({
      name: 'Other',
      display_currency: 'USD',
      badge_icon: 'dollar',
      number_format: '123,456.78',
      create_default_categories: false,
    });
    const soon = await create(
      env,
      {
        startDate: '2026-03-05',
        intervalUnit: 'month',
      },
      { name: 'Soon', notifyDaysBefore: 3 }
    );
    const later = await create(
      env,
      {
        startDate: '2026-03-10',
        intervalUnit: 'month',
      },
      { name: 'Later' }
    );
    const weekly = await create(
      env,
      {
        startDate: '2026-02-10',
        intervalUnit: 'week',
      },
      { name: 'Weekly' }
    );
    const paused = await create(
      env,
      {
        startDate: '2026-02-20',
        intervalUnit: 'month',
      },
      { name: 'Paused', active: false }
    );
    const elsewhere = await create(
      env,
      {
        startDate: '2026-02-25',
        intervalUnit: 'month',
      },
      { name: 'Elsewhere', budgetId: otherBudget }
    );
    return { env, otherBudget, soon, later, weekly, paused, elsewhere };
  }

  const view = (rows: { template: { name: string }; dueDate: string; budgetId: number }[]) =>
    rows.map((row) => `${row.template.name}@${row.dueDate}`);

  it('returns scheduled, unnotified occurrences inside the notice window, oldest first', async () => {
    const { env } = await seeded();
    const rows = env.services.recurring.listNotificationCandidates('2026-03-02', env.budgetId);
    expect(view(rows)).toEqual([
      'Weekly@2026-02-10',
      'Weekly@2026-02-17',
      'Weekly@2026-02-24',
      'Soon@2026-03-05', // due in 3 days, notifyDaysBefore = 3
    ]);
    expect(rows.every((row) => row.status === 'scheduled' && row.notifiedAt === null)).toBe(true);
  });

  it('drops notified and skipped occurrences and those more than a month old', async () => {
    const { env, weekly } = await seeded();
    await env.services.recurring.markOccurrenceNotified({
      recurringTransactionId: weekly.id,
      dueDate: '2026-02-17',
    });
    await env.services.recurring.skipOccurrence({
      recurringTransactionId: weekly.id,
      dueDate: '2026-02-24',
    });
    expect(
      view(env.services.recurring.listNotificationCandidates('2026-03-02', env.budgetId))
    ).toEqual(['Weekly@2026-02-10', 'Soon@2026-03-05']);

    // Reference 2026-03-20: the window starts at 2026-02-20, so 02-10 is gone.
    const later = env.services.recurring.listNotificationCandidates('2026-03-20', env.budgetId);
    // Ordered by due date only; the order of two rows on the same day is not fixed.
    expect(later.map((row) => row.dueDate)).toEqual([
      '2026-03-03',
      '2026-03-05',
      '2026-03-10',
      '2026-03-10',
      '2026-03-17',
    ]);
    expect(view(later).sort()).toEqual([
      'Later@2026-03-10',
      'Soon@2026-03-05',
      'Weekly@2026-03-03',
      'Weekly@2026-03-10',
      'Weekly@2026-03-17',
    ]);
  });

  it('without a budget id lists every budget, but only rows already materialized', async () => {
    const { env, otherBudget } = await seeded();
    const rows = env.services.recurring.listNotificationCandidates('2026-03-02');
    expect(view(rows)).toEqual([
      'Weekly@2026-02-10',
      'Weekly@2026-02-17',
      'Weekly@2026-02-24',
      'Elsewhere@2026-02-25',
      'Soon@2026-03-05',
    ]);
    expect(rows.find((row) => row.template.name === 'Elsewhere')!.budgetId).toBe(otherBudget);
  });

  it('rejects a bad reference date', async () => {
    const { env } = await seeded();
    expect(() => env.services.recurring.listNotificationCandidates('', env.budgetId)).toThrow(
      'Missing referenceDate'
    );
  });
});

describe('foreign-currency recurring transfers', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('network disabled in this spec')))
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function transferTo(currency: string) {
    const env = await setup('2026-03-02');
    const { services, budgetId, account } = env;
    const destination = await services.accounts.createAccount(
      `${currency} savings`,
      budgetId,
      'savings',
      currency,
      asMilli(0)
    );
    const template = await services.recurring.createRecurringTransaction({
      budgetId,
      accountId: account.ID,
      toAccountId: destination.ID,
      name: 'Move',
      amount: asMilli(100_000),
      direction: 'outflow',
      schedule: { startDate: '2026-03-05', intervalUnit: 'month' },
    });
    const ready = () =>
      services.recurring.markOccurrenceReady({
        recurringTransactionId: template.id,
        dueDate: '2026-03-05',
        transferId: `move-${currency}`,
      });
    const leg = (id: number) => {
      const t = services.transactions.getTransactionByID(id);
      return {
        account: t.AccountID,
        date: t.Date,
        transferId: t.TransferID,
        inNative: t.InflowNative,
        outNative: t.OutflowNative,
        inConv: t.InflowConverted,
        outConv: t.OutflowConverted,
      };
    };
    return { ...env, destination, template, ready, leg };
  }

  it('posts both legs, converting the destination amount at the stored rate', async () => {
    const { services, budgetId, account, destination, ready, leg } = await transferTo('EUR');
    // The due date is after "today" (2026-03-02): future dates use the
    // newest rate on or before today.
    services.currency.saveRate('USD', 'EUR', 0.8, '2026-03-01', budgetId);
    services.currency.saveRate('EUR', 'USD', 1.25, '2026-03-01', budgetId);

    const result = await ready();
    expect(result.transferId).toBe('move-EUR');
    expect(result.occurrence.status).toBe('ready');
    expect(leg(result.transactionId)).toEqual({
      account: account.ID,
      date: '2026-03-05',
      transferId: 'move-EUR',
      inNative: 0,
      outNative: 100_000,
      inConv: 0,
      outConv: 100_000,
    });
    expect(leg(result.destinationTransactionId!)).toEqual({
      account: destination.ID,
      date: '2026-03-05',
      transferId: 'move-EUR',
      inNative: 80_000,
      outNative: 0,
      inConv: 100_000,
      outConv: 0,
    });
  });

  it('with no rate at all the destination gets the source amount 1:1', async () => {
    const { destination, ready, leg } = await transferTo('GBP');
    const result = await ready();
    // characterization: looks wrong, see report. postTransferLegs falls back
    // to `rate || 1`, so 100.00 USD arrives as 100.00 GBP when no USD->GBP
    // rate is known (resolveRate itself promises never a silent 1:1).
    expect(leg(result.destinationTransactionId!)).toMatchObject({
      account: destination.ID,
      inNative: 100_000,
    });
  });
});
