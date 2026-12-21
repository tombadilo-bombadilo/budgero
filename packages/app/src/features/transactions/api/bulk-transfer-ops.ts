import type { Account } from '@budgero/core/browser';
import { getExchangeRate } from '@entities/currency/lib/currency-utils';
import { latestUndoId, runUndoGroup } from '@shared/mutations/UndoStore';
import {
  evaluateBulkRow,
  planBulkTransfer,
  rowStillHolds,
  sameBulkResult,
  type BulkSelectionRow,
  type BulkTransferPlan,
  type BulkTransferReader,
} from '@features/transactions/lib/bulk-transfer';
import type {
  ConvertibleTransaction,
  NamedCategory,
} from '@features/transactions/lib/transfer-conversion';
import { compactBulkUndo } from './bulk-transfer-undo';
import {
  DEFAULT_PAIR_SETTINGS,
  prepareTransferConversion,
  runTransferConversion,
  type ConversionContext,
  type ConversionRuntime,
} from './transfer-conversion-ops';

/** Longest stretch of work before the browser gets to paint and handle input. */
const FRAME_BUDGET_MS = 12;

/** Resolves at once while there is frame time left, otherwise after the browser had a turn. */
export function createYielder(onYield?: () => void): () => Promise<void> {
  let sliceStart = performance.now();
  return async () => {
    if (performance.now() - sliceStart < FRAME_BUDGET_MS) return;
    onYield?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    sliceStart = performance.now();
  };
}

function createReader(runtime: ConversionRuntime, categories: NamedCategory[]): BulkTransferReader {
  const services = runtime.services();
  const categoryNames = new Map(categories.map((category) => [category.ID, category.Name]));
  return {
    transaction: (id) => {
      try {
        return services.transactions.getTransactionByID(id) as ConvertibleTransaction & {
          Payee?: string | null;
        };
      } catch (error) {
        if ((error as { name?: unknown } | null)?.name === 'NotFoundError') return null;
        throw error;
      }
    },
    category: (transaction) =>
      services.splits.getSplits(transaction.ID).length > 0
        ? 'Split'
        : (categoryNames.get(transaction.CategoryID) ?? ''),
    links: (id) => services.transactions.getTransactionLinks(id),
    similar: (query) =>
      services.transactions.findSimilarTransactions(query).map((match) => match.ID),
    rate: getExchangeRate,
    settings: services.userMeta?.getDuplicateHintSettings?.() ?? DEFAULT_PAIR_SETTINGS,
  };
}

export function loadBulkTransferPlan(params: {
  runtime: ConversionRuntime;
  categories: NamedCategory[];
  selected: BulkSelectionRow[];
  ownAccount: Account;
  targetAccount: Account;
}): Promise<BulkTransferPlan> {
  const { runtime, categories, selected, ownAccount, targetAccount } = params;
  return planBulkTransfer({
    selected,
    ownAccount,
    targetAccount,
    reader: createReader(runtime, categories),
    onStep: createYielder(),
  });
}

export interface BulkTransferOutcome {
  linked: number;
  created: number;
  /** Rows that no longer matched what was confirmed and were left alone. */
  changed: number;
  convertedIds: number[];
}

/**
 * Saves a confirmed plan as one undo entry. The plan is worked out again first and every
 * row is checked once more right before it is written: a row that would now get another
 * result than the confirmed one is left as it is. If a write fails, the rows already
 * converted are undone and the error is rethrown.
 */
export async function runBulkTransfer(params: {
  context: ConversionContext;
  plan: BulkTransferPlan;
  selected: BulkSelectionRow[];
  undoLabel: string;
  onProgress?: (done: number, total: number) => void;
}): Promise<BulkTransferOutcome> {
  const { context, plan, selected, undoLabel, onProgress } = params;
  const { ownAccount, targetAccount } = plan;
  const { runtime, categories } = context;

  // The whole selection, so matches shared between rows are judged as in the preview.
  const current = await loadBulkTransferPlan({
    runtime,
    categories,
    selected,
    ownAccount,
    targetAccount,
  });
  const currentById = new Map(current.rows.map((row) => [row.id, row.result]));
  const confirmed = plan.rows.filter((row) => row.result.kind !== 'skip');
  const rows = confirmed.filter((row) => {
    const now = currentById.get(row.id);
    return now !== undefined && sameBulkResult(row.result, now);
  });

  const outcome: BulkTransferOutcome = {
    linked: 0,
    created: 0,
    changed: confirmed.length - rows.length,
    convertedIds: [],
  };
  if (rows.length === 0) return outcome;

  const reader = createReader(runtime, categories);
  let done = 0;
  const yieldToBrowser = createYielder(() => onProgress?.(done, rows.length));
  onProgress?.(0, rows.length);

  const undoBefore = latestUndoId();
  await runUndoGroup(undoLabel, async () => {
    try {
      for (const { id, date, title, result } of rows) {
        const fresh = await evaluateBulkRow(
          { id, date, title, projected: false },
          { ownAccount, targetAccount },
          reader
        );
        if (!fresh.transaction || !rowStillHolds(result, fresh.outcome)) {
          outcome.changed += 1;
        } else {
          const match =
            result.kind === 'link' && 'matches' in fresh.outcome
              ? fresh.outcome.matches.find(
                  (entry) => entry.transaction.ID === result.match.transaction.ID
                )
              : undefined;
          const conversion = await prepareTransferConversion(context, {
            transaction: fresh.transaction,
            category: fresh.category,
            ownAccount,
            targetAccount,
            ...(match
              ? { pair: { transaction: match.transaction, category: match.category } }
              : {}),
            ...(result.kind === 'create' ? { counterpartAmount: result.counterpartAmount } : {}),
          });
          await runTransferConversion(runtime, conversion, { batch: true });
          if (match) outcome.linked += 1;
          else outcome.created += 1;
          outcome.convertedIds.push(id);
        }
        done += 1;
        await yieldToBrowser();
      }
    } finally {
      // Also when a write failed: runUndoGroup then undoes the rows done so far.
      compactBulkUndo(runtime.services(), undoBefore);
    }
  });
  return outcome;
}
