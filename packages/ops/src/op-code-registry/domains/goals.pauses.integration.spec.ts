import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
// Two real databases stand in for two devices; production uses the browser entry.
// eslint-disable-next-line no-restricted-imports
import { GoalType, NodeSqlJsAdapter, ServiceManager, type Services } from '@budgero/core';
import { mutationFormatVersion } from '@budgero/runtime';
import { executeMutationOp, getUndoSpec, prepareMutationArgs } from '@budgero/ops';
import type { OpCall } from '@budgero/ops/shared';

const runtime = vi.hoisted(() => ({ services: undefined as Services | undefined }));
vi.mock('@budgero/ops/runtime', () => ({
  getRuntime: () => ({ services: () => runtime.services }),
}));

type Device = { services: Services; adapter: NodeSqlJsAdapter };

async function openDevice(): Promise<Device> {
  const cwd = vi.spyOn(process, 'cwd').mockReturnValue(resolve(process.cwd(), '../core'));
  try {
    const adapter = await NodeSqlJsAdapter.create();
    const manager = new ServiceManager();
    await manager.initialize(adapter);
    return { adapter, services: manager.getServices() };
  } finally {
    cwd.mockRestore();
  }
}

function rows(device: Device) {
  return ['goals', 'goal_pauses'].map((table) => {
    const stmt = device.adapter.prepare(`SELECT * FROM ${table} ORDER BY ID`);
    const out = stmt.all();
    stmt.finalize();
    return out;
  });
}

/** Runs an op on one device and returns what travels, plus its undo calls. */
async function run(device: Device, call: OpCall) {
  runtime.services = device.services;
  const sent = await prepareMutationArgs(call.op, call.args);
  const spec = getUndoSpec(call.op);
  const before = spec?.capture ? await spec.capture(sent) : undefined;
  const result = await executeMutationOp(call.op, sent, {
    mutationId: `m-${call.op}`,
    isReceiver: false,
  });
  return {
    sent: { op: call.op, args: JSON.parse(JSON.stringify(sent)) } as OpCall,
    undo: JSON.parse(JSON.stringify(spec?.build(sent, result, before) ?? [])) as OpCall[],
    format: mutationFormatVersion(call.op, sent),
  };
}

async function receive(device: Device, call: OpCall) {
  runtime.services = device.services;
  await executeMutationOp(call.op, call.args, { mutationId: `m-${call.op}`, isReceiver: true });
}

describe('goals.setPaused on two devices', () => {
  let a: Device;
  let b: Device;
  let budgetId: number;
  let groceries: number;
  let goalId: number;

  const both = async (call: OpCall) => {
    const ran = await run(a, call);
    await receive(b, ran.sent);
    return ran;
  };
  const pause = (month: string, paused = true): OpCall => ({
    op: 'goals.setPaused',
    args: { goalId, month, paused, budgetId },
  });
  const setFrom = (fromMonth: string): OpCall => ({
    op: 'goals.setFrom',
    args: {
      goalType: GoalType.MONTHLY,
      target: 250_000,
      startDate: `${fromMonth}-01`,
      endDate: '',
      purpose: 'spending',
      recurring: false,
      cycleMonths: null,
      categoryId: groceries,
      budgetId,
      fromMonth,
    },
  });

  beforeEach(async () => {
    a = await openDevice();
    b = await openDevice();
    for (const { services } of [a, b]) {
      budgetId = await services.budgets.createBudget({
        name: 'Two devices',
        display_currency: 'USD',
        badge_icon: 'dollar',
        number_format: '123,456.78',
        create_default_categories: false,
      });
      const group = services.categories.addCategoryGroup('Spending', budgetId);
      groceries = services.categories.addCategory(group, budgetId, 'Groceries', '');
      goalId = services.goals.createGoal(
        GoalType.MONTHLY,
        groceries,
        200_000 as Parameters<typeof services.goals.createGoal>[2],
        '2026-01-01',
        ''
      );
    }
  });

  it('replays to the same rows, stamped format 10', async () => {
    const { format } = await both(pause('2026-12'));
    expect(format).toBe(10);
    await both(pause('2026-11'));
    await both(pause('2026-11', false));
    expect(rows(b)).toEqual(rows(a));
    expect(rows(a)[1]).toEqual([{ ID: `${goalId}:2026-12`, GoalID: goalId, Period: '2026-12' }]);
  });

  it('pause and resume are one undo entry each, with redo', async () => {
    const clean = rows(a);
    const paused = await both(pause('2026-12'));
    const withPause = rows(a);
    expect(paused.undo).toHaveLength(1);

    const undone = await both(paused.undo[0]);
    expect(undone.format).toBe(10);
    expect(rows(a)).toEqual(clean);
    expect(rows(b)).toEqual(clean);

    await both(paused.sent);
    expect(rows(a)).toEqual(withPause);

    const resumed = await both(pause('2026-12', false));
    expect(rows(a)).toEqual(clean);
    await both(resumed.undo[0]);
    expect(rows(a)).toEqual(withPause);
    expect(rows(b)).toEqual(withPause);
  });

  it('undo of ending, deleting or splitting a goal, or deleting its category, restores pauses', async () => {
    await both(pause('2026-03'));
    await both(pause('2026-12'));
    const before = rows(a);
    const changes: [OpCall, number][] = [
      [{ op: 'goals.endFrom', args: { categoryId: groceries, month: '2026-06', budgetId } }, 1],
      [{ op: 'goals.delete', args: { goalId, categoryId: groceries, budgetId } }, 0],
      [setFrom('2026-10'), 2],
      [{ op: 'categories.delete', args: { id: groceries, budgetId } }, 0],
    ];
    for (const [change, left] of changes) {
      const { undo } = await both(change);
      expect(rows(a)[1], change.op).toHaveLength(left);
      expect(rows(b), change.op).toEqual(rows(a));
      for (const call of undo) expect((await both(call)).format, change.op).toBe(10);
      expect(rows(a), change.op).toEqual(before);
      expect(rows(b), change.op).toEqual(before);
    }
  });

  it('a pause and a concurrent new timeframe end the same in either order', async () => {
    const [first, second] = [pause('2026-12'), setFrom('2026-10')];
    await receive(a, first);
    await receive(a, second);
    await receive(b, second);
    await receive(b, first);
    expect(rows(b)).toEqual(rows(a));
    expect(rows(a)[1]).toHaveLength(1);
  });
});
