import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readdir } from 'node:fs/promises';
// eslint-disable-next-line import-x/no-relative-packages -- runtime does not export this internal helper
import { persistDatabase } from '../../runtime/src/utils/persist-database.js';
import {
  createHeadlessDatabase,
  headlessMigrationRunner,
  lastLoaderError,
  resetLoaderError,
} from '../src/platform/database.js';

beforeEach(() => {
  resetLoaderError();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('createHeadlessDatabase', () => {
  it('forceSave resolves true and writes nothing to disk', async () => {
    // bundle.smoke may create dist/ in parallel on a clean checkout
    const ls = async () => (await readdir(process.cwd())).filter((f) => f !== 'dist').sort();
    const before = await ls();
    const db = await createHeadlessDatabase();
    expect(db.saveToOPFSPublic).toBeUndefined();
    expect(await db.forceSave!()).toBe(true);
    expect(await persistDatabase(db)).toBe(true); // onCatchUpUnsafe would throw on false
    expect(await ls()).toEqual(before);
    expect(lastLoaderError()).toBeUndefined();
  });

  it('backup/restore are async and round-trip the data', async () => {
    const db = await createHeadlessDatabase();
    db.exec('CREATE TABLE probe (x INTEGER)');
    db.exec('INSERT INTO probe VALUES (42)');
    const bytes = await db.backup();
    const other = await createHeadlessDatabase();
    await other.restore(bytes);
    const rows = (other as unknown as { prepare(s: string): { all(): unknown[] } })
      .prepare('SELECT x FROM probe')
      .all();
    expect(rows).toEqual([{ x: 42 }]);
  });

  it('a migration throw is exposed in lastLoaderError', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const garbage = new TextEncoder().encode('definitely not a sqlite file, just bytes'.repeat(20));
    await expect(createHeadlessDatabase(garbage)).rejects.toThrow();
    expect(lastLoaderError()).toBeInstanceOf(Error);
  });

  it('a throw inside the migration runner (activation swallows it) is exposed in lastLoaderError', () => {
    const boom = new Error('migration boom');
    const db = {
      exec: () => {
        throw boom;
      },
      prepare: () => {
        throw boom;
      },
    };
    expect(() => headlessMigrationRunner.runMigrations(db as never)).toThrow();
    expect(lastLoaderError()).toBeDefined();
  });
});
