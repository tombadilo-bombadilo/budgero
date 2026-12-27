import type { Services } from '@budgero/core/browser';
import { requestedFormat, UnknownOpCodeError } from '@budgero/runtime';
import { getRuntime } from './runtime';
import { withLegacyFormat } from './legacy-format';
import {
  RESTORE_ROWS_OP,
  S,
  type OpCall,
  type OpCodeEntry,
  type OpCodeExecutionContext,
} from './op-code-registry/shared';
import { accountOps } from './op-code-registry/domains/accounts';
import { bankSyncOps } from './op-code-registry/domains/bank-sync';
import { budgetOps } from './op-code-registry/domains/budgets';
import { categoryOps } from './op-code-registry/domains/categories';
import { chatOps } from './op-code-registry/domains/chat';
import { currencyOps } from './op-code-registry/domains/currency';
import { goalOps } from './op-code-registry/domains/goals';
import { importHistoryOps } from './op-code-registry/domains/import-history';
import { labelOps } from './op-code-registry/domains/labels';
import { llmSettingsOps } from './op-code-registry/domains/llm-settings';
import { monthlyBudgetOps } from './op-code-registry/domains/monthly-budgets';
import { payeeOps } from './op-code-registry/domains/payees';
import { customDashboardOps } from './op-code-registry/domains/custom-dashboards';
import { recurringOps } from './op-code-registry/domains/recurring';
import { reportOps } from './op-code-registry/domains/reports';
import { ruleOps } from './op-code-registry/domains/rules';
import { scenarioOps } from './op-code-registry/domains/scenarios';
import { transactionOps } from './op-code-registry/domains/transactions';
import { userPreferenceOps } from './op-code-registry/domains/user-preferences';
import { warrantyOps } from './op-code-registry/domains/warranties';
import { pageGuideOps } from './op-code-registry/domains/page-guides';
import { syncedStateOps } from './op-code-registry/domains/synced-state';

const domainOpCodeRegistry = {
  ...budgetOps,
  ...transactionOps,
  ...payeeOps,
  ...labelOps,
  ...recurringOps,
  ...ruleOps,
  ...categoryOps,
  ...accountOps,
  ...monthlyBudgetOps,
  ...goalOps,
  ...reportOps,
  ...customDashboardOps,
  ...scenarioOps,
  ...currencyOps,
  ...importHistoryOps,
  ...warrantyOps,
  ...userPreferenceOps,
  ...chatOps,
  ...llmSettingsOps,
  ...bankSyncOps,
  ...pageGuideOps,
  ...syncedStateOps,
} satisfies Record<string, OpCodeEntry>;

/** Unique invalidation keys, first occurrence order. */
function uniqueKeys(keys: string[][]): string[][] {
  const seen = new Set<string>();
  return keys.filter((key) => {
    const id = JSON.stringify(key);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function readOpCalls(args: Record<string, unknown>, nested = [APPLY_OPS]): OpCall[] {
  const { ops } = args;
  if (!Array.isArray(ops) || ops.length === 0) {
    throw new Error('"ops" must be a non-empty list of operations.');
  }
  return ops.map((call) => {
    const entry = call as Partial<OpCall> | null;
    if (!entry || typeof entry.op !== 'string' || nested.includes(entry.op)) {
      throw new Error('Invalid operation in "ops".');
    }
    return { op: entry.op, args: (entry.args ?? {}) as Record<string, unknown> };
  });
}

/** Op code that applies a list of ops as one mutation (multi-step undo/redo). */
export const APPLY_OPS = 'history.applyOps';

/**
 * Op code of a redo that allocates the IDs of the op's first run again:
 * `{ ids, ops }`, where `ids` is the AUTOINCREMENT range per table the first
 * run used (see core id-reuse). Undo removes the rows an op created but the
 * counters stay put, so a plain redo would re-create every row but the main
 * one (passed explicitly) under new IDs: an account's opening row and payment
 * category, split lines, provenance, a payee entry. `ops` apply like
 * history.applyOps.
 */
export const REDO_WITH_IDS = 'history.redoWithIds';

/**
 * Apply `ops` in order as one unit. Each step's inverse is built from its own
 * undo spec as it runs; if a step throws, the steps already applied are
 * reverted (newest first) before the error propagates, so a multi-step undo or
 * redo either applies completely or leaves the data as it was. Because the
 * whole list is one mutation, nothing is queued for sync unless every step
 * succeeded.
 */
async function applyOpsAtomically(
  ops: OpCall[],
  context?: OpCodeExecutionContext,
  /** Filled with each applied step's inverse, in order. */
  inverses: OpCall[][] = []
): Promise<unknown[]> {
  const results: unknown[] = [];
  for (const call of ops) {
    const spec = getUndoSpec(call.op);
    let before: unknown;
    let captured = true;
    if (spec?.capture) {
      try {
        before = await spec.capture(call.args);
      } catch {
        captured = false;
      }
    }
    let result: unknown;
    try {
      result = await executeMutationOp(call.op, call.args, context);
    } catch (error) {
      await revertApplied(inverses, context);
      throw error;
    }
    results.push(result);
    let inverse: OpCall[] = [];
    if (call.op === REDO_WITH_IDS) {
      // A redo inside a grouped entry: its result lists the inverses it applied.
      inverse = (result as { undo?: OpCall[] } | undefined)?.undo ?? [];
    } else if (spec && captured) {
      try {
        const { budgetId } = call.args;
        inverse = (spec.build(call.args, result, before) ?? []).map((entry) =>
          budgetId !== undefined && entry.args.budgetId === undefined
            ? { ...entry, args: { ...entry.args, budgetId } }
            : entry
        );
      } catch {
        inverse = [];
      }
    }
    if (!inverse.length) {
      console.warn(`[OpCodeRegistry] ${APPLY_OPS}: no inverse for ${call.op}; cannot revert it`);
    }
    inverses.push(inverse);
  }
  return results;
}

async function revertApplied(inverses: OpCall[][], context?: OpCodeExecutionContext) {
  for (const inverse of [...inverses].reverse()) {
    for (const call of inverse) {
      try {
        await executeMutationOp(call.op, call.args, context);
      } catch (error) {
        console.error(`[OpCodeRegistry] ${APPLY_OPS}: failed to revert ${call.op}`, error);
      }
    }
  }
}

const ALL_DOMAIN_INVALIDATIONS = uniqueKeys(
  Object.values(domainOpCodeRegistry as Record<string, OpCodeEntry>).flatMap(
    (entry) => entry.invalidates
  )
);

const nestedInvalidations = (args: Record<string, unknown>) =>
  uniqueKeys(
    readOpCalls(args, []).flatMap((call) => getInvalidatesForOp(call.op, call.args) ?? [])
  );

const historyOps = {
  [APPLY_OPS]: {
    execute: async (args, context) => applyOpsAtomically(readOpCalls(args), context),
    invalidates: ALL_DOMAIN_INVALIDATIONS,
    invalidatesFor: nestedInvalidations,
  },
  [REDO_WITH_IDS]: {
    execute: async (args, context) => {
      const ops = readOpCalls(args, [APPLY_OPS, REDO_WITH_IDS]);
      const inverses: OpCall[][] = [];
      const apply = () => applyOpsAtomically(ops, context, inverses);
      const history = idHistory();
      const results = history ? await history.withReusedIds(args.ids, apply) : await apply();
      return { results, undo: [...inverses].reverse().flat() };
    },
    invalidates: ALL_DOMAIN_INVALIDATIONS,
    invalidatesFor: nestedInvalidations,
  },
} satisfies Record<string, OpCodeEntry>;

const journalOps = {
  /**
   * Undo of a journaled op (executeJournaled / journaledUndo): puts back every
   * row the op wrote, in one transaction. `journal` is recorded by the
   * originating device, so every device restores the same rows.
   */
  [RESTORE_ROWS_OP]: {
    execute: async (args) => S().rowJournal.restore(args.journal),
    invalidates: ALL_DOMAIN_INVALIDATIONS,
  },
} satisfies Record<string, OpCodeEntry>;

/**
 * Arg carrying the originating device's clock (epoch ms). Many writes depend
 * on "today" (FX rates of future-dated rows resolve against it, revaluations
 * and reconciliations are stamped with it, opening balances default to it,
 * and recurring series materialize from it on almost any budget write, e.g.
 * a payee rename that touches a template). Such ops stamp it in prepare and
 * every device runs them at that instant (core runAtClock), so a replay on
 * another device, or a redo after midnight, writes the same rows. Ops from
 * older clients carry no clock and run at the local one, as before.
 */
export const OP_CLOCK_ARG = 'opClock';

/**
 * Every op is pinned except these: they write only their own UI records
 * (dashboards, scenarios, chat, preferences), never budget data or recurring
 * series.
 */
const CLOCK_FREE_OPS =
  /^(customDashboards|customDashboardWidgets|scenarios|chat|userPreferences)\./;

const isClockValue = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** The services' clock (unit-test mocks may not have one). */
function servicesClock(): Partial<Services['clock']> | undefined {
  try {
    return S().clock as Partial<Services['clock']> | undefined;
  } catch {
    return undefined;
  }
}

/** The services' format pin (unit-test mocks may not have one). */
function servicesMutationFormat(): Partial<Services['mutationFormat']> | undefined {
  try {
    return S().mutationFormat as Partial<Services['mutationFormat']> | undefined;
  } catch {
    return undefined;
  }
}

function pinnedToOriginClock(entry: OpCodeEntry): OpCodeEntry {
  return {
    ...entry,
    prepare: async (args) => {
      const prepared = entry.prepare ? await entry.prepare(args) : args;
      if (isClockValue(prepared[OP_CLOCK_ARG])) return prepared;
      // The unpinned clock: a remote op being applied right now must not lend
      // its instant to a new local op.
      const c = servicesClock();
      const now = c?.unpinnedNow?.() ?? c?.now?.() ?? Date.now();
      return { ...prepared, [OP_CLOCK_ARG]: now };
    },
    execute: (args, context) => {
      const at = args[OP_CLOCK_ARG];
      const runAt = servicesClock()?.runAt;
      return isClockValue(at) && runAt
        ? runAt(at, () => entry.execute(args, context))
        : entry.execute(args, context);
    },
  };
}

function withOriginClock<T extends Record<string, OpCodeEntry>>(ops: T): T {
  return Object.fromEntries(
    Object.entries(ops).map(([op, entry]) => [
      op,
      CLOCK_FREE_OPS.test(op) ? entry : pinnedToOriginClock(entry),
    ])
  ) as T;
}

const flatOpCodeRegistry = withOriginClock({
  ...journalOps,
  ...domainOpCodeRegistry,
  ...historyOps,
} satisfies Record<string, OpCodeEntry>);

/** Every known mutation op code — derived from the registry keys, so an op
 * string exists iff its registry entry does. */
export type OpCode = keyof typeof flatOpCodeRegistry;
export type OpCodeRegistry = Record<OpCode, OpCodeEntry>;

export const opCodeRegistry: OpCodeRegistry = flatOpCodeRegistry;

export const KNOWN_OP_CODES = new Set<string>(Object.keys(flatOpCodeRegistry));

export function isKnownOpCode(op: string): op is OpCode {
  return KNOWN_OP_CODES.has(op);
}

export type { OpCodeEntry } from './op-code-registry/shared';

/** Ops kept out of the mutation history (OpCodeEntry.history === false). */
export function isUnrecordedOp(op: string): boolean {
  return isKnownOpCode(op) && (opCodeRegistry[op] as OpCodeEntry).history === false;
}

/**
 * The IDs among `ids` of transactions this device had and no longer has: no
 * row, but at or below the transactions AUTOINCREMENT counter, which only
 * moves when this device allocates an ID (the same way on every device that
 * applied the same log). An ID above the counter was never created here, so
 * a missing row then means the local DB diverged; those are not returned.
 */
function deletedTransactionIds(ids: unknown[]): Set<number> {
  const deleted = new Set<number>();
  const candidates = ids.filter(
    (id): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0
  );
  if (!candidates.length) return deleted;
  let counter: number | undefined;
  try {
    counter = S().mutationHistory?.idCounters?.().transactions;
  } catch {
    counter = undefined;
  }
  if (typeof counter !== 'number') return deleted;
  for (const id of candidates) {
    if (id > counter) continue;
    try {
      S().transactions!.getTransactionByID(id);
    } catch (error) {
      if ((error as { name?: unknown } | null)?.name === 'NotFoundError') deleted.add(id);
    }
  }
  return deleted;
}

/**
 * Execute a mutation operation using the registered op code.
 * Used by MutationManager for both local and remote mutations.
 */
export async function executeMutationOp(
  op: string,
  args: Record<string, unknown>,
  context?: OpCodeExecutionContext
): Promise<unknown> {
  if (!isKnownOpCode(op)) {
    console.warn(`[OpCodeRegistry] Unknown op code: ${op}`);
    // Typed so sync stops with "update required" instead of skipping it.
    throw new UnknownOpCodeError(op);
  }

  const entry: OpCodeEntry = opCodeRegistry[op];

  let runArgs = args;
  if (context?.isReceiver && entry.editsTransactions) {
    const { ids, without } = entry.editsTransactions;
    const targets = ids(args);
    const deleted = deletedTransactionIds(targets);
    if (deleted.size > 0) {
      const all = targets.every((id) => deleted.has(id as number));
      if (all || without) {
        // eslint-disable-next-line no-console -- moved unchanged from the app, which allows console.info
        console.info(`[OpCodeRegistry] ${op}: transactions deleted earlier in the log`, {
          mutationId: context.mutationId,
          deleted: deleted.size,
          skipped: all,
        });
        if (all) return undefined;
        runArgs = without!(args, deleted);
      }
    }
  }

  try {
    // Rules that came with a newer format apply only to calls sent with it, so
    // a change saved by an older build gives the result it gave there.
    const atFormat = servicesMutationFormat()?.runAt;
    return await (atFormat
      ? atFormat(requestedFormat(runArgs), () => entry.execute(runArgs, context))
      : entry.execute(runArgs, context));
  } catch (error) {
    console.error(`[OpCodeRegistry] Failed to apply mutation: ${op}`, error);
    throw error;
  }
}

/**
 * Args to execute and send for a mutation that originates on this device:
 * runs the op's `prepare` (IDs, rates) so every device replays the same values.
 * Receivers never call this — they execute the args they were sent.
 */
export async function prepareMutationArgs(
  op: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  if (!isKnownOpCode(op)) return args;
  const entry: OpCodeEntry = opCodeRegistry[op];
  const prepared = entry.prepare ? await entry.prepare(args) : args;
  // Calls older builds would apply differently carry a newer sync format.
  return withLegacyFormat(op, prepared);
}

/**
 * Get invalidation keys for a given op code. With `args`, ops that declare
 * `invalidatesFor` return the set for that call (local, remote and undo/redo
 * replays all pass the op's payload); without, the op's full list.
 */
export function getInvalidatesForOp(
  op: string,
  args?: Record<string, unknown>
): string[][] | undefined {
  if (!isKnownOpCode(op)) return undefined;
  const entry: OpCodeEntry | undefined = opCodeRegistry[op];
  if (args && entry?.invalidatesFor) return entry.invalidatesFor(args);
  return entry?.invalidates;
}

/** The MutationHistoryService methods behind REDO_WITH_IDS. */
interface IdHistory {
  idCounters(): Record<string, number>;
  allocatedIds(before: Record<string, number>): Record<string, [number | null, number]>;
  withReusedIds<T>(range: unknown, fn: () => Promise<T> | T): Promise<T>;
}

function idHistory(): IdHistory | null {
  try {
    const history = getRuntime()?.services?.()?.mutationHistory as Partial<IdHistory> | undefined;
    return typeof history?.idCounters === 'function' &&
      typeof history.allocatedIds === 'function' &&
      typeof history.withReusedIds === 'function'
      ? (history as IdHistory)
      : null;
  } catch {
    return null;
  }
}

function safeCounters(): Record<string, number> | null {
  try {
    return idHistory()?.idCounters() ?? null;
  } catch {
    return null;
  }
}

/** An op's undo capture plus the ID counters before it ran. */
class CaptureWithIds {
  constructor(
    readonly inner: unknown,
    readonly counters: Record<string, number>
  ) {}
}

const innerCapture = (before: unknown) =>
  before instanceof CaptureWithIds ? before.inner : before;

/**
 * Get undo spec for an op code if available. Its capture also notes the ID
 * counters, so the redo it builds carries the IDs the op allocated.
 */
export function getUndoSpec(op: string) {
  if (!isKnownOpCode(op)) return undefined;
  const entry: OpCodeEntry = opCodeRegistry[op];
  const { undo, redo } = entry;
  if (!undo) return undefined;
  return {
    capture: async (args: Record<string, unknown>) => {
      const inner = undo.capture ? await undo.capture(args) : undefined;
      const counters = safeCounters();
      return counters ? new CaptureWithIds(inner, counters) : inner;
    },
    build: (args: Record<string, unknown>, result: unknown, before: unknown) =>
      undo.build(args, result, innerCapture(before)),
    buildRedo: (
      args: Record<string, unknown>,
      result: unknown,
      before: unknown
    ): OpCall[] | null => {
      const built = redo?.build(args, result, innerCapture(before)) ?? null;
      if (!(before instanceof CaptureWithIds)) return built;
      const range = idHistory()?.allocatedIds(before.counters);
      if (!range || !Object.keys(range).length) return built;
      const ops = built?.length ? built : [{ op, args: { ...args } }];
      return [{ op: REDO_WITH_IDS, args: { ids: range, ops } }];
    },
  };
}
