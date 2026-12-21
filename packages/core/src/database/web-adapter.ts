import {
  BaseDatabaseAdapter,
  Statement,
  DatabaseOptions,
  DatabaseError,
  classifySqliteError,
  type SqliteFailureClass,
  LocalPersistenceCipher,
  SqlFunctionValue,
} from './interface.js';
import { MigrationRunner } from './migrations.js';
import { createMigrationDatabase } from './migration-database-factory.js';
import { readAllRows, readRow } from './sqljs-rows.js';
import { hasSqliteHeader } from './backup-check.js';
import { needsOpfsWorkerWriter, writeOpfsFileViaWorker } from './opfs-sync-writer.js';
import {
  deleteLocalFile,
  getOpfsRoot,
  idbDeleteFile,
  idbListFiles,
  idbReadFile,
  idbWriteFile,
} from './local-file-store.js';

import { createLogger } from '../logger.js';
import { NotABudgeroBackupError } from '../types/index.js';

const debugLog = createLogger('database:web-adapter');

interface SqlJsDatabase {
  prepare(sql: string): SqlJsStatement;
  exec(sql: string): SqlJsExecResult[];
  getRowsModified(): number;
  export(): Uint8Array;
  close(): void;
  create_function(name: string, fn: (...args: SqlFunctionValue[]) => SqlFunctionValue): unknown;
}

interface SqlJsStatement {
  bind(params: unknown[]): void;
  step(): boolean;
  getAsObject(): Record<string, unknown>;
  get(): unknown[];
  getColumnNames(): string[];
  free(): void;
}

interface SqlJsExecResult {
  columns: string[];
  values: unknown[][];
}

interface SqlJsStatic {
  Database: new (data?: Uint8Array) => SqlJsDatabase;
}

type InitSqlJsFunction = (config: { locateFile: (file: string) => string }) => Promise<SqlJsStatic>;

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.buffer instanceof ArrayBuffer) {
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

declare global {
  interface Window {
    initSqlJs: InitSqlJsFunction;
  }
}

/**
 * Web database adapter using sql.js (SQLite compiled to WebAssembly)
 * Always encrypted with sync capability
 */
/** Pending-write chain per OPFS file name (shared by every adapter of this tab). */
const opfsWriteChains = new Map<string, Promise<void>>();

/** Run `write` after every earlier write to the same file has settled. */
export function enqueueOpfsWrite(filename: string, write: () => Promise<void>): Promise<void> {
  const previous = opfsWriteChains.get(filename) ?? Promise.resolve();
  const result = previous.then(write, write);
  const tail = result.then(
    () => undefined,
    () => undefined
  );
  opfsWriteChains.set(filename, tail);
  void tail.then(() => {
    if (opfsWriteChains.get(filename) === tail) opfsWriteChains.delete(filename);
  });
  return result;
}

/** Saves between "bytes exported" and "bytes on disk", across every adapter of this tab. */
const savesInFlight = new Set<Promise<void>>();

/**
 * Resolves once no save to local storage is in flight (or after `timeoutMs`,
 * so a stuck writer can't hold up a sign-out). Wiping local storage before
 * that would let a save that already started put the budget back. Stop the
 * runtime first, so no new save starts.
 */
export async function whenLocalWritesSettle(timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (savesInFlight.size > 0 || opfsWriteChains.size > 0) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled([...savesInFlight, ...opfsWriteChains.values()]),
      new Promise((resolve) => {
        timer = setTimeout(resolve, remaining);
      }),
    ]);
    clearTimeout(timer);
  }
}

const FILE_BUSY_RETRY_MS = [50, 200, 600, 1500];
const FILE_BUSY_ERRORS = new Set([
  'NoModificationAllowedError',
  'InvalidStateError',
  'NotReadableError',
]);

/**
 * Another writer outside this tab's queue (the same workspace open in a second
 * tab, a lingering stream) holds the file: Firefox reports
 * NoModificationAllowedError, Chrome/Safari may report InvalidStateError, iOS
 * also NotReadableError. Wait briefly and try again before giving up.
 */
export async function retryWhileFileBusy(
  write: () => Promise<void>,
  delays: readonly number[] = FILE_BUSY_RETRY_MS
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await write();
      return;
    } catch (error) {
      const busy = FILE_BUSY_ERRORS.has(String((error as { name?: unknown })?.name));
      if (!busy || attempt >= delays.length) throw error;
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
}

export class WebDatabaseAdapter extends BaseDatabaseAdapter {
  private db: SqlJsDatabase;

  private SQL: SqlJsStatic;

  private dbFilename = 'budget.db';

  private localPersistenceCipher?: LocalPersistenceCipher;

  private needsEncryptionResave = false;

  readonly isEncrypted = true;

  readonly hasSync = true;

  readonly platform = 'web' as const;

  private constructor(
    SQL: SqlJsStatic,
    db: SqlJsDatabase,
    options: { cipher?: LocalPersistenceCipher } = {}
  ) {
    super();
    this.SQL = SQL;
    this.db = db;
    this.localPersistenceCipher = options.cipher;
  }

  static async create(
    initialData?: Uint8Array,
    options: DatabaseOptions = {}
  ): Promise<WebDatabaseAdapter> {
    try {
      debugLog('Initializing sql.js...');

      const SQL = await WebDatabaseAdapter.loadSqlJs();

      const dbFilename = options.path || WebDatabaseAdapter.getUserDatabaseFilename();

      const { localPersistence } = options;

      let dbData = initialData;
      let loadedFromLocalPersistence = false;
      if (!dbData) {
        const opfsData = await WebDatabaseAdapter.loadFromOPFS(dbFilename);
        if (opfsData) {
          dbData = opfsData;
          loadedFromLocalPersistence = true;
        }
      }

      let requiresEncryptionResave = false;
      if (dbData && loadedFromLocalPersistence && localPersistence) {
        const { decrypted, wasEncrypted } = await localPersistence.decrypt(dbData);
        dbData = decrypted;
        requiresEncryptionResave = !wasEncrypted;
        if (!wasEncrypted) {
          debugLog('Local persistence data was plaintext; scheduling encrypted rewrite');
        }
      }

      const db = new SQL.Database(dbData);

      const adapter = new WebDatabaseAdapter(SQL, db, { cipher: localPersistence });
      adapter.dbFilename = dbFilename;
      adapter.needsEncryptionResave = requiresEncryptionResave;

      // Run migrations first (this handles both new and existing databases)
      const migrationRunner = new MigrationRunner(createMigrationDatabase(db));
      migrationRunner.runMigrations();

      // Clean up orphaned records BEFORE trying to enable foreign keys
      // This removes constraint violations that would prevent FK enforcement
      const orphansRemoved = migrationRunner.cleanupOrphanedRecords();
      if (orphansRemoved > 0) {
        debugLog(`Cleaned up ${orphansRemoved} orphaned records on startup`);
      }

      // Optimize database: prune old data and run VACUUM to reclaim space
      const optimizeResult = migrationRunner.optimizeDatabase();
      if (optimizeResult.pruned > 0 || optimizeResult.vacuumed) {
        debugLog(
          `Database optimized: ${optimizeResult.pruned} records pruned, vacuumed: ${optimizeResult.vacuumed}`
        );
      }

      // Now try to enable foreign keys (should succeed after cleanup)
      await adapter.ensureForeignKeysEnabled();

      if (initialData) {
        await adapter.persist(initialData);
      }

      if (adapter.needsEncryptionResave) {
        await adapter.forceSave();
        adapter.needsEncryptionResave = false;
      }

      return adapter;
    } catch (error) {
      if (
        error instanceof DatabaseError ||
        (error instanceof Error &&
          (error.message.toLowerCase().includes('decryption failed') ||
            error.message.toLowerCase().includes('failed to decrypt')))
      ) {
        throw error;
      }
      const errorMsg = error instanceof Error ? error.message : String(error);
      throw new DatabaseError(
        `Failed to initialize web database: ${errorMsg}`,
        classifySqliteError(errorMsg)
      );
    }
  }

  private static async loadSqlJs(): Promise<SqlJsStatic> {
    if (typeof window !== 'undefined' && typeof window.initSqlJs === 'function') {
      debugLog('Using already loaded sql.js');
      try {
        return await window.initSqlJs({
          locateFile: (file: string) => {
            const path = WebDatabaseAdapter.sqlJsUrl(file);
            debugLog('SQL.js (existing) requesting file:', { file, path });
            return path;
          },
        });
      } catch (error) {
        debugLog('Failed to use existing sql.js, reloading...', { error });
        // Fall through to reload
      }
    }

    return await WebDatabaseAdapter.loadSqlJsFromScript();
  }

  private static async loadSqlJsFromScript(): Promise<SqlJsStatic> {
    debugLog('Loading sql.js from local files...');

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('Timeout loading sql.js - this may indicate WASM file is not accessible'));
      }, 15000);

      const script = document.createElement('script');

      // Local, bundled sql.js only — no CDN fallback, so the app stays fully
      // functional offline and never phones out to an external host.
      script.src = WebDatabaseAdapter.sqlJsUrl('sql-wasm.js');
      script.onload = async () => {
        try {
          debugLog('SQL.js script loaded, waiting for initSqlJs...');

          let attempts = 0;
          const waitForInit = () => {
            if (typeof window.initSqlJs === 'function') {
              debugLog('initSqlJs function found, calling with local WASM path...');
              window
                .initSqlJs({
                  locateFile: (file: string) => {
                    const path = WebDatabaseAdapter.sqlJsUrl(file);
                    debugLog('SQL.js requesting file:', { file, path });
                    return path;
                  },
                })
                .then((SQL: SqlJsStatic) => {
                  clearTimeout(timeout);
                  debugLog('SQL.js initialized successfully');
                  resolve(SQL);
                })
                .catch((error: unknown) => {
                  clearTimeout(timeout);
                  debugLog('Error initializing SQL.js:', { error });
                  reject(error);
                });
            } else if (attempts < 50) {
              // Wait up to 5 seconds (50 * 100ms)
              attempts++;
              setTimeout(waitForInit, 100);
            } else {
              clearTimeout(timeout);
              reject(new Error('initSqlJs function never became available'));
            }
          };

          waitForInit();
        } catch (error) {
          clearTimeout(timeout);
          debugLog('Error in script onload:', { error });
          reject(error);
        }
      };

      script.onerror = (event) => {
        clearTimeout(timeout);
        debugLog('Local sql.js script failed to load', { event });
        reject(new Error('Failed to load bundled sql.js (/sql.js/sql-wasm.js)'));
      };

      debugLog('Adding SQL.js script to DOM...');
      document.head.appendChild(script);
    });
  }

  private static sqlJsUrl(file: string): string {
    // Always use absolute path to work from any route (e.g., /settings/api)
    return `/sql.js/${file}`;
  }

  private static async loadFromOPFS(filename: string): Promise<Uint8Array | null> {
    try {
      const opfsRoot = await getOpfsRoot();
      if (!opfsRoot) {
        // OPFS refused (e.g. a Firefox private window): the copy lives in IndexedDB.
        const data = await idbReadFile(filename);
        debugLog(`Loaded database from IndexedDB (${filename})`, { size: data?.length ?? 0 });
        return data;
      }
      const fileHandle = await opfsRoot.getFileHandle(filename);
      const file = await fileHandle.getFile();
      const data = new Uint8Array(await file.arrayBuffer());
      debugLog(`Loaded database from OPFS (${filename})`, { size: data.length });
      return data;
    } catch (error) {
      // File doesn't exist or OPFS not available
      debugLog(`Failed to load from OPFS (${filename})`, { error });
      return null;
    }
  }

  private static getUserDatabaseFilename(): string {
    if (typeof window !== 'undefined' && window.localStorage) {
      const authToken = localStorage.getItem('auth_token');
      if (authToken) {
        try {
          const parts = authToken.split('.');
          if (parts.length === 3) {
            const payload = JSON.parse(atob(parts[1]));
            const userId = payload.user_id || payload.sub;
            if (userId) {
              return `user_${userId}.db`;
            }
          }
        } catch (error) {
          debugLog('Failed to decode JWT token, falling back to hash', { error });
        }

        // Fallback to hash if JWT decoding fails
        const hash = btoa(authToken)
          .replace(/[^a-zA-Z0-9]/g, '')
          .substring(0, 16);
        return `budget_${hash}.db`;
      }
    }

    debugLog('No auth token found, using default database filename');
    return 'budget_default.db';
  }

  prepare(sql: string): Statement {
    this.validateSql(sql);

    return {
      get: (...params: unknown[]) => {
        try {
          this.ensureForeignKeysOnOperation();
          const stmt = this.db.prepare(sql);
          stmt.bind(params);
          const hasRow = stmt.step();
          const result = hasRow ? readRow(stmt) : undefined;
          stmt.free();
          return result;
        } catch (error) {
          const errorMsg = error instanceof Error ? error.message : String(error);
          throw new DatabaseError(
            `Query execution failed: ${errorMsg} [SQL: ${sql.substring(0, 100)}] [Params: ${JSON.stringify(params)}]`,
            this.failureClass(errorMsg)
          );
        }
      },

      all: (...params: unknown[]) => {
        try {
          this.ensureForeignKeysOnOperation();
          const stmt = this.db.prepare(sql);
          stmt.bind(params);
          const results = readAllRows(stmt);
          stmt.free();
          return results;
        } catch (error) {
          const errorMsg = error instanceof Error ? error.message : String(error);
          throw new DatabaseError(
            `Query execution failed: ${errorMsg} [SQL: ${sql.substring(0, 100)}] [Params: ${JSON.stringify(params)}]`,
            this.failureClass(errorMsg)
          );
        }
      },

      run: (...params: unknown[]) => {
        try {
          this.ensureForeignKeysOnOperation();
          const stmt = this.db.prepare(sql);
          stmt.bind(params);
          stmt.step();
          const changes = this.db.getRowsModified();

          const lastRowStmt = this.db.prepare('SELECT last_insert_rowid()');
          lastRowStmt.step();
          const lastInsertRowid = Number(lastRowStmt.get()[0] || 0);
          lastRowStmt.free();
          stmt.free();

          return { lastInsertRowid, changes };
        } catch (error) {
          const errorMsg = error instanceof Error ? error.message : String(error);
          throw new DatabaseError(
            `Query execution failed: ${errorMsg} [SQL: ${sql.substring(0, 100)}] [Params: ${JSON.stringify(params)}]`,
            this.failureClass(errorMsg)
          );
        }
      },

      finalize: () => {
        // No-op for sql.js since we free statements immediately
      },
    };
  }

  /**
   * Failure class for a query error. On a closed handle sql.js reports
   * "Database closed" from exec but SQLite's "out of memory" from prepare
   * (errmsg of a null handle), so check the handle instead of the text.
   */
  private failureClass(errorMsg: string): SqliteFailureClass {
    if ((this.db as unknown as { db: unknown }).db === null) return 'closed';
    return classifySqliteError(errorMsg);
  }

  exec(sql: string): SqlJsExecResult[] {
    this.validateSql(sql);
    try {
      this.ensureForeignKeysOnOperation();
      const result = this.db.exec(sql);
      return result;
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      throw new DatabaseError(
        `SQL execution failed: ${errorMsg} [SQL: ${sql.substring(0, 100)}]`,
        this.failureClass(errorMsg)
      );
    }
  }

  transaction<T>(fn: () => T): T {
    this.ensureForeignKeysOnOperation();
    return this.trackTransaction(() => {
      this.db.exec('BEGIN TRANSACTION');
      try {
        const result = fn();
        this.db.exec('COMMIT');
        return result;
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    });
  }

  createFunction(name: string, fn: (...args: SqlFunctionValue[]) => SqlFunctionValue): void {
    this.db.create_function(name, fn);
  }

  backup(): Uint8Array {
    // sql.js export() re-opens the connection (TEMP objects and functions are
    // gone); listeners re-install theirs before any other statement runs.
    // backup() also serves forceSave() and saveToOPFSPublic().
    const data = this.db.export();
    // The re-opened connection also starts with foreign keys OFF: without this,
    // every save left cascades (import provenance, split lines...) off until the
    // periodic re-check, so deletes orphaned rows and exact undo restores failed.
    if (!this.fkSuspended) this.db.exec('PRAGMA foreign_keys = ON');
    this.emitConnectionEvent('export');
    return data;
  }

  async restore(data: Uint8Array): Promise<void> {
    await this.replaceDatabase(data, false);
  }

  async restoreAndMigrate(data: Uint8Array): Promise<void> {
    await this.replaceDatabase(data, true);
  }

  private async replaceDatabase(data: Uint8Array, migrate: boolean): Promise<void> {
    // A restore is a file the user picked: refuse anything that is not a
    // Budgero database before the migrations fail on it with a raw SQLite error.
    if (migrate && !hasSqliteHeader(data)) throw new NotABudgeroBackupError();
    const candidate = new this.SQL.Database(data);
    try {
      if (migrate) {
        const runner = new MigrationRunner(createMigrationDatabase(candidate));
        runner.runMigrations();
      }
      // Export can reset sql.js connection pragmas, so enable constraints after
      // producing the bytes. Validate and persist before replacing the live DB:
      // rejected restores must not invalidate the caller's sync cursor or UI.
      const persistedData = migrate ? candidate.export() : data;
      candidate.exec('PRAGMA foreign_keys = ON');
      await this.persist(persistedData);
    } catch (error) {
      candidate.close();
      throw error;
    }

    const previous = this.db;
    this.db = candidate;
    this.fkCheckCounter = 0;
    previous.close();
    this.emitConnectionEvent('replace');
  }

  close(): void {
    this.db.close();
  }

  /**
   * Saves to the same OPFS file run one at a time, in call order. Firefox gives
   * a file one writer at a time: a second createWritable() while the first is
   * open throws NoModificationAllowedError (seen during a snapshot restore,
   * whose save overlapped the debounced one). Chrome allows both, but then the
   * older save can finish last and leave stale data on disk.
   */
  private saveToOPFS(data: Uint8Array, encrypted: boolean): Promise<void> {
    return enqueueOpfsWrite(this.dbFilename, () =>
      retryWhileFileBusy(() => this.writeToOPFS(data, encrypted))
    );
  }

  private async writeToOPFS(data: Uint8Array, encrypted: boolean): Promise<void> {
    let writable: FileSystemWritableFileStream | undefined;
    try {
      const opfsRoot = await getOpfsRoot();
      if (!opfsRoot) {
        // OPFS refused (e.g. a Firefox private window): keep the copy in IndexedDB.
        await idbWriteFile(this.dbFilename, data);
        debugLog(`Saved database to IndexedDB (${this.dbFilename})`, {
          encryptedSize: data.length,
          encrypted,
        });
        return;
      }
      const fileHandle = await opfsRoot.getFileHandle(this.dbFilename, { create: true });
      if (needsOpfsWorkerWriter(fileHandle)) {
        // Safari < 26: no createWritable() on the main thread.
        await writeOpfsFileViaWorker(this.dbFilename, toArrayBuffer(data));
        debugLog(`Saved database to OPFS via worker (${this.dbFilename})`, {
          encryptedSize: data.length,
          encrypted,
        });
        return;
      }
      writable = await fileHandle.createWritable();
      // Write as Blob to satisfy FileSystemWriteChunkType and avoid ArrayBufferLike typing issues
      await writable.write(new Blob([toArrayBuffer(data)]));
      await writable.close();
      debugLog(`Saved database to OPFS (${this.dbFilename})`, {
        encryptedSize: data.length,
        encrypted,
      });
    } catch (error) {
      // Do not commit a partial write or leave a failed writer holding the file.
      try {
        await writable?.abort();
      } catch {
        // Preserve the original storage error when the stream already closed.
      }
      debugLog('Failed to save to OPFS', { error });
      throw error;
    }
  }

  async saveToOPFSPublic(): Promise<void> {
    const data = await this.backup();
    await this.persist(data);
  }

  updateLocalPersistenceCipher(cipher: LocalPersistenceCipher): void {
    this.localPersistenceCipher = cipher;
  }

  async forceSave(): Promise<void> {
    debugLog('Force saving database...');
    const data = await this.backup();
    await this.persist(data);
  }

  private persist(data: Uint8Array): Promise<void> {
    const save = this.encryptAndSave(data);
    const tracked = save.then(
      () => undefined,
      () => undefined
    );
    savesInFlight.add(tracked);
    void tracked.then(() => savesInFlight.delete(tracked));
    return save;
  }

  private async encryptAndSave(data: Uint8Array): Promise<void> {
    let payload = data;
    let payloadWasEncrypted = false;
    if (this.localPersistenceCipher) {
      try {
        payload = await this.localPersistenceCipher.encrypt(data);
        payloadWasEncrypted = true;
      } catch (error) {
        debugLog('Failed to encrypt local persistence payload; save aborted', {
          error,
        });
        // Encrypt before opening a writer so the previous saved file survives.
        throw new DatabaseError(
          'Failed to encrypt local database. The previous saved copy was preserved.',
          'LOCAL_ENCRYPTION_FAILED'
        );
      }
    }

    await this.saveToOPFS(payload, payloadWasEncrypted);
  }

  /**
   * Ensure foreign keys are enabled, clean up violations if needed
   */
  async ensureForeignKeysEnabled(): Promise<void> {
    if (this.fkSuspended) return;
    try {
      const beforeResult = this.db.exec('PRAGMA foreign_keys');
      const fkEnabled =
        beforeResult && beforeResult.length > 0 && beforeResult[0].values[0][0] === 1;

      if (fkEnabled) {
        debugLog('Foreign keys already enabled');
        return;
      }

      debugLog('Foreign keys disabled, attempting to enable...');

      this.db.exec('PRAGMA foreign_keys = ON');

      const afterResult = this.db.exec('PRAGMA foreign_keys');
      const nowEnabled = afterResult && afterResult.length > 0 && afterResult[0].values[0][0] === 1;

      if (nowEnabled) {
        debugLog('✅ Foreign keys successfully enabled');
        // Force save to OPFS to ensure foreign key setting persists across sessions
        await this.forceSave();
      } else {
        debugLog('❌ Failed to enable foreign keys - likely due to existing constraint violations');
        debugLog('Database may have orphaned records that prevent foreign key enforcement');
        // Don't throw error - let the app continue but log the issue
      }
    } catch (error) {
      debugLog('Error checking/enabling foreign keys', { error });
      if (error instanceof DatabaseError && error.code === 'LOCAL_ENCRYPTION_FAILED') throw error;
      // Other FK checks remain best-effort.
    }
  }

  /** While true, all FK auto-re-enable logic is paused (table-rebuild migrations). */
  private fkSuspended = false;

  /** See MigrationDatabase.setForeignKeysSuspended — used during table-rebuild migrations. */
  setForeignKeysSuspended(suspended: boolean): void {
    this.fkSuspended = suspended;
    try {
      this.db.exec(`PRAGMA foreign_keys = ${suspended ? 'OFF' : 'ON'}`);
    } catch (error) {
      debugLog('Failed to toggle foreign keys', { suspended, error });
    }
  }

  /**
   * Force enable foreign keys on every operation to ensure they stay enabled
   */
  private ensureForeignKeysOnOperation(): void {
    if (this.fkSuspended) return;
    try {
      // Only check/set foreign keys every 100 operations to minimize overhead
      if (!this.fkCheckCounter) this.fkCheckCounter = 0;
      this.fkCheckCounter++;

      if (this.fkCheckCounter >= 100) {
        const result = this.db.exec('PRAGMA foreign_keys');
        const fkEnabled = result && result.length > 0 && result[0].values[0][0] === 1;

        if (!fkEnabled) {
          this.db.exec('PRAGMA foreign_keys = ON');
        }

        this.fkCheckCounter = 0;
      }
    } catch {
      // Silent fail - don't break operations
    }
  }

  private fkCheckCounter = 0;

  static async cleanupDatabaseFile(filename?: string): Promise<void> {
    try {
      const target = filename || WebDatabaseAdapter.getUserDatabaseFilename();
      if (!target) return;
      // Both stores: a copy left in the one this tab doesn't use must go too.
      await deleteLocalFile(target);
      debugLog(`Cleaned up database file: ${target}`);
    } catch (error) {
      debugLog('Failed to cleanup database file', { error, filename });
    }
  }

  static async cleanupStaleSpaceDatabases(
    keepSpaceIds: string[],
    options?: { suffix?: string }
  ): Promise<void> {
    const suffix = options?.suffix ?? '';
    const filenameFor = (id: string) => `space_${id}${suffix}.db`;
    const relevantSuffix = `${suffix}.db`;
    const keepNames = new Set(keepSpaceIds.map(filenameFor).filter(Boolean));
    const isStale = (name: unknown): name is string =>
      typeof name === 'string' &&
      name.endsWith('.db') &&
      name.startsWith('space_') &&
      (!suffix || name.endsWith(relevantSuffix)) &&
      !keepNames.has(name);

    try {
      const opfsRoot = await getOpfsRoot();
      // FileSystemDirectoryHandle.entries() is not in all TypeScript DOM libs, so we use a type assertion
      const { entries } = (opfsRoot ?? {}) as unknown as {
        entries?: () => AsyncIterable<[string, FileSystemHandle]>;
      };
      if (opfsRoot && typeof entries === 'function') {
        for await (const entry of entries.call(opfsRoot)) {
          const [name] = entry;
          if (!isStale(name)) continue;
          try {
            await opfsRoot.removeEntry(name);
            debugLog('[WebDatabaseAdapter] Removed stale space database', { name });
          } catch (error) {
            debugLog('[WebDatabaseAdapter] Failed to remove stale space database', {
              name,
              error,
            });
          }
        }
      }
    } catch (error) {
      debugLog('[WebDatabaseAdapter] Failed to cleanup stale space databases', { error });
    }

    // Copies in IndexedDB: this tab's own when the browser has no OPFS (they
    // persist like OPFS ones) or refuses it, and any an earlier session left.
    try {
      for (const name of await idbListFiles()) {
        if (!isStale(name)) continue;
        try {
          await idbDeleteFile(name);
          debugLog('[WebDatabaseAdapter] Removed stale space database (IndexedDB)', { name });
        } catch (error) {
          debugLog('[WebDatabaseAdapter] Failed to remove stale space database (IndexedDB)', {
            name,
            error,
          });
        }
      }
    } catch (error) {
      debugLog('[WebDatabaseAdapter] Failed to cleanup stale IndexedDB space databases', {
        error,
      });
    }
  }
}
