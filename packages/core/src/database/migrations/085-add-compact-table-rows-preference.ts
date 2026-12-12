import type { Migration, MigrationDatabase } from '../migrations.js';
import { createLogger } from '../../logger.js';

const debugLog = createLogger('database:migrations');

/**
 * Unify desktop row density for Planning and Transactions tables and make
 * compact rows the default (1). Existing installs default to compact too;
 * changing the setting keeps CompactTransactionRows and CompactBudgetRows in
 * sync for backwards compatibility with older synced ops.
 */
export const migration085: Migration = {
  version: 85,
  description: 'Unify desktop table row density and default to compact',
  up: (db: MigrationDatabase) => {
    try {
      db.exec(`ALTER TABLE user_meta ADD COLUMN CompactTableRows BOOLEAN NOT NULL DEFAULT 1`);
    } catch (error) {
      debugLog('[Migration 85] statement failed (may already exist)', { error });
    }
  },
  verify: (db: MigrationDatabase) => {
    try {
      const info = db.exec(`PRAGMA table_info(user_meta)`);
      const columns = info?.[0]?.values?.map((row: unknown[]) => row[1]) ?? [];
      return columns.includes('CompactTableRows');
    } catch (error) {
      debugLog('[Migration 85] verification failed', { error });
      return false;
    }
  },
};
