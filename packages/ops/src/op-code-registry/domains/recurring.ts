import {
  isRowJournal,
  type CreateRecurringTransactionInput,
  type MarkOccurrenceReadyOptions,
  type MarkOccurrenceReadyResult,
  type RecurringOccurrence,
  type RecurringOccurrenceRef,
  type RecurringTemplateSnapshot,
  type RecurringTransaction,
  type RecurringTransactionService,
  type RowJournal,
  type UpdateRecurringTransactionInput,
} from '@budgero/core/browser';
import { clearCashRows, withClearCash } from '../cash-cleared';
import {
  S,
  captureCategoryMark,
  createdCategoriesUndo,
  executeJournaled,
  journaledUndo,
  newOpRowId,
  redoWithIds,
  safeCapture,
  RECURRING_OCCURRENCE_INVALIDATIONS,
  RECURRING_TEMPLATE_INVALIDATIONS,
  TRANSACTION_INVALIDATION_KEYS,
  type OpCodeEntry,
} from '../shared';
import { missingPayees, removeAddedPayees, type MissingPayees } from './transactions';

// Analytics/projection queries union scheduled occurrences in as projections when
// their range extends past today, so changing recurring rules must refresh them.
const PROJECTION_CONSUMER_INVALIDATIONS: string[][] = [
  ['spendingByDates', '*'],
  ['spendingByDatesByCategories', '*'],
  ['spendingByCategoriesInGroup', '*'],
  ['analyticsPeriodSummary', '*'],
  ['topSpendingCategories', '*'],
  ['incomeExpenseByPeriod', '*'],
  ['spendingTotalsByPeriod', '*'],
  ['categoryTotalsByPeriod', '*'],
  ['spendingByLabels', '*'],
  ['spendingByPayees', '*'],
];

interface TemplateEdit {
  finish(): RowJournal;
}

/** Starts the template journal (see RecurringTransactionService.beginTemplateEdit). */
function beginTemplateEdit(id?: number): TemplateEdit | null {
  const recurring = S().recurring as Partial<RecurringTransactionService> | undefined;
  if (typeof recurring?.beginTemplateEdit !== 'function') return null;
  try {
    return recurring.beginTemplateEdit(id);
  } catch {
    return null;
  }
}

/** The journal, when it records anything undo must put back. */
function finishTemplateEdit(before: unknown): RowJournal | null {
  const edit = (before as { edit?: TemplateEdit } | null)?.edit ?? before;
  if (!edit || typeof (edit as TemplateEdit).finish !== 'function') return null;
  try {
    const journal = (edit as TemplateEdit).finish();
    return journal.changed.length || journal.inserted.length || journal.deleted.length
      ? journal
      : null;
  } catch {
    return null;
  }
}

/**
 * Occurrence ops take `{ id, recurringTransactionId?, dueDate? }`. Occurrence
 * IDs are local to each device, so the core resolves the (template, due date)
 * key first and falls back to `id` for ops logged before the key existed.
 */
function occurrenceRef(args: Record<string, unknown>): RecurringOccurrenceRef {
  return {
    occurrenceId: args.id as number | undefined,
    recurringTransactionId: args.recurringTransactionId as number | undefined,
    dueDate: args.dueDate as string | undefined,
  };
}

/** Args addressing one occurrence, keyed from the op's result when it has one. */
function occurrenceArgs(
  ref: RecurringOccurrenceRef,
  occurrence?: Partial<RecurringOccurrence> | null
): Record<string, unknown> {
  const recurringTransactionId = occurrence?.recurringTransactionId ?? ref.recurringTransactionId;
  const dueDate = occurrence?.dueDate ?? ref.dueDate;
  const args: Record<string, unknown> = { id: occurrence?.id ?? ref.occurrenceId };
  if (recurringTransactionId != null && dueDate) {
    args.recurringTransactionId = recurringTransactionId;
    args.dueDate = dueDate;
  }
  return args;
}

/**
 * The payee a non-transfer template posts with: its name. Undefined for
 * transfer templates (the legs name the accounts) and when the occurrence
 * can't be read (the op then fails on its own).
 */
function templatePayee(options: MarkOccurrenceReadyOptions): string | undefined {
  try {
    const recurring = S().recurring!;
    const { template } = recurring.getOccurrenceWithTemplate(
      recurring.resolveOccurrenceId(options)
    );
    return template.toAccountId == null ? template.name.trim() || undefined : undefined;
  } catch {
    return undefined;
  }
}

export const recurringOps = {
  'recurring.create': {
    execute: async (args) => {
      return await S().recurring!.createRecurringTransaction(
        args.input as CreateRecurringTransactionInput
      );
    },
    invalidates: [
      ...RECURRING_TEMPLATE_INVALIDATIONS,
      ...RECURRING_OCCURRENCE_INVALIDATIONS,
      ...PROJECTION_CONSUMER_INVALIDATIONS,
    ],
    undo: {
      capture: async () => beginTemplateEdit(),
      build: (_args, result, before) => {
        const id = (result as RecurringTransaction | undefined)?.id;
        if (typeof id !== 'number') return [];
        // The delete, then the Transfers category a transfer template created.
        const journal = finishTemplateEdit(before);
        return [
          { op: 'recurring.delete', args: { id } },
          ...(journal ? [{ op: 'recurring.restoreEdit', args: { journal } }] : []),
        ];
      },
    },
    redo: redoWithIds('recurring.create', (args, result) => {
      const id = (result as RecurringTransaction | undefined)?.id;
      return typeof id === 'number'
        ? { ...args, input: { ...(args.input as CreateRecurringTransactionInput), id } }
        : null;
    }),
  },
  // Journaled: undo restores the template and its occurrences exactly (a
  // schedule edit regenerates them; re-applying the old schedule would not).
  'recurring.update': {
    execute: async (args, context) =>
      executeJournaled(args, context, () =>
        S().recurring!.updateRecurringTransaction(
          args.id as number,
          args.patch as UpdateRecurringTransactionInput
        )
      ),
    invalidates: [
      ...RECURRING_TEMPLATE_INVALIDATIONS,
      ...RECURRING_OCCURRENCE_INVALIDATIONS,
      ...PROJECTION_CONSUMER_INVALIDATIONS,
    ],
    // The journal restores everything the edit wrote (template, occurrences,
    // a Transfers category it created). The edit back + restoreEdit below is
    // only the fallback when no journal was recorded (mocked services).
    undo: journaledUndo({
      capture: async (args) => {
        const template = await safeCapture(() =>
          S().recurring!.getRecurringTransaction(args.id as number, { includeInactive: true })
        );
        const edit = template ? beginTemplateEdit(args.id as number) : null;
        return edit ? { template, edit } : template;
      },
      build: (args, _result, before) => {
        const captured = before as
          RecurringTransaction | { template: RecurringTransaction; edit: TemplateEdit } | null;
        const template = captured && 'edit' in captured ? captured.template : captured;
        if (!template) return [];
        // What the edit back cannot write: a transfer template's NULL category,
        // and the Transfers category the edit created.
        const journal = finishTemplateEdit(captured && 'edit' in captured ? captured : null);
        const patch: UpdateRecurringTransactionInput = {
          accountId: template.accountId,
          toAccountId: template.toAccountId,
          categoryId: template.categoryId,
          // Older captures have no splits field: no lines.
          splits: template.splits ?? null,
          name: template.name,
          memo: template.memo,
          amount: template.amount,
          direction: template.direction,
          schedule: template.schedule,
          notifyDaysBefore: template.notifyDaysBefore,
          active: template.active,
        };
        return [
          { op: 'recurring.update', args: { id: args.id, patch } },
          ...(journal ? [{ op: 'recurring.restoreEdit', args: { journal } }] : []),
        ];
      },
    }),
  },
  'recurring.delete': {
    execute: async (args) => {
      return await S().recurring!.deleteRecurringTransaction(args.id as number);
    },
    invalidates: [
      ...RECURRING_TEMPLATE_INVALIDATIONS,
      ...RECURRING_OCCURRENCE_INVALIDATIONS,
      ...PROJECTION_CONSUMER_INVALIDATIONS,
    ],
    undo: {
      // The template and its occurrences (posted/skipped history included)
      // come back exactly as they were.
      capture: async (args) =>
        safeCapture(() => S().recurring!.snapshotRecurringTransaction(args.id as number)),
      build: (_args, _result, before) => {
        const snapshot = before as RecurringTemplateSnapshot | null | undefined;
        if (!snapshot?.template) return [];
        return [
          {
            op: 'recurring.restore',
            args: { budgetId: Number(snapshot.template.BudgetID), snapshot },
          },
        ];
      },
    },
  },
  /** Second step of a template create / edit undo: see restoreTemplateEdit. */
  'recurring.restoreEdit': {
    execute: async (args) => {
      if (!isRowJournal(args.journal)) throw new Error('"journal" is required.');
      S().recurring!.restoreTemplateEdit(args.journal);
    },
    invalidates: [
      ...RECURRING_TEMPLATE_INVALIDATIONS,
      ...PROJECTION_CONSUMER_INVALIDATIONS,
      ['categories', '*'],
      ['categoryGroups', '*'],
      ['monthlyBudget', '*'],
    ],
  },
  'recurring.restore': {
    execute: async (args) => {
      S().recurring!.restoreRecurringTransaction(args.snapshot as RecurringTemplateSnapshot);
    },
    invalidates: [
      ...RECURRING_TEMPLATE_INVALIDATIONS,
      ...RECURRING_OCCURRENCE_INVALIDATIONS,
      ...PROJECTION_CONSUMER_INVALIDATIONS,
    ],
  },
  'recurring.markReady': {
    // A transfer template posts two legs sharing a TransferID: mint it here so
    // every device's legs carry the same one (later edits are keyed by it).
    // The payee to post (the template's name, #127) travels with the op too:
    // ops logged before that have none and must keep replaying without one.
    prepare: (input) => {
      const options = (input.options ?? {}) as MarkOccurrenceReadyOptions;
      const args = withClearCash(input, () => {
        const recurring = S().recurring!;
        const { template } = recurring.getOccurrenceWithTemplate(
          recurring.resolveOccurrenceId(options)
        );
        return [
          template.accountId,
          template.toAccountId,
          ...(template.splits ?? []).map((line) => line.transferAccountId),
        ];
      });
      const payee = options.payee === undefined ? templatePayee(options) : undefined;
      if (options.transferId && !payee) return args;
      return {
        ...args,
        options: {
          ...options,
          transferId: options.transferId || newOpRowId(),
          ...(payee ? { payee } : {}),
        },
      };
    },
    execute: async (args) => {
      const ready = await S().recurring!.markOccurrenceReady(
        args.options as MarkOccurrenceReadyOptions
      );
      clearCashRows(args, () => [
        ready.transactionId,
        ready.destinationTransactionId,
        ...(ready.mirrorTransactionIds ?? []),
      ]);
      return ready;
    },
    invalidates: [
      ...RECURRING_OCCURRENCE_INVALIDATIONS,
      ...TRANSACTION_INVALIDATION_KEYS,
      ...RECURRING_TEMPLATE_INVALIDATIONS,
    ],
    undo: {
      capture: async (args) => {
        try {
          const options = args.options as MarkOccurrenceReadyOptions | undefined;
          if (!options) return null;
          const recurring = S().recurring!;
          const occurrence = await recurring.getOccurrenceWithTemplate(
            recurring.resolveOccurrenceId(options)
          );
          // Posting adds the carried payee (and split line payees) to the
          // payee list when missing; undo drops the entries nothing uses.
          const template = occurrence?.template;
          const payees = template
            ? missingPayees(template.budgetId, [
                template.toAccountId == null ? options.payee : undefined,
                ...(template.splits ?? []).map((line) => line.payee),
              ])
            : undefined;
          return { occurrence, categoryMark: captureCategoryMark(), payees };
        } catch (error) {
          console.warn(
            '[OpCodeRegistry] Unable to capture occurrence before markReady undo',
            error
          );
          return null;
        }
      },
      build: (args, result, before) => {
        const options = (args.options ?? {}) as MarkOccurrenceReadyOptions;
        const ready = result as MarkOccurrenceReadyResult | undefined;
        const transactionId = ready?.transactionId;
        const reset = occurrenceArgs(options, ready?.occurrence);
        if (!reset.id || transactionId == null || !Number.isFinite(transactionId)) {
          return [];
        }
        const ops: { op: string; args: Record<string, unknown> }[] = [];
        ops.push({ op: 'transactions.delete', args: { id: transactionId } });
        ops.push({ op: 'recurring.resetOccurrence', args: reset });
        ops.push(...removeAddedPayees((before as { payees?: MissingPayees } | null)?.payees));
        // Posting a transfer re-creates the Transfers category if it was deleted.
        ops.push(
          ...createdCategoriesUndo(
            (before as { categoryMark?: unknown } | null)?.categoryMark,
            ready?.occurrence?.template?.budgetId ?? ready?.occurrence?.budgetId
          )
        );
        return ops;
      },
    },
    // Redo posts under the IDs (and TransferID) of the first run, so the undo
    // entry above (delete by ID) still finds the posting after a redo.
    redo: {
      build: (args, result) => {
        const ready = result as MarkOccurrenceReadyResult | undefined;
        const options = (args.options ?? {}) as MarkOccurrenceReadyOptions;
        if (ready?.transactionId == null) return [{ op: 'recurring.markReady', args }];
        return [
          {
            op: 'recurring.markReady',
            args: {
              ...args,
              options: {
                ...options,
                reuse: {
                  transactionId: ready.transactionId,
                  ...(ready.destinationTransactionId != null
                    ? { destinationTransactionId: ready.destinationTransactionId }
                    : {}),
                  ...(ready.transferId ? { transferId: ready.transferId } : {}),
                  ...(ready.mirrorTransactionIds?.length
                    ? { mirrorTransactionIds: ready.mirrorTransactionIds }
                    : {}),
                },
              },
            },
          },
        ];
      },
    },
  },
  'recurring.skip': {
    execute: async (args) => {
      return await S().recurring!.skipOccurrence(occurrenceRef(args));
    },
    invalidates: [...RECURRING_OCCURRENCE_INVALIDATIONS, ...PROJECTION_CONSUMER_INVALIDATIONS],
    undo: {
      build: (args, result) => [
        {
          op: 'recurring.resetOccurrence',
          args: occurrenceArgs(occurrenceRef(args), result as RecurringOccurrence | undefined),
        },
      ],
    },
  },
  'recurring.markNotified': {
    execute: async (args) => {
      return await S().recurring!.markOccurrenceNotified(occurrenceRef(args));
    },
    invalidates: [...RECURRING_OCCURRENCE_INVALIDATIONS],
  },
  'recurring.resetOccurrence': {
    execute: async (args) => {
      return await S().recurring!.resetOccurrence(occurrenceRef(args));
    },
    invalidates: [...RECURRING_OCCURRENCE_INVALIDATIONS, ...RECURRING_TEMPLATE_INVALIDATIONS],
  },
} satisfies Record<string, OpCodeEntry>;
