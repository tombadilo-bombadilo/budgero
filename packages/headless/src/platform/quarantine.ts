import { join } from 'node:path';
import { ConfigError } from '../errors.js';
import { FileChain, readJsonOrAbsent } from './files.js';

export interface QuarantineEntry {
  key: string;
  id?: string;
  version?: number;
  op?: string;
  error: { name: string; message: string };
  at: string;
  acked: boolean;
  covered: boolean;
  /** Recorded while the outbox was non-empty: not served, dropped once the outbox empties. Absent = false. */
  tainted?: boolean;
}

export interface FailureEntry {
  key: string;
  version: number;
  precedingVersion: number;
  tainted?: boolean;
}

export type QuarantineInput = Omit<QuarantineEntry, 'acked' | 'covered'> & { acked?: boolean };

async function loadEntries<T>(
  path: string,
  name: string
): Promise<Map<string, T & { key: string }>> {
  const raw = await readJsonOrAbsent<{ entries?: unknown }>(path);
  const valid = (e: unknown) => !!e && typeof (e as { key?: unknown }).key === 'string';
  if (raw !== undefined && !(Array.isArray(raw?.entries) && raw.entries.every(valid))) {
    throw new ConfigError(`config:${name}`);
  }
  return new Map(((raw?.entries ?? []) as (T & { key: string })[]).map((e) => [e.key, e]));
}

/** Quarantined remote mutations (`quarantine.json`) plus the failures sub-store (`failures.json`). */
export class Quarantine {
  readonly chain: FileChain;

  readonly failuresChain: FileChain;

  private readonly path: string;

  private readonly failuresPath: string;

  private map = new Map<string, QuarantineEntry>();

  private fails = new Map<string, FailureEntry>();

  private skipCache: ReadonlySet<string> | undefined;

  constructor(dir: string) {
    this.path = join(dir, 'quarantine.json');
    this.failuresPath = join(dir, 'failures.json');
    this.chain = new FileChain(this.path);
    this.failuresChain = new FileChain(this.failuresPath);
  }

  async load(): Promise<void> {
    this.map = await loadEntries<QuarantineEntry>(this.path, 'quarantine.json');
    this.fails = await loadEntries<FailureEntry>(this.failuresPath, 'failures.json');
    this.skipCache = undefined;
  }

  settled(): Promise<void> {
    return Promise.all([this.chain.settled(), this.failuresChain.settled()]).then(() => {});
  }

  /** Returns copies: mutate through upsert/ack/remove/recomputeCovered/dropTainted. */
  entries(): QuarantineEntry[] {
    return structuredClone([...this.map.values()]);
  }

  upsert(entry: QuarantineInput): Promise<void> {
    const prev = this.map.get(entry.key);
    this.map.set(entry.key, {
      ...entry,
      acked: prev?.acked ?? entry.acked ?? false,
      covered: false,
    });
    return this.changed();
  }

  ack(key: string): Promise<void> {
    const e = this.map.get(key);
    if (e) e.acked = true;
    return this.changed();
  }

  remove(key: string): Promise<void> {
    this.map.delete(key);
    return this.changed();
  }

  recomputeCovered(bound: number | undefined): Promise<void> {
    for (const e of this.map.values())
      e.covered = bound !== undefined && e.version !== undefined && e.version <= bound;
    return this.changed();
  }

  dropTainted(): Promise<void> {
    for (const [k, e] of this.map) if (e.tainted) this.map.delete(k);
    for (const [k, f] of this.fails) if (f.tainted) this.fails.delete(k);
    return Promise.all([this.changed(), this.writeFailures()]).then(() => {});
  }

  /** Cached: upstream calls this once per mutation. */
  skipKeys(): ReadonlySet<string> {
    this.skipCache ??= new Set(
      [...this.map.values()].filter((e) => !e.covered && !e.tainted).map((e) => e.key)
    );
    return this.skipCache;
  }

  /** An entry that still closes the write gate (not tainted, acked or covered). */
  blocking(): boolean {
    return [...this.map.values()].some((e) => !e.tainted && !e.acked && !e.covered);
  }

  readonly failures = {
    seed: (): Map<string, { version: number; precedingVersion: number }> =>
      new Map(
        [...this.fails.values()]
          .filter((f) => !f.tainted)
          .map((f) => [f.key, { version: f.version, precedingVersion: f.precedingVersion }])
      ),
    upsert: (entry: FailureEntry): Promise<void> => {
      this.fails.set(entry.key, { ...entry });
      return this.writeFailures();
    },
    remove: (key: string): Promise<void> => {
      // called on every successful remote apply: no fsync'd rewrite when nothing changes
      if (!this.fails.delete(key)) return Promise.resolve();
      return this.writeFailures();
    },
    pruneUpTo: (bound: number): Promise<void> => {
      for (const [k, f] of this.fails) if (f.version <= bound) this.fails.delete(k);
      return this.writeFailures();
    },
  };

  private changed(): Promise<void> {
    this.skipCache = undefined;
    return this.chain.write({ entries: [...this.map.values()] });
  }

  private writeFailures(): Promise<void> {
    return this.failuresChain.write({ entries: [...this.fails.values()] });
  }
}
