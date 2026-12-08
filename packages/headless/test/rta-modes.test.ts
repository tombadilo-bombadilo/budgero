// GET /v1/months in both Ready to Assign modes: the API returns what the app's planning page shows (the same
// getMonthlyBudget / getReadyToAssignBreakdown calls), so cumulative is one figure for every month and monthly
// moves with the month and pulls last month's overspending out.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Services } from '@budgero/core/browser';
import { asMilli, ZERO_MILLI } from '@budgero/core/money/index.js';
import { createHeadlessDatabase } from '../src/platform/database.js';
import { servicesFor } from '../src/platform/services.js';
import { apiFixture, CONFIG, READ, type Fixture } from './api-fixture.js';
import { resetClock, setToday } from './direct-ops.js';

let db: unknown;
let s: Services;
let budgetId: number;
let groceries: number;
let f: Fixture;

beforeAll(async () => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  setToday(); // 2026-10-16
  db = await createHeadlessDatabase();
  s = servicesFor(db as object);
  budgetId = await s.budgets.createBudget({
    name: 'B',
    display_currency: 'EUR',
    badge_icon: 'x',
    number_format: 'en-US',
    create_default_categories: true,
  });
  const acct = (await s.accounts.createAccount('A', budgetId, 'checking', 'EUR', ZERO_MILLI)).ID;
  const cats = s.categories.getAllCategories(budgetId);
  const income = cats.find((c) => c.Name === 'Income')!.ID;
  groceries = cats.find((c) => c.Name === 'Groceries')!.ID;
  // income 1000 in August, 300 in September; Groceries: 200 assigned and 250 spent in August (50 overspent),
  // 100 assigned in September
  const add = (inflow: number, outflow: number, cat: number, date: string) =>
    s.transactions.addTransaction(
      asMilli(inflow),
      asMilli(outflow),
      acct,
      cat,
      budgetId,
      date,
      '',
      '',
      ''
    );
  await add(1_000_000, 0, income, '2026-08-02');
  await add(300_000, 0, income, '2026-09-02');
  await add(0, 250_000, groceries, '2026-08-10');
  s.monthlyBudgets.upsertMonthlyAssignment(groceries, asMilli(200_000), '2026-08', budgetId);
  s.monthlyBudgets.upsertMonthlyAssignment(groceries, asMilli(100_000), '2026-09', budgetId);
  vi.restoreAllMocks();
});
afterAll(() => {
  resetClock();
  db = undefined;
});
beforeEach(async () => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  f = await apiFixture({ state: 'live', db, over: { config: { ...CONFIG, budgetId } } });
});
afterEach(async () => {
  await f.close();
  vi.restoreAllMocks();
});

const month = async (m: string) => {
  const r = await f.req('GET', `/v1/months/${m}`, READ);
  return (
    (await r.json()) as {
      data: {
        categories: { CategoryID: number; Available: number }[];
        readyToAssign: Record<string, number | string>;
      };
    }
  ).data;
};

describe('Ready to Assign modes', () => {
  it('cumulative (the default): the same figure and breakdown in every month; futureAssignments is always 0', async () => {
    s.budgets.updateRtaMode(budgetId, 'cumulative');
    const [aug, sep, dec] = await Promise.all(['2026-08', '2026-09', '2026-12'].map(month));
    expect(aug.readyToAssign.mode).toBe('cumulative');
    // all income (1300) minus everything assigned (300), whatever month is asked
    expect(aug.readyToAssign.readyToAssign).toBe(1_000_000);
    expect(sep.readyToAssign.readyToAssign).toBe(1_000_000);
    expect(dec.readyToAssign.readyToAssign).toBe(1_000_000);
    expect(aug.readyToAssign.futureAssignments).toBe(0);
    expect(aug.readyToAssign.priorCashOverspend).toBe(0);
    // overspending carries forward in the category: August −50, September −50 + 100
    const avail = (m: typeof aug) =>
      m.categories.find((r) => r.CategoryID === groceries)!.Available;
    expect(avail(aug)).toBe(-50_000);
    expect(avail(sep)).toBe(50_000);
  });

  it('monthly: the month changes the numbers, and last month’s overspending comes out of this month', async () => {
    s.budgets.updateRtaMode(budgetId, 'monthly');
    const [aug, sep] = await Promise.all(['2026-08', '2026-09'].map(month));
    expect(aug.readyToAssign.mode).toBe('monthly');
    // August: income 1000 − assigned 200, then the 100 assigned in September is held back (YNAB's
    // "Assigned in Future"; audits/ynab-future-assignment-parity-2026-12-08.md)
    expect(aug.readyToAssign).toMatchObject({
      income: 1_000_000,
      assignments: 200_000,
      futureAssignments: 100_000,
      readyToAssign: 700_000,
    });
    // September: income 1300 − assigned 300 − August's 50 overspent
    expect(sep.readyToAssign).toMatchObject({
      income: 1_300_000,
      assignments: 300_000,
      priorCashOverspend: 50_000,
      readyToAssign: 950_000,
    });
    expect(sep.readyToAssign.futureAssignments).toBe(0); // nothing assigned after September
    // the category starts September fresh: the overspending reset instead of carrying forward
    const avail = (m: typeof aug) =>
      m.categories.find((r) => r.CategoryID === groceries)!.Available;
    expect(avail(aug)).toBe(-50_000);
    expect(avail(sep)).toBe(100_000);
    s.budgets.updateRtaMode(budgetId, 'cumulative');
  });
});
