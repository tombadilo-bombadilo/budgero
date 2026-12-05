/**
 * Shared TypeScript types for the budget application
 *
 * This file contains only shared utility types and error classes.
 * Service-specific types are defined in their respective service directories.
 */

export class BudgetError extends Error {
  constructor(
    message: string,
    public readonly code?: string
  ) {
    super(message);
    this.name = 'BudgetError';
  }
}

export class ValidationError extends BudgetError {
  constructor(
    message: string,
    public readonly field?: string,
    /** A more specific code the UI can translate; defaults to VALIDATION_ERROR. */
    code = 'VALIDATION_ERROR'
  ) {
    super(message, code);
    this.name = 'ValidationError';
  }
}

/**
 * The file picked for a restore is not a Budgero backup (not an SQLite
 * database, or one without Budgero's tables). A user mistake, not a bug.
 */
export class NotABudgeroBackupError extends BudgetError {
  constructor() {
    super('This file is not a Budgero backup.', 'NOT_A_BUDGERO_BACKUP');
    this.name = 'NotABudgeroBackupError';
  }
}

export class DatabaseNewerThanAppError extends BudgetError {
  constructor(
    public readonly databaseVersion: number,
    public readonly maxSupportedVersion: number
  ) {
    super(
      `Database schema version ${databaseVersion} is newer than this app supports (${maxSupportedVersion}). Update the app before opening this space.`,
      'DB_NEWER_THAN_APP'
    );
    this.name = 'DatabaseNewerThanAppError';
  }
}

/**
 * A schema migration failed while opening or restoring a database. Error
 * reports need to know WHICH migration broke and how, without the SQLite
 * message (it can name tables, columns and values): `migrationVersion` is the
 * migration's number and `code` a fixed SQLite failure class
 * (classifySqliteError). The original error is the `cause`.
 */
export class MigrationError extends BudgetError {
  constructor(
    public readonly migrationVersion: number,
    failureClass: string,
    options?: { cause?: unknown }
  ) {
    super(`Migration ${migrationVersion} failed (${failureClass})`, failureClass);
    this.name = 'MigrationError';
    if (options && 'cause' in options) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

export class NotFoundError extends BudgetError {
  /** `new NotFoundError('Transaction', 42)` → "Transaction with id 42 not found". */
  constructor(resource: string, id: number | string);
  /** Single-argument form: the string is used verbatim as the error message. */
  constructor(message: string);
  constructor(resourceOrMessage: string, id?: number | string) {
    super(
      id === undefined ? resourceOrMessage : `${resourceOrMessage} with id ${id} not found`,
      'NOT_FOUND'
    );
    this.name = 'NotFoundError';
  }
}
