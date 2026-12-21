import type { Migration, MigrationDatabase } from '../migrations.js';
import { createLogger } from '../../logger.js';

const debugLog = createLogger('database:migrations');

/**
 * Goal pauses: a row means the goal timeframe `GoalID` is paused in `Period`
 * (a month, YYYY-MM). No row means active, so existing data is unchanged.
 *
 * ID is '<GoalID>:<Period>', not a counter: devices that pause goals
 * concurrently store the same rows, and row journals (which address rows by
 * a single-column key) name them the same way everywhere.
 */
export const migration086: Migration = {
  version: 86,
  description: 'Add goal pauses (a goal paused for one month)',
  up: (db: MigrationDatabase) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS goal_pauses (
        ID     TEXT PRIMARY KEY NOT NULL,
        GoalID INTEGER NOT NULL,
        Period TEXT NOT NULL,
        FOREIGN KEY (GoalID) REFERENCES goals(ID) ON DELETE CASCADE ON UPDATE CASCADE
      )
    `);
    db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_goal_pauses_goal_period ON goal_pauses(GoalID, Period)`
    );
  },
  verify: (db: MigrationDatabase) => {
    try {
      const info = db.exec(`PRAGMA table_info(goal_pauses)`);
      const columns = info?.[0]?.values?.map((row: unknown[]) => row[1]) ?? [];
      return ['ID', 'GoalID', 'Period'].every((c) => columns.includes(c));
    } catch (error) {
      debugLog('[Migration 86] verification failed', { error });
      return false;
    }
  },
};
