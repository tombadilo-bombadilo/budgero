/**
 * Sync data-format versioning.
 *
 * Format 1 (implicit — payloads with no `v` field) used decimal currency
 * floats. Format 2 (app v1.5): all monetary values in op args and stored
 * blobs are integer milliunits (1/1000 currency unit). Format 3 (app v1.19):
 * same encoding as format 2, plus the op codes listed in
 * {@link OP_CODE_FORMAT_VERSIONS}. Format 4 (app v1.20): no new op codes;
 * calls that set labels through rules (label.set) or batch edits ask for it
 * per call (REQUIRES_FORMAT_ARG, see the app's legacy-format rules). Format 5
 * (app v1.21): recurring templates with split lines, and recurring.markReady
 * calls that carry the payee to post or a split posting's mirror IDs (redo),
 * ask for it per call; adds the op codes pageGuides.markSeen, syncedState.set
 * and syncedState.merge. Format 6 (app v1.21.4): amount and rate edits that
 * unlock a reconciled row, or edit one leg of a cross-currency transfer
 * (the partner keeps its amount), and custom rate changes that now skip
 * reconciled transfers ask for it per call; adds the op code
 * transactions.updateTransferAmounts. Format 7 (after v1.21.5): goal timeframes
 * (several goals per category, each for a range of months): adds the op
 * codes goals.setFrom and goals.endFrom; goal creates and edits older builds
 * would apply to every month, and undo data carrying goal timeframe columns,
 * ask for it per call.
 * Format 7 also covers transaction
 * time of day; calls that write a time (adds, imports, transfers, duplicates,
 * restores and split saves of timed rows, time edits) ask for it per call;
 * adds the op code userPreferences.setShowTransactionTime.
 * Format 7 also covers split saves whose transfer
 * lines carry their mirror's exact received amount or keep a category (lines
 * to off-budget accounts) or that unpin such a mirror, parent edits, copies
 * and rule undo / redo of a split whose mirror keeps an entered amount,
 * direct edits of one of a split's two mirrors, and an account joining the
 * budget that clears categorized lines transferring to it, ask for it per
 * call; no new op codes.
 * Format 8 (app v1.23): goals with a target in another currency than the
 * budget's (goals.TargetCurrency, migration 083). Goal creates and edits that
 * set such a currency, restores of such a goal, and undo data that carries
 * the column ask for it per call; no new op codes.
 * Format 9 (app v1.27): both legs of a transfer are worth the same in the
 * budget currency: one leg anchors the value and the other takes it at the
 * rate the two amounts imply (core transfer-balance.ts). Calls that value a
 * leg of a transfer with a foreign-currency leg (new transfers, transfer rate
 * and amount edits, edits of one leg, rules, custom rates, currency changes)
 * ask for it per call; no new op codes.
 * Format 10 (after v1.28): a goal can be paused for one month (table
 * goal_pauses, migration 086): adds the op code goals.setPaused. Undo data
 * that carries goal pauses asks for it per call.
 * Format 11 (app v1.30): a split line that pays an on-budget loan or mortgage
 * counts as spending in the loan's linked category, up to the debt. Split
 * saves with such a line (new ones, copies, recurring postings, restores),
 * edits of a split's amount or account that count one again, and such a loan
 * joining the budget ask for it per call; no new op codes. Unlike earlier
 * formats, a call without it is replayed with the old result (core
 * utils/mutation-format.ts), so changes saved by older builds match them.
 *
 * Each outgoing mutation is stamped with the LOWEST format that can express
 * it ({@link mutationFormatVersion}): ops every format-2 build knows stay
 * `v: 2`, so older devices keep syncing them; an op introduced later carries
 * the format that introduced it. Older builds reject a payload whose `v` is
 * newer than they support with {@link FormatTooNewError}, which stops their
 * sync at that mutation (cursor held) and prompts for an app update instead
 * of failing to apply it and skipping it.
 *
 * Receivers normalize every payload through {@link normalizeMutationPayload}:
 * legacy payloads are upgraded in place (×1000 on money fields), payloads
 * from a NEWER format are rejected with {@link FormatTooNewError} so an
 * outdated client stops and prompts for an update instead of misinterpreting
 * data it doesn't understand.
 *
 * Adding a mutation op code: give it the next format in
 * OP_CODE_FORMAT_VERSIONS and raise MUTATION_FORMAT_VERSION to match (the
 * app's op-code-format spec fails until every op code has a format).
 */

/** First format with integer-milliunit money; payloads below it are upgraded. */
export const MILLIUNIT_FORMAT_VERSION = 2;

/** Highest mutation format this build reads (and the highest it writes). */
export const MUTATION_FORMAT_VERSION = 11;

/** Format of mutations whose op codes every milliunit build knows. */
export const BASE_MUTATION_FORMAT_VERSION = MILLIUNIT_FORMAT_VERSION;

/**
 * Format of uploaded database snapshots (X-Data-Format-Version). Snapshot
 * contents did not change with mutation format 3, so builds that only know
 * format 2 can still restore them.
 */
export const SNAPSHOT_DATA_FORMAT_VERSION = 2;

/** Sent as X-Budgero-Protocol / ?protocol= so the server can gate stale clients. */
export const SYNC_PROTOCOL_VERSION = 2;

/**
 * Op codes newer than format 2, with the mutation format that introduced
 * each. Builds that support an older format don't have these ops; stamping
 * them with their format makes those builds stop with "update required"
 * rather than quarantine the mutation and silently diverge.
 */
export const OP_CODE_FORMAT_VERSIONS: Readonly<Record<string, number>> = Object.freeze({
  'history.applyOps': 3,
  'history.restoreRows': 3,
  'history.redoWithIds': 3,
  'accounts.createLinked': 3,
  'accounts.restoreDeleted': 3,
  'categories.deleteAndReassign': 3,
  'categories.restoreDeleted': 3,
  'categoryGroups.deleteAndReassign': 3,
  'goals.restore': 3,
  'importHistory.unmatch': 3,
  'labels.restore': 3,
  'payees.removeUnused': 3,
  'payees.restore': 3,
  'recurring.restore': 3,
  'recurring.restoreEdit': 3,
  'rules.redoRun': 3,
  'rules.restoreDeleted': 3,
  'transactions.batchEdit': 3,
  'transactions.restore': 3,
  'transactions.restoreAmounts': 3,
  'transactions.saveSplits': 3,
  'userPreferences.setCompactBudgetRows': 3,
  'pageGuides.markSeen': 5,
  'syncedState.set': 5,
  'syncedState.merge': 5,
  'transactions.updateTransferAmounts': 6,
  'goals.setFrom': 7,
  'goals.endFrom': 7,
  'userPreferences.setShowTransactionTime': 7,
  'goals.setPaused': 10,
});

/** Format that introduced `op` (BASE_MUTATION_FORMAT_VERSION if it predates format 3). */
export function opCodeFormatVersion(op: string): number {
  return Object.hasOwn(OP_CODE_FORMAT_VERSIONS, op)
    ? OP_CODE_FORMAT_VERSIONS[op]
    : BASE_MUTATION_FORMAT_VERSION;
}

/**
 * Arg the originating device sets when THIS call of an older op code needs a
 * newer format: the op exists in older builds, but they would apply this
 * particular call differently (see the app's legacy-format rules). Receivers
 * that support the format ignore it.
 */
export const REQUIRES_FORMAT_ARG = 'requiresFormat';

/** The format a call asks for via REQUIRES_FORMAT_ARG, clamped to what this build writes. */
export function requestedFormat(args?: Record<string, unknown>): number {
  const value = args?.[REQUIRES_FORMAT_ARG];
  if (typeof value !== 'number' || !Number.isInteger(value)) return BASE_MUTATION_FORMAT_VERSION;
  return Math.min(Math.max(value, BASE_MUTATION_FORMAT_VERSION), MUTATION_FORMAT_VERSION);
}

/**
 * Lowest format a receiver must support to apply this mutation: the newest
 * op code it contains, including ops nested in a list-of-ops payload
 * (`args.ops`, e.g. history.applyOps), or the format the call itself asks
 * for (REQUIRES_FORMAT_ARG).
 */
export function mutationFormatVersion(op: string, args?: Record<string, unknown>): number {
  let version = Math.max(opCodeFormatVersion(op), requestedFormat(args));
  const nested = args?.ops;
  if (Array.isArray(nested)) {
    for (const call of nested) {
      const entry = call as { op?: unknown; args?: unknown } | null;
      if (!entry || typeof entry.op !== 'string') continue;
      const entryArgs =
        entry.args && typeof entry.args === 'object'
          ? (entry.args as Record<string, unknown>)
          : undefined;
      version = Math.max(version, mutationFormatVersion(entry.op, entryArgs));
    }
  }
  return version;
}

export class FormatTooNewError extends Error {
  constructor(public readonly receivedVersion: number) {
    super(
      `Sync payload uses format v${receivedVersion}, newer than this app supports (v${MUTATION_FORMAT_VERSION}). Update the app.`
    );
    this.name = 'FormatTooNewError';
  }
}

/**
 * A synced mutation names an op code this build doesn't have (a newer build
 * wrote it without raising its format). Like FormatTooNewError it means
 * "update the app", never "skip this mutation".
 */
export class UnknownOpCodeError extends Error {
  constructor(public readonly op: string) {
    super(`Unknown mutation op code: ${op}`);
    this.name = 'UnknownOpCodeError';
  }
}

/** Errors that mean this build is too old for a synced mutation. */
export function isUpdateRequiredError(
  error: unknown
): error is FormatTooNewError | UnknownOpCodeError {
  return (
    error instanceof FormatTooNewError ||
    error instanceof UnknownOpCodeError ||
    (error instanceof Error &&
      (error.name === 'FormatTooNewError' || error.name === 'UnknownOpCodeError'))
  );
}

export interface VersionedMutationPayload {
  v?: number;
  op: string;
  args: Record<string, unknown>;
}

/**
 * Money-bearing arg keys (lowercased). Mirrors the conversion map in core's
 * migration 039 — kept in sync by the shared-format tests; runtime has no
 * dependency on core.
 */
const MONEY_ARG_KEYS = new Set([
  'inflow',
  'outflow',
  'infloworiginal',
  'outfloworiginal',
  'inflowbudget',
  'outflowbudget',
  'amount',
  'balance',
  'target',
]);

/** Money columns referenced by updateColumn-style ops ({columnName, newValue}). */
const MONEY_COLUMN_NAMES = new Set([
  'inflow',
  'outflow',
  'infloworiginal',
  'outfloworiginal',
  'runningbalance',
  'runningbalanceoriginal',
  'balance',
  'balanceconverted',
  'amount',
  'target',
]);

/** Recursively converts decimal money values in legacy (format-1) args to milliunits. */
export function upgradeLegacyMoneyValues(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(upgradeLegacyMoneyValues);
  if (value === null || typeof value !== 'object') return value;

  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const columnName = typeof obj.columnName === 'string' ? obj.columnName.toLowerCase() : null;
  for (const [key, v] of Object.entries(obj)) {
    const isMoneyKey =
      MONEY_ARG_KEYS.has(key.toLowerCase()) ||
      (key === 'newValue' && columnName !== null && MONEY_COLUMN_NAMES.has(columnName));
    if (isMoneyKey && typeof v === 'number' && Number.isFinite(v)) {
      out[key] = Math.round(v * 1000);
    } else {
      out[key] = upgradeLegacyMoneyValues(v);
    }
  }
  return out;
}

/**
 * Normalizes a decoded mutation payload to the current format. Upgrades
 * legacy payloads, passes current-format payloads through, throws
 * {@link FormatTooNewError} for anything from a future format.
 */
export function normalizeMutationPayload(payload: VersionedMutationPayload): {
  op: string;
  args: Record<string, unknown>;
} {
  const version = payload.v ?? 1;
  if (version > MUTATION_FORMAT_VERSION) {
    throw new FormatTooNewError(version);
  }
  if (version < MILLIUNIT_FORMAT_VERSION) {
    return {
      op: payload.op,
      args: upgradeLegacyMoneyValues(payload.args ?? {}) as Record<string, unknown>,
    };
  }
  return { op: payload.op, args: payload.args ?? {} };
}
