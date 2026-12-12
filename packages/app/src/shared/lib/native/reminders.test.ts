import { describe, expect, it } from 'vitest';
import { planReminders, reminderTime, type PlannedReminder } from './reminders';

const NOW = new Date(2026, 11, 1, 12, 0).getTime();

function reminder(id: number, notifyDate: string, title = 'Rent'): PlannedReminder {
  return { id, budgetId: 1, notifyDate, title, body: 'x' };
}

describe('planReminders', () => {
  it('schedules a future reminder at 09:00 on its day', () => {
    const plan = planReminders({}, [reminder(7, '2026-12-03')], 1, NOW);
    expect(plan.cancel).toEqual([]);
    expect(plan.schedule).toHaveLength(1);
    expect(plan.schedule[0].id).toBe(7);
    expect(plan.schedule[0].schedule?.at).toBe(new Date(2026, 11, 3, 9, 0).toISOString());
    expect(plan.ledger['7'].at).toBe(reminderTime('2026-12-03'));
  });

  it('leaves reminders for today or earlier to the in-app check', () => {
    const plan = planReminders({}, [reminder(7, '2026-12-01'), reminder(8, '2026-11-20')], 1, NOW);
    expect(plan.schedule).toEqual([]);
  });

  it('does not schedule the same reminder twice', () => {
    const first = planReminders({}, [reminder(7, '2026-12-03')], 1, NOW);
    const second = planReminders(first.ledger, [reminder(7, '2026-12-03')], 1, NOW);
    expect(second.schedule).toEqual([]);
    expect(second.cancel).toEqual([]);
  });

  it('re-schedules when the date or the text changes', () => {
    const first = planReminders({}, [reminder(7, '2026-12-03')], 1, NOW);
    expect(planReminders(first.ledger, [reminder(7, '2026-12-05')], 1, NOW).schedule).toHaveLength(
      1
    );
    expect(
      planReminders(first.ledger, [reminder(7, '2026-12-03', 'Rent 2')], 1, NOW).schedule
    ).toHaveLength(1);
  });

  it('cancels pending reminders that are no longer wanted, in this budget only', () => {
    const ledger = {
      '7': { budgetId: 1, at: reminderTime('2026-12-03'), text: 'a' },
      '8': { budgetId: 2, at: reminderTime('2026-12-03'), text: 'b' },
      '9': { budgetId: 1, at: reminderTime('2026-11-30'), text: 'c' },
    };
    const plan = planReminders(ledger, [], 1, NOW);
    expect(plan.cancel).toEqual([7]);
    expect(Object.keys(plan.ledger).sort()).toEqual(['8', '9']);
  });

  it('skips ids Android cannot hold', () => {
    expect(planReminders({}, [reminder(2 ** 31, '2026-12-03')], 1, NOW).schedule).toEqual([]);
  });
});
