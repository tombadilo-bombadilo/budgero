/**
 * The mutation pipeline a local or replayed op goes through: prepare the args
 * (IDs, rates) once on the originating device, execute through the
 * coordinator (undo capture, history, sync), then the continuous-rules
 * post-hook. Shared by AppRuntime (rules on, analytics around it) and the
 * headless client (rules off). Keep this module free of analytics, toasts,
 * React, i18n and the global runtime: pipeline.spec.ts checks its imports.
 */
import type {
  MutationResult,
  MutationSpec,
  PayloadWithBudgetId,
  RuntimeCoordinator,
} from '@budgero/runtime';
import type { MarkOccurrenceReadyResult, Services } from '@budgero/core/browser';
import { prepareMutationArgs } from './op-code-registry';

/** Ops whose new rows the continuous rules run over (see applyContinuousRules). */
export const CONTINUOUS_RULE_TRIGGERS = new Set([
  'transactions.add',
  'transactions.import',
  'transactions.addTransfer',
  'recurring.markReady',
]);

export interface PipelineDeps {
  coordinator: Pick<RuntimeCoordinator, 'executeMutation'>;
  services: () => Services;
  runContinuousRules: boolean;
  /** Runs the enabled continuous rules over the new rows (AppRuntime.runContinuousRules). */
  runRules?: (budgetId: number, transactionIds: number[]) => Promise<void>;
  /** After prepare, before execute (the app reads analytics' before-state here). */
  onPrepared?: (prepared: MutationSpec) => void;
  /** After execute, before the rules (the app reports analytics here). */
  onExecuted?: (prepared: MutationSpec, result: unknown) => void;
  /** Wraps execute + rules (the app's undo group). */
  wrapRun?: <R>(run: () => Promise<R>) => Promise<R>;
}

export async function runMutationPipeline<T>(
  spec: MutationSpec,
  deps: PipelineDeps
): Promise<MutationResult<T>> {
  // A mutation originating here gets its generated values (row IDs,
  // exchange rates) once, before it runs, so the args executed locally are
  // exactly the args every other device replays.
  const prepared: MutationSpec = spec.mutationId
    ? spec
    : { ...spec, payload: await prepareMutationArgs(spec.op, spec.payload) };
  deps.onPrepared?.(prepared);
  const run = async () => {
    const result = await deps.coordinator.executeMutation<T>(prepared);
    deps.onExecuted?.(prepared, result.result);
    if (deps.runContinuousRules && deps.runRules) {
      await applyContinuousRules(result.result, prepared, deps.runRules);
    }
    return result;
  };
  return deps.wrapRun ? deps.wrapRun(run) : run();
}

async function applyContinuousRules(
  result: unknown,
  spec: MutationSpec,
  runRules: NonNullable<PipelineDeps['runRules']>
): Promise<void> {
  // Rules run only where the op originated; receivers get the rules.execute ops.
  if (spec.mutationId) return;
  // An undo replay restores rows as they were (rules already applied, then
  // maybe fixed by hand): running the rules again would overwrite those
  // fixes or compound amount adjustments. Redo replays re-run the original
  // action, so its rules run like they did the first time.
  if (spec.meta?.replay === 'undo') return;
  if (!CONTINUOUS_RULE_TRIGGERS.has(spec.op)) return;
  const isTransactionAdd = spec.op === 'transactions.add' || spec.op === 'transactions.import';
  const isTransferAdd = spec.op === 'transactions.addTransfer';
  const isRecurringReady = spec.op === 'recurring.markReady';

  let transactionIds: number[] = [];
  let budgetId: number | null = null;

  if (isTransactionAdd) {
    if (spec.op === 'transactions.import') {
      const imported = result as { transactionId: number; created: boolean };
      if (!imported.created) return;
      transactionIds = [imported.transactionId];
    } else transactionIds = [Number(result)];
    budgetId = Number((spec.payload as PayloadWithBudgetId)?.budgetId);
  } else if (isTransferAdd) {
    const transfer = result as { sourceId?: unknown; destinationId?: unknown };
    transactionIds = [Number(transfer?.sourceId), Number(transfer?.destinationId)];
    budgetId = Number((spec.payload as PayloadWithBudgetId)?.budgetId);
  } else if (isRecurringReady) {
    const ready = result as MarkOccurrenceReadyResult;
    transactionIds = [Number(ready?.transactionId)];
    budgetId = Number(
      ready?.occurrence?.template?.budgetId ?? ready?.occurrence?.budgetId ?? undefined
    );
    if (!Number.isFinite(budgetId)) {
      budgetId = Number((spec.payload as PayloadWithBudgetId)?.budgetId);
    }
  }

  transactionIds = transactionIds.filter(Number.isFinite);
  if (transactionIds.length === 0 || budgetId === null || !Number.isFinite(budgetId)) {
    return;
  }

  // Batch importers (bank sync) run the rules themselves, once
  // over every row they created — see AppRuntime.runContinuousRules.
  if (isTransactionAdd && spec.meta?.deferContinuousRules === true) return;

  // Transfer legs stay one at a time: a rule edit on one leg can touch the
  // other, so they keep the old (leg x rule) order.
  for (const transactionId of transactionIds) {
    await runRules(budgetId, [transactionId]);
  }
}
