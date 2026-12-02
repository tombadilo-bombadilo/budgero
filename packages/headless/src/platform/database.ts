import type { MigrationRunner, WebDatabaseInstance } from '@budgero/runtime';
import { NodeSqlJsAdapter } from '@budgero/core/database/node-sqljs-adapter.js';
import {
  MigrationRunner as CoreMigrationRunner,
  getMaxSupportedSchemaVersion,
} from '@budgero/core/database/migrations.js';
import { reconcileSpaceScope } from '@budgero/core/database/space-scope.js';

type MigrationDatabase = ConstructorParameters<typeof CoreMigrationRunner>[0];

// Upstream activation swallows both a createDatabase throw (falls back to an empty DB) and a
// migration throw ("Initial migrations failed"): the first one is kept here for onSpaceActivated.
let loaderError: unknown;

export function lastLoaderError(): unknown {
  return loaderError;
}

export function resetLoaderError(): void {
  loaderError = undefined;
}

/** In memory only: `forceSave` is a no-op so persistDatabase() returns true and nothing reaches disk. */
export async function createHeadlessDatabase(data?: Uint8Array): Promise<WebDatabaseInstance> {
  let adapter: NodeSqlJsAdapter;
  try {
    adapter = await NodeSqlJsAdapter.create(data); // runs migrations itself
  } catch (e) {
    loaderError ??= e;
    throw e;
  }
  const backup = adapter.backup.bind(adapter);
  const restore = adapter.restore.bind(adapter);
  const db = adapter as unknown as WebDatabaseInstance;
  db.backup = async () => backup();
  db.restore = async (bytes) => restore(bytes);
  return Object.assign(db, { forceSave: async () => true });
}

/** Same runner as the web app's runtime-bridge (restores migrate through it), with throws captured. */
function captured<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    loaderError ??= e;
    throw e;
  }
}

export const headlessMigrationRunner: MigrationRunner = {
  needsMigration: (db) =>
    captured(() => {
      const runner = new CoreMigrationRunner(db as unknown as MigrationDatabase);
      return runner.needsMigration() || runner.getCurrentVersion() > getMaxSupportedSchemaVersion();
    }),
  runMigrations: (db) =>
    captured(() => new CoreMigrationRunner(db as unknown as MigrationDatabase).runMigrations()),
  reconcileSpaceScope(db, spaceId) {
    reconcileSpaceScope(db as unknown as MigrationDatabase, spaceId);
  },
};
