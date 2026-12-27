import { afterEach, describe, expect, it } from 'vitest';
import { asMilli, NodeSqlJsAdapter, ServiceManager, setClock } from '../src';
import { buildBudgetContext } from '../src/services/chat/context-builder.js';

afterEach(() => setClock(null));

/** The budget month headings the assistant gets when asked at `now`. */
async function monthHeadings(now: Date, contextMonths?: number): Promise<string[]> {
  setClock(now);
  const sm = new ServiceManager();
  await sm.initialize(await NodeSqlJsAdapter.create());
  const services = sm.getServices();
  const budgetId = await services.budgets.createBudget({
    name: 'Chat context',
    display_currency: 'USD',
    badge_icon: 'dollar',
    number_format: '123,456.78',
    create_default_categories: false,
  });
  const group = services.categories.addCategoryGroup('Bills', budgetId);
  const rent = services.categories.addCategory(group, budgetId, 'Rent');
  // Money that stays available, so no later month is left out as empty.
  services.monthlyBudgets.upsertMonthlyAssignment(rent, asMilli(1_000), '2026-01', budgetId);

  const { summary, rawData } = buildBudgetContext(services, budgetId, contextMonths);
  const headings = [...summary.matchAll(/^BUDGET (.+?):/gm)].map((match) => match[1]);
  expect(rawData.monthlyBudgets.map((month) => month.monthName)).toEqual(headings);
  return headings;
}

describe('budget months in the chat context', () => {
  it('sends each month once on the 31st', async () => {
    expect(await monthHeadings(new Date(2026, 11, 31, 12))).toEqual([
      'December 2026',
      'November 2026',
      'October 2026',
    ]);
    expect(await monthHeadings(new Date(2027, 2, 31, 12))).toEqual([
      'March 2027',
      'February 2027',
      'January 2027',
    ]);
  });

  it('sends each month once on the 29th and 30th of March', async () => {
    for (const day of [29, 30]) {
      expect(await monthHeadings(new Date(2027, 2, day, 12))).toEqual([
        'March 2027',
        'February 2027',
        'January 2027',
      ]);
    }
  });

  it('goes back over the year end', async () => {
    expect(await monthHeadings(new Date(2027, 0, 31, 12), 4)).toEqual([
      'January 2027',
      'December 2026',
      'November 2026',
      'October 2026',
    ]);
  });

  it('sends the same months on the 15th', async () => {
    expect(await monthHeadings(new Date(2026, 11, 15, 12))).toEqual([
      'December 2026',
      'November 2026',
      'October 2026',
    ]);
  });
});
