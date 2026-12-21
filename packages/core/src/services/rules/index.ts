import { DatabaseAdapter } from '../../database/interface.js';
import { getRow, allRows, run, atomically } from '../../database/sql.js';
import {
  RowCapture,
  isRowJournal,
  journalSize,
  restoreRowJournal,
  type JournalRow,
  type RowJournal,
} from '../../database/row-journal.js';
import { asMilli, ZERO_MILLI, type MilliUnits } from '../../money/index.js';
import { NotFoundError, ValidationError } from '../../types/index.js';
import { safeParseJSON } from '../../utils/json.js';
import { TransactionService } from '../transactions/index.js';
import type { Transaction } from '../transactions/types.js';

import { createLogger } from '../../logger.js';
import { matchesConditionChain } from './condition-groups.js';
import { clock } from '../../utils/clock.js';

const debugLog = createLogger('services:rules');

export type RuleMode = 'continuous' | 'one_time' | 'autofill';

export type RuleConditionField = 'memo' | 'amount' | 'account' | 'payee';

export type MemoConditionOperator = 'equals' | 'contains' | 'regex';
export type PayeeConditionOperator = 'equals' | 'contains' | 'regex';
export type AmountConditionOperator = '>=' | '>' | '<=' | '<' | '=' | '!=';
export type AccountConditionOperator = 'is' | 'is_not';

export type RuleConditionOperator =
  | MemoConditionOperator
  | PayeeConditionOperator
  | AmountConditionOperator
  | AccountConditionOperator;

export type RuleConditionJoin = 'and' | 'or';

export interface RuleCondition {
  field: RuleConditionField;
  operator: RuleConditionOperator;
  value: string | number;
  options?: {
    caseSensitive?: boolean;
  };
  /** Link to the previous condition; defaults to AND, which binds tighter than OR. */
  join?: RuleConditionJoin;
}

export type RuleActionType =
  | 'memo.remove_regex'
  | 'memo.set'
  | 'category.set'
  | 'payee.set'
  | 'amount.set'
  | 'amount.adjust_value'
  | 'amount.adjust_percent'
  | 'account.set'
  | 'label.set';

export interface RuleActionBase<TType extends RuleActionType, TMeta = Record<string, unknown>> {
  type: TType;
  payload: TMeta;
}

export type MemoRemoveRegexAction = RuleActionBase<
  'memo.remove_regex',
  {
    pattern: string;
    flags?: string;
  }
>;

export type MemoSetAction = RuleActionBase<
  'memo.set',
  {
    memo: string;
  }
>;

export type CategorySetAction = RuleActionBase<
  'category.set',
  {
    categoryId: number;
  }
>;

export type PayeeSetAction = RuleActionBase<
  'payee.set',
  {
    payee: string;
  }
>;

export type AmountSetAction = RuleActionBase<
  'amount.set',
  {
    amount: number;
  }
>;

export type AmountAdjustValueAction = RuleActionBase<
  'amount.adjust_value',
  {
    delta: number; // Positive to increase, negative to decrease
  }
>;

export type AmountAdjustPercentAction = RuleActionBase<
  'amount.adjust_percent',
  {
    percent: number; // Positive to increase, negative to decrease
  }
>;

export type AccountSetAction = RuleActionBase<
  'account.set',
  {
    accountId: number;
  }
>;

/** Sets the transaction's label; null clears it. */
export type LabelSetAction = RuleActionBase<
  'label.set',
  {
    labelId: number | null;
  }
>;

export type RuleAction =
  | MemoRemoveRegexAction
  | MemoSetAction
  | CategorySetAction
  | PayeeSetAction
  | AmountSetAction
  | AmountAdjustValueAction
  | AmountAdjustPercentAction
  | AccountSetAction
  | LabelSetAction;

export interface TransactionRule {
  id: number;
  budgetId: number;
  name: string;
  description: string;
  conditions: RuleCondition[];
  actions: RuleAction[];
  mode: RuleMode;
  enabled: boolean;
  oneTimeConsumed: boolean;
  runOrder: number;
  lastRunAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A transaction about to be added, as the continuous rules will see it. */
export interface ContinuousRulePreviewInput {
  memo: string;
  payee: string;
  accountId: number;
  /** Net amount in the budget currency; null when not known yet (amount conditions don't match). */
  amount: number | null;
}

export interface ContinuousRulePreview {
  /** The payee once the rules have run. */
  payee: string;
  /** Set when a rule files the transaction. */
  category?: { categoryId: number; ruleName: string };
}

export type RuleTrigger = 'manual' | 'retroactive' | 'continuous' | 'autofill';
export type RuleRunStatus = 'pending' | 'completed' | 'failed' | 'partial' | 'undone';

export interface TransactionRuleRun {
  id: number;
  ruleId: number;
  trigger: RuleTrigger;
  startedAt: string;
  completedAt?: string | null;
  status: RuleRunStatus;
  transactionCount: number;
  notes: string;
}

export interface TransactionRuleRunChange {
  id: number;
  runId: number;
  ruleId: number;
  transactionId: number;
  actionType: RuleActionType | string;
  field?: string | null;
  oldValue?: unknown;
  newValue?: unknown;
  metadata?: Record<string, unknown> | null;
}

export interface CreateRuleInput {
  budgetId: number;
  name: string;
  description?: string;
  conditions: RuleCondition[];
  actions: RuleAction[];
  mode?: RuleMode;
  enabled?: boolean;
  runOrder?: number;
}

export interface UpdateRuleInput {
  name?: string;
  description?: string;
  conditions?: RuleCondition[];
  actions?: RuleAction[];
  mode?: RuleMode;
  enabled?: boolean;
  runOrder?: number;
  oneTimeConsumed?: boolean;
  lastRunAt?: string | null;
}

export interface CreateRuleRunInput {
  ruleId: number;
  trigger: RuleTrigger;
  status?: RuleRunStatus;
  completedAt?: string | null;
  notes?: string;
  transactionCount?: number;
}

export interface UpdateRuleRunInput {
  runId: number;
  status?: RuleRunStatus;
  completedAt?: string | null;
  notes?: string;
  transactionCount?: number;
}

export interface LogRuleRunChangeInput {
  runId: number;
  ruleId: number;
  transactionId: number;
  actionType: string;
  field?: string | null;
  oldValue?: unknown;
  newValue?: unknown;
  metadata?: Record<string, unknown> | null;
}

export interface ExecuteRuleOptions {
  transactionIds?: number[];
  trigger?: RuleTrigger;
}

export interface RuleExecutionResult {
  run: TransactionRuleRun;
  changes: TransactionRuleRunChange[];
  evaluatedCount: number;
  matchedCount: number;
  errors: string[];
  /** The lastRunAt this execution stored on the rule (redo restores it). */
  lastRunAt?: string;
}

export interface RuleRunUndoResult {
  run: TransactionRuleRun;
  restoredTransactions: number;
}

/** The rule's run bookkeeping, as it was before (undo) or after (redo) a run. */
export interface RuleRunState {
  lastRunAt: string | null;
  oneTimeConsumed: boolean;
}

export interface UndoRunOptions {
  /**
   * Put the rule's lastRunAt/oneTimeConsumed back to exactly these values
   * (captured before the run) instead of deriving them from older runs.
   */
  ruleState?: RuleRunState;
  /**
   * Also accept a failed run (it changed no transaction): it is marked undone
   * and only the rule state goes back. Ctrl+Z of a run uses this; the run
   * history's "Undo run" does not offer failed runs.
   */
  allowFailed?: boolean;
}

export interface RedoRunOptions {
  ruleState?: RuleRunState;
  /** The run row as the original execution left it. */
  run?: { status?: RuleRunStatus; notes?: string; transactionCount?: number };
  /**
   * The run's change rows as logged. Rows that are gone (deleted with their
   * transaction, e.g. by the undo of the add that triggered a continuous
   * run) are put back under their IDs when the transaction exists again.
   */
  changes?: TransactionRuleRunChange[];
}

type RuleRollback = {
  memo?: string;
  categoryId?: number;
  accountId?: number;
  inflow?: number;
  outflow?: number;
  payee?: string;
  /** null clears the label. */
  labelId?: number | null;
};

/** One transaction's write in an undo / redo of a run. */
interface RunStep {
  transactionId: number;
  values: RuleRollback;
  /** Undo of a run logged with a row journal: put those rows back verbatim. */
  journal?: RowJournal;
  /** Category / memo / payee only on a non-transfer row (no balance work, no async). */
  plain: boolean;
}

/**
 * Key in a change row's metadata (the transaction's first change row of the
 * run) holding the row journal of the write that applied the run to it: the
 * previous value of every column it changed, in the row and in the rows the
 * write touched with it (transfer partner, split lines and mirrors).
 */
const ROW_JOURNAL_KEY = 'rowJournal';

/** Tables the journal of a run's write may put back. */
const RUN_RESTORE_TABLES: ReadonlySet<string> = new Set(['transactions', 'transaction_splits']);

/** Transaction columns whose restore can move running / account balances. */
const BALANCE_COLUMNS: ReadonlySet<string> = new Set([
  'AccountID',
  'Date',
  'InflowNative',
  'OutflowNative',
  'InflowConverted',
  'OutflowConverted',
]);

/** Tables rowExists may look in (table names are interpolated into SQL). */
const EXISTENCE_TABLES: ReadonlySet<string> = new Set([
  ...RUN_RESTORE_TABLES,
  'categories',
  'accounts',
  'labels',
]);

/** Tables the undo of a rule delete may put back. */
const RULE_RESTORE_TABLES: ReadonlySet<string> = new Set([
  'transaction_rules',
  'transaction_rule_runs',
  'transaction_rule_run_changes',
]);

/** Above this many rows (runs + changes) a rule delete keeps no history for undo. */
export const RULE_UNDO_ROW_LIMIT = 5000;

const ID_CHUNK = 400;

/** The notes undoRun appends to a run (redo takes them off again). */
const UNDO_NOTES = [
  'Run undone and transactions restored.',
  'Marked as undone (no changes recorded).',
] as const;

function chunked<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += ID_CHUNK) out.push(items.slice(i, i + ID_CHUNK));
  return out;
}

const isEmptyJournal = (journal: RowJournal | null) =>
  !journal || (!journal.changed.length && !journal.deleted.length && !journal.inserted.length);

export interface AutofillApplicationChange {
  ruleId: number;
  ruleName: string;
  field: string;
  value: string | number;
  actionType: string;
}

export interface LogAutofillApplicationInput {
  transactionId: number;
  changes: AutofillApplicationChange[];
}

export interface AutofillApplicationResult {
  runs: TransactionRuleRun[];
  changes: TransactionRuleRunChange[];
}

interface TransactionWorkingState {
  memo: string;
  categoryId: number;
  accountId: number;
  inflow: MilliUnits;
  outflow: MilliUnits;
  payee: string;
  labelId: number | null;
}

interface TransactionRuleRow {
  ID: number | bigint;
  BudgetID: number | bigint;
  Name: string;
  Description: string | null;
  ConditionsJSON: string;
  ActionsJSON: string;
  Mode: string;
  Enabled: number | boolean;
  OneTimeConsumed: number | boolean;
  RunOrder: number;
  LastRunAt: string | null;
  CreatedAt: string;
  UpdatedAt: string;
}

interface TransactionRuleRunRow {
  ID: number | bigint;
  RuleID: number | bigint;
  Trigger: string;
  StartedAt: string;
  CompletedAt: string | null;
  Status: string;
  TransactionCount: number;
  Notes: string;
}

interface TransactionRuleRunChangeRow {
  ID: number | bigint;
  RunID: number | bigint;
  RuleID: number | bigint;
  TransactionID: number | bigint;
  ActionType: string;
  Field: string | null;
  OldValue: string | null;
  NewValue: string | null;
  Metadata: string | null;
}

function toJSON(value: unknown): string {
  try {
    return JSON.stringify(value ?? null);
  } catch {
    return 'null';
  }
}

export class RulesService {
  private transactions: TransactionService;

  constructor(private db: DatabaseAdapter) {
    this.transactions = new TransactionService(db);
    this.ensureSchema();
  }

  listRules(budgetId: number): TransactionRule[] {
    const rows = allRows<TransactionRuleRow>(
      this.db,
      `SELECT * FROM transaction_rules WHERE BudgetID = ? ORDER BY RunOrder ASC, ID ASC`,
      budgetId
    );
    return rows.map((row) => this.mapRule(row));
  }

  getRule(id: number): TransactionRule {
    const row = getRow<TransactionRuleRow>(
      this.db,
      `SELECT * FROM transaction_rules WHERE ID = ? LIMIT 1`,
      id
    );
    if (!row) {
      throw new NotFoundError(`Rule ${id} not found`);
    }
    return this.mapRule(row);
  }

  createRule(input: CreateRuleInput): TransactionRule {
    const description = input.description ?? '';
    const mode = input.mode ?? 'continuous';
    const enabled = input.enabled ?? true;
    const runOrder = input.runOrder ?? 0;

    const result = run(
      this.db,
      `
      INSERT INTO transaction_rules (
        BudgetID,
        Name,
        Description,
        ConditionsJSON,
        ActionsJSON,
        Mode,
        Enabled,
        RunOrder,
        OneTimeConsumed,
        LastRunAt,
        CreatedAt,
        UpdatedAt
      )
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, NULL, datetime('now'), datetime('now'))
    `,
      input.budgetId,
      input.name,
      description,
      toJSON(input.conditions ?? []),
      toJSON(input.actions ?? []),
      mode,
      enabled ? 1 : 0,
      runOrder
    );

    const id = Number(result.lastInsertRowid);
    return this.getRule(id);
  }

  updateRule(id: number, input: UpdateRuleInput): TransactionRule {
    const existing = this.getRule(id);

    const name = input.name ?? existing.name;
    const description = input.description ?? existing.description ?? '';
    const conditions = input.conditions ?? existing.conditions;
    const actions = input.actions ?? existing.actions;
    const mode = input.mode ?? existing.mode;
    const enabled = input.enabled ?? existing.enabled;
    const runOrder = input.runOrder ?? existing.runOrder;
    const consumed =
      typeof input.oneTimeConsumed === 'boolean' ? input.oneTimeConsumed : existing.oneTimeConsumed;
    const lastRunAt =
      input.lastRunAt === undefined ? (existing.lastRunAt ?? null) : input.lastRunAt;

    run(
      this.db,
      `
      UPDATE transaction_rules
      SET
        Name = ?2,
        Description = ?3,
        ConditionsJSON = ?4,
        ActionsJSON = ?5,
        Mode = ?6,
        Enabled = ?7,
        RunOrder = ?8,
        OneTimeConsumed = ?9,
        LastRunAt = ?10,
        UpdatedAt = datetime('now')
      WHERE ID = ?1
    `,
      id,
      name,
      description,
      toJSON(conditions),
      toJSON(actions),
      mode,
      enabled ? 1 : 0,
      runOrder,
      consumed ? 1 : 0,
      lastRunAt ?? null
    );

    return this.getRule(id);
  }

  deleteRule(id: number): void {
    run(this.db, `DELETE FROM transaction_rules WHERE ID = ?`, id);
  }

  /**
   * deleteRule, recording the rule with its run history (runs and change
   * rows cascade with it) so undo can put all of it back under the same IDs.
   * Returns null when nothing was deleted or the history is too large to keep
   * as undo data (undo then restores the rule alone).
   */
  deleteRuleWithUndo(id: number): RowJournal | null {
    return this.db.transaction(() => {
      const capture = new RowCapture(this.db).addKeys('transaction_rules', [id]);
      this.deleteRule(id);
      const journal = capture.finish();
      if (!journal.deleted.length || journalSize(journal) > RULE_UNDO_ROW_LIMIT) return null;
      return journal;
    });
  }

  /**
   * Undo of deleteRuleWithUndo. Change rows of transactions deleted since
   * cannot come back (and say nothing anymore); they are left out, the same
   * way on every device.
   */
  restoreDeletedRule(journal: RowJournal): TransactionRule {
    if (!isRowJournal(journal)) throw new ValidationError('Invalid rule restore data');
    const ruleRow = journal.deleted
      .find((entry) => entry.table === 'transaction_rules')
      ?.rows.find((row) => row.ID !== undefined);
    if (!ruleRow) throw new ValidationError('Invalid rule restore data');
    const deleted = journal.deleted.map((entry) =>
      entry.table === 'transaction_rule_run_changes'
        ? {
            ...entry,
            rows: entry.rows.filter((row) =>
              this.rowExists('transactions', Number(row.TransactionID))
            ),
          }
        : entry
    );
    this.db.transaction(() =>
      restoreRowJournal(this.db, { ...journal, deleted }, RULE_RESTORE_TABLES)
    );
    return this.getRule(Number(ruleRow.ID));
  }

  restoreRule(snapshot: TransactionRule): TransactionRule {
    if (!snapshot?.id) {
      throw new ValidationError('Cannot restore rule without an ID');
    }

    run(
      this.db,
      `
      INSERT INTO transaction_rules (
        ID,
        BudgetID,
        Name,
        Description,
        ConditionsJSON,
        ActionsJSON,
        Mode,
        Enabled,
        OneTimeConsumed,
        RunOrder,
        LastRunAt,
        CreatedAt,
        UpdatedAt
      )
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
      ON CONFLICT(ID) DO UPDATE SET
        BudgetID = excluded.BudgetID,
        Name = excluded.Name,
        Description = excluded.Description,
        ConditionsJSON = excluded.ConditionsJSON,
        ActionsJSON = excluded.ActionsJSON,
        Mode = excluded.Mode,
        Enabled = excluded.Enabled,
        OneTimeConsumed = excluded.OneTimeConsumed,
        RunOrder = excluded.RunOrder,
        LastRunAt = excluded.LastRunAt,
        CreatedAt = excluded.CreatedAt,
        UpdatedAt = excluded.UpdatedAt
    `,
      snapshot.id,
      snapshot.budgetId,
      snapshot.name,
      snapshot.description ?? '',
      toJSON(snapshot.conditions ?? []),
      toJSON(snapshot.actions ?? []),
      snapshot.mode ?? 'continuous',
      snapshot.enabled ? 1 : 0,
      snapshot.oneTimeConsumed ? 1 : 0,
      snapshot.runOrder ?? 0,
      snapshot.lastRunAt ?? null,
      snapshot.createdAt ?? clock.date().toISOString(),
      snapshot.updatedAt ?? clock.date().toISOString()
    );

    return this.getRule(snapshot.id);
  }

  createRun(input: CreateRuleRunInput): TransactionRuleRun {
    const completedAt = input.completedAt ?? null;
    const status = input.status ?? 'pending';
    const notes = input.notes ?? '';
    const transactionCount = input.transactionCount ?? 0;

    const result = run(
      this.db,
      `
      INSERT INTO transaction_rule_runs (
        RuleID,
        Trigger,
        StartedAt,
        CompletedAt,
        Status,
        TransactionCount,
        Notes
      )
      VALUES (?1, ?2, datetime('now'), ?3, ?4, ?5, ?6)
    `,
      input.ruleId,
      input.trigger,
      completedAt,
      status,
      transactionCount,
      notes
    );

    const id = Number(result.lastInsertRowid);
    return this.getRun(id);
  }

  updateRun(input: UpdateRuleRunInput): TransactionRuleRun {
    run(
      this.db,
      `
      UPDATE transaction_rule_runs
      SET
        Status = COALESCE(?2, Status),
        CompletedAt = CASE WHEN ?3 IS NOT NULL THEN ?3 ELSE CompletedAt END,
        Notes = COALESCE(?4, Notes),
        TransactionCount = COALESCE(?5, TransactionCount)
      WHERE ID = ?1
    `,
      input.runId,
      input.status ?? null,
      input.completedAt ?? null,
      input.notes ?? null,
      input.transactionCount ?? null
    );

    return this.getRun(input.runId);
  }

  logRunChange(input: LogRuleRunChangeInput): TransactionRuleRunChange {
    const result = run(
      this.db,
      `
      INSERT INTO transaction_rule_run_changes (
        RunID,
        RuleID,
        TransactionID,
        ActionType,
        Field,
        OldValue,
        NewValue,
        Metadata
      )
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
    `,
      input.runId,
      input.ruleId,
      input.transactionId,
      input.actionType,
      input.field ?? null,
      input.oldValue === undefined ? null : toJSON(input.oldValue),
      input.newValue === undefined ? null : toJSON(input.newValue),
      input.metadata ? toJSON(input.metadata) : null
    );

    const id = Number(result.lastInsertRowid);
    return this.getRunChange(id);
  }

  async executeRule(
    ruleId: number,
    options: ExecuteRuleOptions = {}
  ): Promise<RuleExecutionResult> {
    const trigger = options.trigger ?? 'manual';
    const runStart = this.createRun({ ruleId, trigger, status: 'pending' });
    let runRecord = runStart;
    const changes: TransactionRuleRunChange[] = [];
    const errors: string[] = [];

    try {
      const rule = this.getRule(ruleId);
      const transactions = this.getCandidateTransactions(rule.budgetId, options.transactionIds);
      let matchedCount = 0;
      // One schema read per run, shared by the per-row journals.
      let journalBase: RowCapture | null = null;
      const newCapture = () => (journalBase ??= new RowCapture(this.db)).fork();

      for (const tx of transactions) {
        if (!this.matchesRuleConditions(rule.conditions, tx)) {
          continue;
        }

        try {
          const appliedChanges = await this.applyRuleActions(rule, tx, runRecord.id, newCapture);
          if (appliedChanges.length > 0) {
            changes.push(...appliedChanges);
            matchedCount += 1;
          }
        } catch (error) {
          const message =
            error instanceof Error
              ? error.message
              : `Unknown error applying rule to transaction ${tx.ID}`;
          errors.push(`Transaction ${tx.ID}: ${message}`);
        }
      }

      const status: RuleRunStatus =
        errors.length === 0 ? 'completed' : matchedCount > 0 ? 'partial' : 'failed';

      runRecord = this.updateRun({
        runId: runRecord.id,
        status,
        completedAt: clock.date().toISOString(),
        transactionCount: matchedCount,
        notes: errors.slice(0, 5).join('; ').slice(0, 500),
      });

      const timestamp = clock.date().toISOString();
      this.updateRule(ruleId, {
        lastRunAt: timestamp,
        oneTimeConsumed: rule.mode === 'one_time' ? true : undefined,
      });

      return {
        run: runRecord,
        changes,
        evaluatedCount: transactions.length,
        matchedCount,
        errors,
        lastRunAt: timestamp,
      };
    } catch (error) {
      this.updateRun({
        runId: runRecord.id,
        status: 'failed',
        completedAt: clock.date().toISOString(),
        notes: error instanceof Error ? error.message : 'Rule execution failed',
      });
      throw error;
    }
  }

  async undoRun(runId: number, options: UndoRunOptions = {}): Promise<RuleRunUndoResult> {
    const run = this.getRun(runId);
    if (!run.completedAt) {
      throw new ValidationError('Cannot undo a run that has not completed');
    }

    const changes = this.listRunChanges(runId);
    const failedWithoutChanges =
      options.allowFailed === true && run.status === 'failed' && changes.length === 0;
    if (run.status !== 'completed' && run.status !== 'partial' && !failedWithoutChanges) {
      throw new ValidationError('Only completed runs can be undone');
    }

    if (!changes.length) {
      return this.db.transaction(() => {
        if (options.ruleState) {
          this.updateRule(run.ruleId, {
            lastRunAt: options.ruleState.lastRunAt,
            oneTimeConsumed: options.ruleState.oneTimeConsumed,
          });
        }
        const updated = this.updateRun({
          runId,
          status: 'undone',
          notes: this.appendNote(run.notes, 'Marked as undone (no changes recorded).'),
        });
        return { run: updated, restoredTransactions: 0 };
      });
    }

    // Validate everything before writing anything.
    this.assertNoLaterRunOverlap(runId, changes);
    const steps = this.planRunSteps(this.rollbackValues(changes), this.runJournals(changes));

    const finalize = () => {
      const rule = this.getRule(run.ruleId);
      if (options.ruleState) {
        this.updateRule(rule.id, {
          lastRunAt: options.ruleState.lastRunAt,
          oneTimeConsumed: options.ruleState.oneTimeConsumed,
        });
      } else {
        let previousCompletedAt: string | null = null;
        const prevRow = getRow<{ CompletedAt: string | null }>(
          this.db,
          `SELECT CompletedAt FROM transaction_rule_runs WHERE RuleID = ? AND ID <> ? AND CompletedAt IS NOT NULL ORDER BY datetime(CompletedAt) DESC, ID DESC LIMIT 1`,
          run.ruleId,
          runId
        );
        if (prevRow?.CompletedAt) {
          previousCompletedAt = String(prevRow.CompletedAt);
        }

        this.updateRule(rule.id, {
          lastRunAt: previousCompletedAt,
          oneTimeConsumed: rule.mode === 'one_time' ? false : undefined,
        });
      }

      this.updateRun({
        runId,
        status: 'undone',
        notes: this.appendNote(run.notes, 'Run undone and transactions restored.'),
        completedAt: run.completedAt,
        transactionCount: steps.length,
      });
    };

    await this.applyRunSteps(steps, 'restore', finalize);

    return {
      run: this.getRun(runId),
      restoredTransactions: steps.length,
    };
  }

  /**
   * Re-apply an undone run (redo): put back the new values its logged changes
   * recorded, the rule's run bookkeeping and the run row's status, so a later
   * undoRun of the same run works again. All or nothing, like undoRun.
   */
  async redoRun(runId: number, options: RedoRunOptions = {}): Promise<RuleRunUndoResult> {
    const run = this.getRun(runId);
    if (run.status !== 'undone') {
      throw new ValidationError('Only an undone run can be redone');
    }
    const existing = this.listRunChanges(runId);
    const missing = this.missingRunChanges(run, existing, options.changes);
    const changes = [...existing, ...missing].sort((a, b) => a.id - b.id);
    const steps = this.planRunSteps(this.forwardValues(changes), new Map());

    const finalize = () => {
      for (const change of missing) this.insertRunChange(change);
      const rule = this.getRule(run.ruleId);
      this.updateRule(rule.id, {
        lastRunAt: options.ruleState?.lastRunAt ?? run.completedAt ?? null,
        oneTimeConsumed:
          options.ruleState?.oneTimeConsumed ?? (rule.mode === 'one_time' ? true : undefined),
      });

      // The undo appended a note; put the row back as the run left it.
      run_updateRunExact(this.db, runId, {
        status: options.run?.status ?? 'completed',
        notes: options.run?.notes ?? this.withoutUndoNote(run.notes),
        transactionCount: options.run?.transactionCount ?? steps.length,
      });
    };

    await this.applyRunSteps(steps, 'reapply', finalize);

    return { run: this.getRun(runId), restoredTransactions: steps.length };
  }

  /**
   * A run can be undone unless a later run that is still applied changed one
   * of the same transactions: putting the old values back would overwrite
   * that run's work. Later runs on other transactions (a continuous rule
   * after an add) don't matter. Decided by run IDs, which every device
   * assigns alike, so the answer is the same everywhere.
   */
  private assertNoLaterRunOverlap(runId: number, changes: TransactionRuleRunChange[]): void {
    const ids = [...new Set(changes.map((change) => change.transactionId))];
    for (const part of chunked(ids)) {
      const overlap = getRow<{ ID: number }>(
        this.db,
        `SELECT r.ID AS ID
           FROM transaction_rule_run_changes c
           JOIN transaction_rule_runs r ON r.ID = c.RunID
          WHERE c.RunID > ? AND r.Status IN ('completed', 'partial')
            AND c.TransactionID IN (${part.map(() => '?').join(', ')})
          LIMIT 1`,
        runId,
        ...part
      );
      if (overlap) {
        throw new ValidationError(
          'Only the most recent completed run can be undone: a later rule run changed the same transactions. Undo that run first.'
        );
      }
    }
  }

  /** Old values per transaction, from a run's logged changes (undo). */
  private rollbackValues(changes: TransactionRuleRunChange[]): Map<number, RuleRollback> {
    const rollbackMap = new Map<number, RuleRollback>();

    for (const change of changes) {
      const metadata = (change.metadata ?? {}) as Record<string, unknown>;
      const entry = rollbackMap.get(change.transactionId) ?? {};

      switch (change.field) {
        case 'memo': {
          const oldMemo =
            typeof metadata.oldMemo === 'string'
              ? (metadata.oldMemo as string)
              : ((change.oldValue as string) ?? '');
          entry.memo = oldMemo ?? '';
          break;
        }
        case 'categoryId': {
          const oldCategory = Number(
            metadata.previousCategoryId ?? metadata.categoryId ?? change.oldValue
          );
          if (Number.isFinite(oldCategory)) {
            entry.categoryId = oldCategory;
          }
          break;
        }
        case 'accountId': {
          const oldAccount = Number(
            metadata.previousAccountId ?? metadata.accountId ?? change.oldValue
          );
          if (Number.isFinite(oldAccount)) {
            entry.accountId = oldAccount;
          }
          break;
        }
        case 'payee': {
          let oldPayee: string;
          if (typeof metadata.previousPayee === 'string') {
            oldPayee = metadata.previousPayee;
          } else if (typeof change.oldValue === 'string') {
            oldPayee = change.oldValue;
          } else {
            oldPayee = '';
          }
          entry.payee = oldPayee;
          break;
        }
        case 'labelId': {
          const previous = metadata.previousLabelId ?? change.oldValue;
          entry.labelId = Number(previous) > 0 ? Number(previous) : null;
          break;
        }
        case 'amount': {
          const oldInflow = Number(metadata.oldInflow ?? change.oldValue);
          const oldOutflow = Number(metadata.oldOutflow ?? 0);
          if (Number.isFinite(oldInflow)) entry.inflow = oldInflow;
          if (Number.isFinite(oldOutflow)) entry.outflow = oldOutflow;
          break;
        }
        default:
          break;
      }

      rollbackMap.set(change.transactionId, entry);
    }
    return rollbackMap;
  }

  /** New values per transaction, from a run's logged changes (redo). */
  private forwardValues(changes: TransactionRuleRunChange[]): Map<number, RuleRollback> {
    const forward = new Map<number, RuleRollback>();
    for (const change of changes) {
      const metadata = (change.metadata ?? {}) as Record<string, unknown>;
      const entry = forward.get(change.transactionId) ?? {};
      switch (change.field) {
        case 'memo':
          entry.memo =
            typeof metadata.newMemo === 'string'
              ? metadata.newMemo
              : typeof change.newValue === 'string'
                ? change.newValue
                : '';
          break;
        case 'categoryId': {
          const next = Number(metadata.nextCategoryId ?? change.newValue);
          if (Number.isFinite(next)) entry.categoryId = next;
          break;
        }
        case 'accountId': {
          const next = Number(metadata.nextAccountId ?? change.newValue);
          if (Number.isFinite(next)) entry.accountId = next;
          break;
        }
        case 'payee':
          entry.payee =
            typeof metadata.nextPayee === 'string'
              ? metadata.nextPayee
              : typeof change.newValue === 'string'
                ? change.newValue
                : '';
          break;
        case 'labelId': {
          const next = metadata.nextLabelId ?? change.newValue;
          entry.labelId = Number(next) > 0 ? Number(next) : null;
          break;
        }
        case 'amount': {
          const inflow = Number(metadata.newInflow);
          const outflow = Number(metadata.newOutflow);
          if (Number.isFinite(inflow)) entry.inflow = inflow;
          if (Number.isFinite(outflow)) entry.outflow = outflow;
          break;
        }
        default:
          break;
      }
      forward.set(change.transactionId, entry);
    }
    return forward;
  }

  /** The row journal logged with each transaction's write, if any. */
  private runJournals(changes: TransactionRuleRunChange[]): Map<number, RowJournal> {
    const journals = new Map<number, RowJournal>();
    for (const change of changes) {
      const journal = (change.metadata as Record<string, unknown> | null)?.[ROW_JOURNAL_KEY];
      if (isRowJournal(journal) && !journals.has(change.transactionId)) {
        journals.set(change.transactionId, journal);
      }
    }
    return journals;
  }

  /**
   * What undo / redo of a run writes, decided before anything is written and
   * only from the current database (so every device decides alike):
   * - a transaction deleted since is skipped;
   * - a category that no longer exists is not written back (the row keeps the
   *   category it has now);
   * - a row whose account no longer exists is skipped.
   */
  private planRunSteps(
    values: Map<number, RuleRollback>,
    journals: Map<number, RowJournal>
  ): RunStep[] {
    const steps: RunStep[] = [];
    for (const [transactionId, raw] of values) {
      const tx = getRow<{ TransferID: string | null }>(
        this.db,
        'SELECT TransferID FROM transactions WHERE ID = ?',
        transactionId
      );
      if (!tx) continue;
      const journal = journals.get(transactionId);
      if (journal) {
        const usable = this.usableJournal(journal);
        if (usable && !isEmptyJournal(usable)) {
          steps.push({ transactionId, values: {}, journal: usable, plain: false });
        }
        continue;
      }
      const next: RuleRollback = { ...raw };
      if (
        next.categoryId !== undefined &&
        next.categoryId > 0 &&
        !this.rowExists('categories', next.categoryId)
      ) {
        delete next.categoryId;
      }
      if (
        next.labelId !== undefined &&
        next.labelId !== null &&
        !this.rowExists('labels', next.labelId)
      ) {
        delete next.labelId;
      }
      if (next.accountId !== undefined && !this.rowExists('accounts', next.accountId)) continue;
      if (Object.keys(next).length === 0) continue;
      const structural =
        next.accountId !== undefined || next.inflow !== undefined || next.outflow !== undefined;
      steps.push({ transactionId, values: next, plain: !tx.TransferID && !structural });
    }
    return steps;
  }

  /** A logged row journal minus what can no longer be written back (see planRunSteps). */
  private usableJournal(journal: RowJournal): RowJournal | null {
    const refsOk = (values: JournalRow): boolean => {
      for (const column of ['AccountID', 'TransferAccountID']) {
        const id = values[column];
        if (typeof id === 'number' && id > 0 && !this.rowExists('accounts', id)) return false;
      }
      return true;
    };
    const changed: RowJournal['changed'] = [];
    for (const entry of journal.changed) {
      if (!refsOk(entry.values)) return null;
      const values = { ...entry.values };
      const category = values.CategoryID;
      if (typeof category === 'number' && category > 0 && !this.rowExists('categories', category)) {
        delete values.CategoryID;
      }
      const label = values.LabelID;
      if (typeof label === 'number' && label > 0 && !this.rowExists('labels', label)) {
        delete values.LabelID;
      }
      if (Object.keys(values).length) changed.push({ ...entry, values });
    }
    const deleted: RowJournal['deleted'] = [];
    for (const entry of journal.deleted) {
      if (!entry.rows.every(refsOk)) return null;
      const rows = entry.rows.filter((row) => !this.rowExists(entry.table, Number(row.ID)));
      if (rows.length) deleted.push({ ...entry, rows });
    }
    return { ...journal, changed, deleted };
  }

  private labelExists(labelId: number, budgetId: number): boolean {
    return Boolean(
      getRow(this.db, 'SELECT 1 AS ok FROM labels WHERE ID = ? AND BudgetID = ?', labelId, budgetId)
    );
  }

  private rowExists(table: string, id: number): boolean {
    if (!EXISTENCE_TABLES.has(table)) throw new Error(`Unexpected table ${table}`);
    return Boolean(getRow(this.db, `SELECT 1 AS ok FROM "${table}" WHERE ID = ?`, id));
  }

  /**
   * Apply the steps and the run bookkeeping (`finalize`) all or nothing.
   * Journal and plain steps are synchronous and run in one DB transaction.
   * Steps that need the full transaction update (a re-conversion may fetch a
   * rate) cannot share one; their rows are captured first and put back if any
   * step or the bookkeeping fails.
   */
  private async applyRunSteps(
    steps: RunStep[],
    purpose: 'restore' | 'reapply',
    finalize: () => void
  ): Promise<void> {
    const recalc = new Set<number>();
    const rebuildBalances = () => {
      if (recalc.size) this.transactions.recalculateAccountBalances([...recalc]);
    };
    if (steps.every((step) => step.journal || step.plain)) {
      this.db.transaction(() => {
        for (const step of steps) this.applyStepNow(step, purpose, recalc);
        rebuildBalances();
        finalize();
      });
      return;
    }
    const guard = this.captureRunGuard(steps.map((step) => step.transactionId));
    try {
      for (const step of steps) {
        if (step.journal || step.plain) {
          atomically(this.db, () => this.applyStepNow(step, purpose, recalc));
        } else {
          await this.applyRunValues(step.transactionId, step.values, purpose);
        }
      }
      atomically(this.db, () => {
        rebuildBalances();
        finalize();
      });
    } catch (error) {
      this.revertRunGuard(guard);
      throw error;
    }
  }

  private applyStepNow(step: RunStep, purpose: 'restore' | 'reapply', recalc: Set<number>): void {
    try {
      if (step.journal) {
        this.restoreRunJournal(step.journal, recalc);
        return;
      }
      const tx = this.transactions.getTransactionByID(step.transactionId);
      const { values } = step;
      this.transactions.updatePlainTransactionMetadata(
        step.transactionId,
        Number(values.categoryId ?? tx.CategoryID ?? 0),
        values.memo ?? tx.Memo ?? '',
        values.payee
      );
      if (values.labelId !== undefined) {
        this.transactions.setTransactionLabel(step.transactionId, values.labelId);
      }
    } catch (error) {
      throw new Error(
        `Failed to ${purpose} transaction ${step.transactionId}: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * Put a write's rows back verbatim. When that can move balances (amounts,
   * account or date changed, rows came or went), the accounts involved are
   * added to `recalc` for the caller to rebuild once.
   */
  private restoreRunJournal(journal: RowJournal, recalc: Set<number>): void {
    const ids = new Set<number>();
    const accounts = new Set<number>();
    let moved = journal.deleted.length > 0 || journal.inserted.length > 0;
    for (const entry of journal.changed) {
      if (entry.table !== 'transactions') continue;
      entry.ids.forEach((id) => ids.add(Number(id)));
      if (Object.keys(entry.values).some((column) => BALANCE_COLUMNS.has(column))) moved = true;
      if (typeof entry.values.AccountID === 'number') accounts.add(entry.values.AccountID);
    }
    for (const entry of journal.deleted) {
      if (entry.table !== 'transactions') continue;
      for (const row of entry.rows) {
        ids.add(Number(row.ID));
        if (typeof row.AccountID === 'number') accounts.add(row.AccountID);
      }
    }
    for (const entry of journal.inserted) {
      if (entry.table === 'transactions') entry.ids.forEach((id) => ids.add(Number(id)));
    }
    if (moved) this.addAccountsOf([...ids], accounts);
    restoreRowJournal(this.db, journal, RUN_RESTORE_TABLES);
    if (!moved) return;
    this.addAccountsOf([...ids], accounts);
    accounts.forEach((account) => recalc.add(account));
  }

  /** Adds the AccountID of each existing transaction in `ids` to `accounts`. */
  private addAccountsOf(ids: number[], accounts: Set<number>): void {
    for (const part of chunked(ids)) {
      for (const row of allRows<{ AccountID: number }>(
        this.db,
        `SELECT AccountID FROM transactions WHERE ID IN (${part.map(() => '?').join(', ')})`,
        ...part
      ))
        accounts.add(Number(row.AccountID));
    }
  }

  /** Rows the steps of an undo / redo can touch, captured to put back on failure. */
  private captureRunGuard(transactionIds: number[]) {
    const related = this.transactions.getTransactionsForDelete(transactionIds);
    const ids = related.map((tx) => Number(tx.ID));
    const capture = new RowCapture(this.db)
      .watchInserts('transactions')
      .watchInserts('transaction_splits')
      .addKeys('transactions', ids, false);
    for (const part of chunked(ids)) {
      capture.addWhere(
        'transaction_splits',
        `TransactionID IN (${part.map(() => '?').join(', ')})`,
        ...part
      );
    }
    return { capture, ids, accounts: new Set(related.map((tx) => Number(tx.AccountID))) };
  }

  private revertRunGuard(guard: ReturnType<RulesService['captureRunGuard']>): void {
    try {
      atomically(this.db, () => {
        restoreRowJournal(this.db, guard.capture.finish(), RUN_RESTORE_TABLES);
        for (const part of chunked(guard.ids)) {
          for (const row of allRows<{ AccountID: number }>(
            this.db,
            `SELECT AccountID FROM transactions WHERE ID IN (${part.map(() => '?').join(', ')})`,
            ...part
          ))
            guard.accounts.add(Number(row.AccountID));
        }
        this.transactions.recalculateAccountBalances([...guard.accounts]);
      });
    } catch (error) {
      console.error('[RulesService] Failed to roll back a rule run undo/redo', error);
    }
  }

  /** Snapshot change rows of `run` that are not in the database and can be put back. */
  private missingRunChanges(
    run: TransactionRuleRun,
    existing: TransactionRuleRunChange[],
    snapshot: TransactionRuleRunChange[] | undefined
  ): TransactionRuleRunChange[] {
    if (!Array.isArray(snapshot) || !snapshot.length) return [];
    const have = new Set(existing.map((change) => change.id));
    const missing: TransactionRuleRunChange[] = [];
    for (const change of snapshot) {
      const id = Number(change?.id);
      if (!Number.isSafeInteger(id) || id <= 0 || have.has(id)) continue;
      if (Number(change.runId) !== run.id || Number(change.ruleId) !== run.ruleId) continue;
      if (!this.rowExists('transactions', Number(change.transactionId))) continue;
      if (getRow(this.db, 'SELECT 1 AS ok FROM transaction_rule_run_changes WHERE ID = ?', id)) {
        continue;
      }
      have.add(id);
      missing.push({ ...change, id, transactionId: Number(change.transactionId) });
    }
    return missing;
  }

  /** logRunChange under the change's own ID (redo). */
  private insertRunChange(change: TransactionRuleRunChange): void {
    run(
      this.db,
      `
      INSERT INTO transaction_rule_run_changes (
        ID, RunID, RuleID, TransactionID, ActionType, Field, OldValue, NewValue, Metadata
      )
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
    `,
      change.id,
      change.runId,
      change.ruleId,
      change.transactionId,
      change.actionType,
      change.field ?? null,
      change.oldValue === undefined ? null : toJSON(change.oldValue),
      change.newValue === undefined ? null : toJSON(change.newValue),
      change.metadata ? toJSON(change.metadata) : null
    );
  }

  /**
   * Write a run's values onto one transaction, the way applyRuleActions does:
   * metadata-only edits of a non-transfer row go through the plain metadata
   * update (no amount re-conversion); anything else through updateTransaction.
   */
  private async applyRunValues(
    transactionId: number,
    values: RuleRollback,
    purpose: 'restore' | 'reapply'
  ): Promise<void> {
    try {
      const tx = this.transactions.getTransactionByID(transactionId);
      const nextCategory = Number(values.categoryId ?? tx.CategoryID ?? 0);
      const nextMemo = values.memo ?? tx.Memo ?? '';
      // Undefined keeps the stored payee as it is.
      const nextPayee = values.payee;
      const structural =
        values.accountId !== undefined ||
        values.inflow !== undefined ||
        values.outflow !== undefined;
      if (!tx.TransferID && !structural) {
        this.transactions.updatePlainTransactionMetadata(
          transactionId,
          nextCategory,
          nextMemo,
          nextPayee
        );
        if (values.labelId !== undefined) {
          this.transactions.setTransactionLabel(transactionId, values.labelId);
        }
        return;
      }
      await this.transactions.updateTransaction(
        transactionId,
        asMilli(Number(values.inflow ?? tx.InflowConverted ?? 0)),
        asMilli(Number(values.outflow ?? tx.OutflowConverted ?? 0)),
        Number(values.accountId ?? tx.AccountID ?? 0),
        nextCategory,
        tx.Date,
        nextMemo,
        nextPayee
      );
      if (values.labelId !== undefined) {
        this.transactions.setTransactionLabel(transactionId, values.labelId);
      }
    } catch (error) {
      throw new Error(
        `Failed to ${purpose} transaction ${transactionId}: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  private appendNote(existing: string | undefined, message: string): string {
    const prefix = existing?.trim() ? `${existing.trim()}\n` : '';
    return `${prefix}${message}`;
  }

  /** A run's notes without the note undoRun appended (appendNote), for redo. */
  private withoutUndoNote(notes: string | undefined): string | null {
    for (const message of UNDO_NOTES) {
      if (notes === message) return null;
      if (notes?.endsWith(`\n${message}`)) return notes.slice(0, -message.length - 1);
    }
    return notes ?? null;
  }

  listRuns(ruleId: number, limit = 20, offset = 0): TransactionRuleRun[] {
    const rows = allRows<TransactionRuleRunRow>(
      this.db,
      `SELECT * FROM transaction_rule_runs WHERE RuleID = ? ORDER BY StartedAt DESC, ID DESC LIMIT ? OFFSET ?`,
      ruleId,
      limit,
      offset
    );
    return rows.map((row) => this.mapRun(row));
  }

  listRunChanges(runId: number): TransactionRuleRunChange[] {
    const rows = allRows<TransactionRuleRunChangeRow>(
      this.db,
      `SELECT * FROM transaction_rule_run_changes WHERE RunID = ? ORDER BY ID ASC`,
      runId
    );
    return rows.map((row) => this.mapRunChange(row));
  }

  /**
   * IDs of the transactions a run of `ruleId` (over `transactionIds`, or the
   * whole budget) would apply its actions to, the way executeRule picks them.
   * No writes.
   */
  matchingTransactionIds(ruleId: number, transactionIds?: number[]): number[] {
    const rule = this.getRule(ruleId);
    return this.getCandidateTransactions(rule.budgetId, transactionIds)
      .filter((tx) => this.matchesRuleConditions(rule.conditions, tx))
      .map((tx) => tx.ID);
  }

  /**
   * What the enabled continuous rules will make of transactions that are about
   * to be added, one result per input, in run order like the run after the add
   * (each rule sees what the earlier ones changed). No writes. Only payee and
   * category are reported.
   */
  previewContinuousRules(
    budgetId: number,
    inputs: ContinuousRulePreviewInput[]
  ): ContinuousRulePreview[] {
    const rules = this.listRules(budgetId).filter(
      (rule) => rule.enabled && rule.mode === 'continuous'
    );
    if (rules.length === 0) return inputs.map(({ payee }) => ({ payee }));
    const categoryIds = new Set(
      allRows<{ ID: number }>(
        this.db,
        `SELECT ID FROM categories WHERE BudgetID = ?`,
        budgetId
      ).map((row) => Number(row.ID))
    );

    return inputs.map((input) => {
      const state = { ...input };
      let category: ContinuousRulePreview['category'];
      for (const rule of rules) {
        const seen = {
          Memo: state.memo,
          Payee: state.payee,
          AccountID: state.accountId,
          InflowConverted: state.amount ?? 0,
          OutflowConverted: 0,
        } as Transaction;
        const matches =
          rule.conditions.length === 0 ||
          matchesConditionChain(
            rule.conditions,
            (condition) =>
              !(condition?.field === 'amount' && state.amount === null) &&
              this.matchesCondition(condition, seen)
          );
        if (!matches) continue;
        for (const action of rule.actions ?? []) {
          if (action.type === 'payee.set') state.payee = String(action.payload?.payee ?? '').trim();
          else if (action.type === 'memo.set') {
            state.memo = String(action.payload?.memo ?? '').trim();
          } else if (action.type === 'account.set') {
            state.accountId = Number(action.payload?.accountId);
          } else if (action.type === 'memo.remove_regex') {
            state.memo = this.withoutPattern(state.memo, action);
          } else if (action.type === 'category.set') {
            const categoryId = Number(action.payload?.categoryId);
            if (categoryIds.has(categoryId)) category = { categoryId, ruleName: rule.name };
          } else if (action.type.startsWith('amount.')) state.amount = null;
        }
      }
      return { payee: state.payee, ...(category ? { category } : {}) };
    });
  }

  private withoutPattern(memo: string, action: MemoRemoveRegexAction): string {
    const flags = action.payload?.flags ?? 'gi';
    try {
      const regex = new RegExp(action.payload.pattern, flags.includes('g') ? flags : `${flags}g`);
      return memo.replace(regex, ' ').replace(/\s+/g, ' ').trim();
    } catch {
      return memo;
    }
  }

  private getCandidateTransactions(budgetId: number, transactionIds?: number[]): Transaction[] {
    let rows: Transaction[];
    if (transactionIds && transactionIds.length > 0) {
      const placeholders = transactionIds.map(() => '?').join(',');
      rows = allRows<Transaction>(
        this.db,
        `SELECT * FROM transactions WHERE BudgetID = ? AND ID IN (${placeholders}) ORDER BY Date ASC, ID ASC`,
        budgetId,
        ...transactionIds
      );
    } else {
      rows = allRows<Transaction>(
        this.db,
        `SELECT * FROM transactions WHERE BudgetID = ? ORDER BY Date ASC, ID ASC`,
        budgetId
      );
    }
    return rows;
  }

  private matchesRuleConditions(conditions: RuleCondition[], transaction: Transaction): boolean {
    if (!conditions || conditions.length === 0) return true;
    return matchesConditionChain(conditions, (condition) =>
      this.matchesCondition(condition, transaction)
    );
  }

  /**
   * Shared matcher for the text-valued condition fields (memo, payee).
   */
  private matchesTextCondition(text: string, condition: RuleCondition): boolean {
    const value = String(condition.value ?? '');
    const caseSensitive = Boolean(condition.options?.caseSensitive);
    const textForCompare = caseSensitive ? text : text.toLowerCase();
    const valueForCompare = caseSensitive ? value : value.toLowerCase();

    switch (condition.operator as MemoConditionOperator | PayeeConditionOperator) {
      case 'equals':
        return textForCompare === valueForCompare;
      case 'contains':
        return valueForCompare.length === 0 ? false : textForCompare.includes(valueForCompare);
      case 'regex':
        try {
          const flags = condition.options?.caseSensitive ? 'g' : 'gi';
          const regex = new RegExp(value, flags);
          return regex.test(text);
        } catch {
          return false;
        }
      default:
        return false;
    }
  }

  private matchesCondition(condition: RuleCondition, transaction: Transaction): boolean {
    if (!condition) return false;

    switch (condition.field) {
      case 'memo':
        return this.matchesTextCondition((transaction.Memo ?? '').toString(), condition);
      case 'amount': {
        const amount = this.roundCurrency(
          Number(transaction.InflowConverted || 0) - Number(transaction.OutflowConverted || 0)
        );
        const compareTo = Number(condition.value);
        if (!Number.isFinite(compareTo)) return false;

        switch (condition.operator as AmountConditionOperator) {
          case '=':
            return this.amountsEqual(amount, compareTo);
          case '!=':
            return !this.amountsEqual(amount, compareTo);
          case '>':
            return amount > compareTo;
          case '>=':
            return amount >= compareTo;
          case '<':
            return amount < compareTo;
          case '<=':
            return amount <= compareTo;
          default:
            return false;
        }
      }
      case 'account': {
        const accountId = Number(transaction.AccountID ?? 0);
        const targetId = Number(condition.value);
        if (!Number.isFinite(targetId)) return false;

        switch (condition.operator as AccountConditionOperator) {
          case 'is':
            return accountId === targetId;
          case 'is_not':
            return accountId !== targetId;
          default:
            return false;
        }
      }
      case 'payee':
        return this.matchesTextCondition((transaction.Payee ?? '').toString(), condition);
      default:
        return false;
    }
  }

  private async applyRuleActions(
    rule: TransactionRule,
    transaction: Transaction,
    runId: number,
    newCapture: () => RowCapture = () => new RowCapture(this.db)
  ): Promise<TransactionRuleRunChange[]> {
    const original: TransactionWorkingState = {
      memo: (transaction.Memo ?? '').toString(),
      categoryId: Number(transaction.CategoryID ?? 0),
      accountId: Number(transaction.AccountID ?? 0),
      inflow: asMilli(Number(transaction.InflowConverted ?? 0)),
      outflow: asMilli(Number(transaction.OutflowConverted ?? 0)),
      payee: transaction.Payee?.toString?.() ?? '',
      labelId: Number(transaction.LabelID) > 0 ? Number(transaction.LabelID) : null,
    };
    const working: TransactionWorkingState = { ...original };
    const changeSources = new Map<string, RuleActionType | string>();
    const metadataByField = new Map<string, Record<string, unknown>>();

    // Shared tail for the three amount actions. The metadata key names must be
    // preserved exactly — undoRun restores from oldInflow/oldOutflow.
    const applyAmountChange = (
      actionType: RuleActionType,
      newAmount: number,
      extraMeta: Record<string, unknown>
    ): void => {
      const { inflow, outflow } = this.splitAmount(newAmount);
      if (!this.amountsEqual(this.calculateNetAmount(working), newAmount)) {
        working.inflow = inflow;
        working.outflow = outflow;
        changeSources.set('amount', actionType);
        metadataByField.set('amount', {
          action: actionType,
          ...extraMeta,
          oldAmount: this.roundCurrency(this.calculateNetAmount(original)),
          newAmount: this.roundCurrency(newAmount),
          oldInflow: original.inflow,
          oldOutflow: original.outflow,
          newInflow: inflow,
          newOutflow: outflow,
        });
      }
    };

    for (const action of rule.actions ?? []) {
      switch (action.type) {
        case 'memo.remove_regex': {
          const pattern = action.payload?.pattern;
          if (!pattern) {
            throw new ValidationError('memo.remove_regex action missing pattern payload');
          }
          let flags = action.payload.flags ?? 'gi';
          if (!flags.includes('g')) flags += 'g';
          try {
            const regex = new RegExp(pattern, flags);
            const cleaned = working.memo.replace(regex, ' ').replace(/\s+/g, ' ').trim();
            if (cleaned !== working.memo) {
              metadataByField.set('memo', {
                pattern,
                flags,
                oldMemo: original.memo,
                newMemo: cleaned,
              });
              working.memo = cleaned;
              changeSources.set('memo', action.type);
            }
          } catch (error) {
            throw new ValidationError(
              `Invalid memo regex pattern "${pattern}": ${error instanceof Error ? error.message : 'unknown error'}`
            );
          }
          break;
        }
        case 'memo.set': {
          const rawMemo = action.payload?.memo;
          if (typeof rawMemo !== 'string') {
            throw new ValidationError('memo.set action requires a memo string');
          }
          const nextMemo = rawMemo.trim();
          if (nextMemo !== working.memo) {
            metadataByField.set('memo', {
              oldMemo: original.memo,
              newMemo: nextMemo,
              action: action.type,
            });
            working.memo = nextMemo;
            changeSources.set('memo', action.type);
          }
          break;
        }
        case 'category.set': {
          const categoryId = Number(action.payload?.categoryId);
          if (!Number.isFinite(categoryId)) {
            throw new ValidationError('category.set action requires a numeric categoryId');
          }
          if (categoryId !== working.categoryId) {
            metadataByField.set('categoryId', {
              previousCategoryId: original.categoryId,
              nextCategoryId: categoryId,
              action: action.type,
            });
            working.categoryId = categoryId;
            changeSources.set('categoryId', action.type);
          }
          break;
        }
        case 'payee.set': {
          const rawPayee = action.payload?.payee;
          if (typeof rawPayee !== 'string') {
            throw new Error('payee.set action requires a payee string');
          }
          const nextPayee = rawPayee.trim();
          if (nextPayee !== working.payee) {
            metadataByField.set('payee', {
              previousPayee: original.payee,
              nextPayee,
              action: action.type,
            });
            working.payee = nextPayee;
            changeSources.set('payee', action.type);
          }
          break;
        }
        case 'account.set': {
          const accountId = Number(action.payload?.accountId);
          if (!Number.isFinite(accountId)) {
            throw new Error('account.set action requires a numeric accountId');
          }
          if (accountId !== working.accountId) {
            metadataByField.set('accountId', {
              previousAccountId: original.accountId,
              nextAccountId: accountId,
              action: action.type,
            });
            working.accountId = accountId;
            changeSources.set('accountId', action.type);
          }
          break;
        }
        case 'amount.set': {
          const amount = Number(action.payload?.amount);
          if (!Number.isFinite(amount)) {
            throw new Error('amount.set action requires a numeric amount');
          }
          applyAmountChange(action.type, amount, {});
          break;
        }
        case 'amount.adjust_value': {
          const delta = Number(action.payload?.delta);
          if (!Number.isFinite(delta)) {
            throw new Error('amount.adjust_value action requires a numeric delta');
          }
          applyAmountChange(action.type, this.calculateNetAmount(working) + delta, { delta });
          break;
        }
        case 'amount.adjust_percent': {
          const percent = Number(action.payload?.percent);
          if (!Number.isFinite(percent)) {
            throw new Error('amount.adjust_percent action requires a numeric percent');
          }
          const base = this.calculateNetAmount(working);
          applyAmountChange(action.type, this.roundCurrency(base + base * (percent / 100)), {
            percent,
          });
          break;
        }
        case 'label.set': {
          const raw = action.payload?.labelId;
          const labelId =
            raw === null || raw === undefined || Number(raw) <= 0 ? null : Number(raw);
          if (labelId !== null && !Number.isSafeInteger(labelId)) {
            throw new ValidationError('label.set action requires a numeric labelId or null');
          }
          // A label deleted since the rule was saved is left alone, not an error.
          if (labelId !== null && !this.labelExists(labelId, Number(transaction.BudgetID))) break;
          if (labelId !== working.labelId) {
            metadataByField.set('labelId', {
              previousLabelId: original.labelId,
              nextLabelId: labelId,
            });
            working.labelId = labelId;
            changeSources.set('labelId', action.type);
          }
          break;
        }
        default: {
          // Compile-time exhaustiveness guard: adding a RuleActionType without a
          // handler here fails typecheck instead of silently no-op'ing at runtime.
          const unhandled: never = action;
          throw new ValidationError(
            `Unsupported rule action type: ${(unhandled as { type?: string }).type ?? 'unknown'}`
          );
        }
      }
    }

    const memoChanged = working.memo !== original.memo;
    const categoryChanged = working.categoryId !== original.categoryId;
    const accountChanged = working.accountId !== original.accountId;
    const payeeChanged = working.payee !== original.payee;
    const labelChanged = working.labelId !== original.labelId;
    const amountChanged = !this.amountsEqual(
      this.calculateNetAmount(original),
      this.calculateNetAmount(working)
    );

    if (
      !memoChanged &&
      !categoryChanged &&
      !accountChanged &&
      !amountChanged &&
      !payeeChanged &&
      !labelChanged
    ) {
      return [];
    }

    // Record exactly what the write changed (the row journal), so undo puts
    // those rows back as they were: the full update can also re-derive native
    // amounts (foreign currency), sync a transfer partner and re-proportion
    // split lines. An unchanged payee is passed as undefined so the write
    // keeps it as stored ('' stays '', not NULL).
    const id = Number(transaction.ID);
    const payee = payeeChanged ? working.payee : undefined;
    let rowJournal: RowJournal | null = null;
    if (!transaction.TransferID && !accountChanged && !amountChanged) {
      const capture = newCapture().addKeys('transactions', [id], false);
      this.transactions.updatePlainTransactionMetadata(id, working.categoryId, working.memo, payee);
      if (labelChanged) this.transactions.setTransactionLabel(id, working.labelId);
      rowJournal = capture.finish();
    } else {
      const capture = this.captureWrite(newCapture(), id);
      await this.transactions.updateTransaction(
        id,
        working.inflow,
        working.outflow,
        working.accountId,
        working.categoryId,
        transaction.Date,
        working.memo,
        payee
      );
      if (labelChanged) this.transactions.setTransactionLabel(id, working.labelId);
      rowJournal = capture.finish();
    }
    if (isEmptyJournal(rowJournal)) rowJournal = null;

    const loggedChanges: TransactionRuleRunChange[] = [];

    const changeDescriptors: {
      changed: boolean;
      field: string;
      fallbackActionType: string;
      oldValue: unknown;
      newValue: unknown;
    }[] = [
      {
        changed: memoChanged,
        field: 'memo',
        fallbackActionType: 'memo',
        oldValue: original.memo,
        newValue: working.memo,
      },
      {
        changed: categoryChanged,
        field: 'categoryId',
        fallbackActionType: 'category',
        oldValue: original.categoryId,
        newValue: working.categoryId,
      },
      {
        changed: accountChanged,
        field: 'accountId',
        fallbackActionType: 'account',
        oldValue: original.accountId,
        newValue: working.accountId,
      },
      {
        changed: payeeChanged,
        field: 'payee',
        fallbackActionType: 'payee',
        oldValue: original.payee,
        newValue: working.payee,
      },
      {
        changed: labelChanged,
        field: 'labelId',
        fallbackActionType: 'label',
        oldValue: original.labelId,
        newValue: working.labelId,
      },
      {
        changed: amountChanged,
        field: 'amount',
        fallbackActionType: 'amount',
        oldValue: this.roundCurrency(this.calculateNetAmount(original)),
        newValue: this.roundCurrency(this.calculateNetAmount(working)),
      },
    ];

    for (const descriptor of changeDescriptors) {
      if (!descriptor.changed) continue;
      let metadata = metadataByField.get(descriptor.field);
      if (rowJournal) {
        // Once per transaction, on its first logged change.
        metadata = { ...(metadata ?? {}), [ROW_JOURNAL_KEY]: rowJournal };
        rowJournal = null;
      }
      loggedChanges.push(
        this.logRunChange({
          runId,
          ruleId: rule.id,
          transactionId: Number(transaction.ID),
          actionType: changeSources.get(descriptor.field) ?? descriptor.fallbackActionType,
          field: descriptor.field,
          oldValue: descriptor.oldValue,
          newValue: descriptor.newValue,
          metadata,
        })
      );
    }

    return loggedChanges;
  }

  /**
   * Capture the rows a full update of transaction `id` can change: the row,
   * its transfer partner, split lines and split-transfer mirrors.
   */
  private captureWrite(capture: RowCapture, id: number): RowCapture {
    const ids = this.transactions.getTransactionsForDelete([id]).map((tx) => Number(tx.ID));
    capture
      .watchInserts('transactions')
      .watchInserts('transaction_splits')
      .addKeys('transactions', ids, false);
    if (ids.length) {
      capture.addWhere(
        'transaction_splits',
        `TransactionID IN (${ids.map(() => '?').join(', ')})`,
        ...ids
      );
    }
    return capture;
  }

  private calculateNetAmount(state: TransactionWorkingState): MilliUnits {
    return asMilli(state.inflow - state.outflow);
  }

  private splitAmount(amount: number): { inflow: MilliUnits; outflow: MilliUnits } {
    const rounded = this.roundCurrency(amount);
    if (rounded === 0) {
      return { inflow: ZERO_MILLI, outflow: ZERO_MILLI };
    }
    if (rounded > 0) {
      return { inflow: rounded, outflow: ZERO_MILLI };
    }
    return { inflow: ZERO_MILLI, outflow: asMilli(Math.abs(rounded)) };
  }

  /** Rounds a possibly-float computed amount (percent adjustments) to integer milliunits. */
  private roundCurrency(value: number): MilliUnits {
    if (!Number.isFinite(value)) return ZERO_MILLI;
    const rounded = Math.round(value);
    return asMilli(Object.is(rounded, -0) ? 0 : rounded);
  }

  private amountsEqual(a: number, b: number): boolean {
    return this.roundCurrency(a) === this.roundCurrency(b);
  }

  getRun(runId: number): TransactionRuleRun {
    const row = getRow<TransactionRuleRunRow>(
      this.db,
      `SELECT * FROM transaction_rule_runs WHERE ID = ? LIMIT 1`,
      runId
    );
    if (!row) {
      throw new Error(`Rule run ${runId} not found`);
    }
    return this.mapRun(row);
  }

  getRunChange(id: number): TransactionRuleRunChange {
    const row = getRow<TransactionRuleRunChangeRow>(
      this.db,
      `SELECT * FROM transaction_rule_run_changes WHERE ID = ? LIMIT 1`,
      id
    );
    if (!row) {
      throw new Error(`Rule run change ${id} not found`);
    }
    return this.mapRunChange(row);
  }

  /**
   * Log autofill rule applications after a transaction is saved.
   * Groups changes by ruleId and creates a run record for each rule.
   */
  logAutofillApplication(input: LogAutofillApplicationInput): AutofillApplicationResult {
    const { transactionId, changes } = input;

    if (changes.length === 0) {
      return { runs: [], changes: [] };
    }

    const changesByRule = new Map<number, AutofillApplicationChange[]>();
    for (const change of changes) {
      const existing = changesByRule.get(change.ruleId) || [];
      existing.push(change);
      changesByRule.set(change.ruleId, existing);
    }

    const runs: TransactionRuleRun[] = [];
    const loggedChanges: TransactionRuleRunChange[] = [];

    for (const [ruleId, ruleChanges] of changesByRule.entries()) {
      const ruleRun = this.createRun({
        ruleId,
        trigger: 'autofill',
        status: 'completed',
        completedAt: clock.date().toISOString(),
        transactionCount: 1,
        notes: `Autofill applied ${ruleChanges.length} field(s) during transaction entry`,
      });

      runs.push(ruleRun);

      for (const change of ruleChanges) {
        const loggedChange = this.logRunChange({
          runId: ruleRun.id,
          ruleId: change.ruleId,
          transactionId,
          actionType: change.actionType,
          field: change.field,
          oldValue: null, // Autofill only fills empty fields
          newValue: change.value,
          metadata: {
            ruleName: change.ruleName,
            trigger: 'autofill',
          },
        });
        loggedChanges.push(loggedChange);
      }

      run(
        this.db,
        `
        UPDATE transaction_rules
        SET LastRunAt = datetime('now'), UpdatedAt = datetime('now')
        WHERE ID = ?
      `,
        ruleId
      );
    }

    return { runs, changes: loggedChanges };
  }

  private mapRule(row: TransactionRuleRow): TransactionRule {
    return {
      id: Number(row.ID),
      budgetId: Number(row.BudgetID),
      name: row.Name,
      description: row.Description ?? '',
      conditions: safeParseJSON<RuleCondition[]>(row.ConditionsJSON, []),
      actions: safeParseJSON<RuleAction[]>(row.ActionsJSON, []),
      mode: (row.Mode as RuleMode) ?? 'continuous',
      enabled: Boolean(row.Enabled),
      oneTimeConsumed: Boolean(row.OneTimeConsumed),
      runOrder: Number(row.RunOrder ?? 0),
      lastRunAt: row.LastRunAt ?? null,
      createdAt: row.CreatedAt,
      updatedAt: row.UpdatedAt,
    };
  }

  private mapRun(row: TransactionRuleRunRow): TransactionRuleRun {
    return {
      id: Number(row.ID),
      ruleId: Number(row.RuleID),
      trigger: row.Trigger as RuleTrigger,
      startedAt: row.StartedAt,
      completedAt: row.CompletedAt ?? null,
      status: (row.Status as RuleRunStatus) ?? 'pending',
      transactionCount: Number(row.TransactionCount ?? 0),
      notes: row.Notes ?? '',
    };
  }

  private mapRunChange(row: TransactionRuleRunChangeRow): TransactionRuleRunChange {
    return {
      id: Number(row.ID),
      runId: Number(row.RunID),
      ruleId: Number(row.RuleID),
      transactionId: Number(row.TransactionID),
      actionType: row.ActionType,
      field: row.Field ?? null,
      oldValue: row.OldValue ? safeParseJSON(row.OldValue, null) : null,
      newValue: row.NewValue ? safeParseJSON(row.NewValue, null) : null,
      metadata: row.Metadata
        ? safeParseJSON<Record<string, unknown> | null>(row.Metadata, null)
        : null,
    };
  }

  private ensureSchema(): void {
    try {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS transaction_rules (
          ID               INTEGER PRIMARY KEY AUTOINCREMENT,
          BudgetID         INTEGER NOT NULL,
          Name             TEXT NOT NULL,
          Description      TEXT NOT NULL DEFAULT '',
          ConditionsJSON   TEXT NOT NULL,
          ActionsJSON      TEXT NOT NULL,
          Mode             TEXT NOT NULL DEFAULT 'continuous',
          Enabled          BOOLEAN NOT NULL DEFAULT 1,
          OneTimeConsumed  BOOLEAN NOT NULL DEFAULT 0,
          RunOrder         INTEGER NOT NULL DEFAULT 0,
          LastRunAt        TEXT DEFAULT NULL,
          CreatedAt        TEXT NOT NULL DEFAULT (datetime('now')),
          UpdatedAt        TEXT NOT NULL DEFAULT (datetime('now')),
          FOREIGN KEY (BudgetID) REFERENCES budgets(ID) ON DELETE CASCADE ON UPDATE CASCADE
        );

        CREATE TABLE IF NOT EXISTS transaction_rule_runs (
          ID               INTEGER PRIMARY KEY AUTOINCREMENT,
          RuleID           INTEGER NOT NULL,
          Trigger          TEXT NOT NULL,
          StartedAt        TEXT NOT NULL DEFAULT (datetime('now')),
          CompletedAt      TEXT DEFAULT NULL,
          Status           TEXT NOT NULL DEFAULT 'pending',
          TransactionCount INTEGER NOT NULL DEFAULT 0,
          Notes            TEXT DEFAULT '',
          FOREIGN KEY (RuleID) REFERENCES transaction_rules(ID) ON DELETE CASCADE ON UPDATE CASCADE
        );

        CREATE TABLE IF NOT EXISTS transaction_rule_run_changes (
          ID              INTEGER PRIMARY KEY AUTOINCREMENT,
          RunID           INTEGER NOT NULL,
          RuleID          INTEGER NOT NULL,
          TransactionID   INTEGER NOT NULL,
          ActionType      TEXT NOT NULL,
          Field           TEXT DEFAULT NULL,
          OldValue        TEXT DEFAULT NULL,
          NewValue        TEXT DEFAULT NULL,
          Metadata        TEXT DEFAULT NULL,
          FOREIGN KEY (RunID) REFERENCES transaction_rule_runs(ID) ON DELETE CASCADE ON UPDATE CASCADE,
          FOREIGN KEY (RuleID) REFERENCES transaction_rules(ID) ON DELETE CASCADE ON UPDATE CASCADE,
          FOREIGN KEY (TransactionID) REFERENCES transactions(ID) ON DELETE CASCADE ON UPDATE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_transaction_rules_budget ON transaction_rules(BudgetID);
        CREATE INDEX IF NOT EXISTS idx_transaction_rules_enabled ON transaction_rules(BudgetID, Enabled);
        CREATE INDEX IF NOT EXISTS idx_transaction_rule_runs_rule ON transaction_rule_runs(RuleID);
        CREATE INDEX IF NOT EXISTS idx_transaction_rule_runs_started ON transaction_rule_runs(RuleID, StartedAt DESC);
        CREATE INDEX IF NOT EXISTS idx_rule_run_changes_run ON transaction_rule_run_changes(RunID);
        CREATE INDEX IF NOT EXISTS idx_rule_run_changes_rule ON transaction_rule_run_changes(RuleID);
        CREATE INDEX IF NOT EXISTS idx_rule_run_changes_tx ON transaction_rule_run_changes(TransactionID);
      `);
      try {
        const rows = this.db.exec(
          `SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'transaction_rule%' ORDER BY name`
        ) as { values?: unknown[][] }[] | undefined;
        const tables: string[] =
          Array.isArray(rows) && rows.length > 0 && rows[0]?.values
            ? rows[0].values.map((row: unknown[]) => String(row[0]))
            : [];
        debugLog('[RulesService] ensured schema; tables present:', tables);
      } catch (_e) {
        console.warn('[RulesService] ensure schema verification failed', _e);
      }
    } catch (error) {
      console.warn('[RulesService] Failed to ensure rules schema', error);
    }
  }
}

export * from './autofill.js';
export * from './condition-groups.js';

/** Set a run row's status, notes and count verbatim (redoRun; COALESCE-free). */
function run_updateRunExact(
  db: DatabaseAdapter,
  runId: number,
  values: { status: RuleRunStatus; notes: string | null; transactionCount: number }
): void {
  run(
    db,
    `UPDATE transaction_rule_runs SET Status = ?, Notes = ?, TransactionCount = ? WHERE ID = ?`,
    values.status,
    values.notes,
    values.transactionCount,
    runId
  );
}
