// Ops run straight through @budgero/ops on a headless sql.js database, with no REST layer and no coordinator:
// the reference the write path is compared against (schemas.runtime, parity).
import { vi } from 'vitest';
import { setClock, type Services } from '@budgero/core/browser';
import { executeMutationOp, runMutationPipeline } from '@budgero/ops';
import { setRuntime } from '@budgero/ops/runtime';
import type { MutationSpec } from '@budgero/runtime';
import { createHeadlessDatabase } from '../src/platform/database.js';
import { servicesFor } from '../src/platform/services.js';

/** "Today" for both suites: 2026-10-16 noon, local time. */
export const setToday = () => setClock(new Date(2026, 9, 16, 12, 0, 0).getTime());
export const resetClock = () => setClock(null);

/** Deterministic rate for a (base, symbol, date). */
function stubRate(base: string, symbol: string, date: string): number {
  const day = Number(date.slice(8, 10)) + Number(date.slice(5, 7)) * 31;
  const eurUsd = 1 + (day % 9) / 40;
  if (base === 'EUR' && symbol === 'USD') return eurUsd;
  if (base === 'USD' && symbol === 'EUR') return 1 / eurUsd;
  return 1;
}

/** Routes core's FX provider (`/exchange-rates`) to the stub, every other URL to the real fetch. */
export function installFxStub(): void {
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (!String(url).includes('/exchange-rates')) return real(url, init);
    const params = new URL(String(url), 'http://local').searchParams;
    const base = params.get('base') ?? 'USD';
    const date = params.get('date') ?? '2026-10-16';
    const quotes: Record<string, number> = {};
    for (const symbol of (params.get('symbols') ?? '').split(',').filter(Boolean))
      quotes[`${base}${symbol}`] = stubRate(base, symbol, date);
    return Promise.resolve(
      new Response(JSON.stringify({ date, quotes }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
  });
}

type Args = Record<string, unknown>;
interface Adapter {
  prepare(sql: string): { all(...params: unknown[]): unknown[] };
  close(): void;
}

export interface Direct {
  db: Adapter;
  services: Services;
  /** Every spec executed, as prepared (what a client would queue). */
  executed: MutationSpec[];
  rows<T>(sql: string, ...params: unknown[]): T[];
  /** One op through the shared pipeline (prepare, then execute), rules off: the headless pipeline minus the coordinator. */
  local<T = unknown>(op: string, payload: Args): Promise<T>;
  close(): void;
}

/** A database opened from `bytes`, bound as the op registry's runtime. */
export async function openDirect(bytes: Uint8Array): Promise<Direct> {
  const db = (await createHeadlessDatabase(bytes)) as unknown as Adapter;
  const services = servicesFor(db);
  setRuntime({ services: () => services, mutationsRouter: () => null });
  const executed: MutationSpec[] = [];
  const coordinator = {
    executeMutation: async <T>(spec: MutationSpec) => {
      executed.push(spec);
      return { result: (await executeMutationOp(spec.op, spec.payload as Args)) as T };
    },
  };
  return {
    db,
    services,
    executed,
    rows: <T>(sql: string, ...params: unknown[]) => db.prepare(sql).all(...params) as T[],
    close: () => db.close(),
    local: async <T>(op: string, payload: Args) =>
      (
        await runMutationPipeline<T>(
          { op, payload },
          {
            coordinator: coordinator as never,
            services: () => services,
            runContinuousRules: false,
          }
        )
      ).result,
  };
}

/**
 * Tables and columns never compared: the device-local audit log and FX cache, schema bookkeeping, and
 * wall-clock timestamps (SQL datetime('now'), not on the clock seam).
 */
const EXCLUDED_TABLES = new Set([
  'mutation_history',
  'schema_migrations',
  'sqlite_stat1',
  'currency_rates',
]);
const LOCAL_SEQUENCES = new Set([
  'mutation_history',
  'recurring_transaction_occurrences',
  'currency_rates',
]);
const VOLATILE_ANY = new Set(['CreatedAt', 'UpdatedAt', 'applied_at']);
const VOLATILE_BY_TABLE: Record<string, string[]> = {
  recurring_transaction_occurrences: ['ID', 'ReadyAt', 'NotifiedAt'], // local materialization
  recurring_transactions: ['LastOccurrenceDate'], // advanced by reads
};

export type Dump = Map<string, string[]>;

/** Every compared table as sorted JSON lines. */
export function dumpDb(db: Adapter): Dump {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all() as { name: string }[];
  const out: Dump = new Map();
  for (const { name } of tables) {
    if (EXCLUDED_TABLES.has(name)) continue;
    const skip = new Set([...VOLATILE_ANY, ...(VOLATILE_BY_TABLE[name] ?? [])]);
    const lines: string[] = [];
    for (const row of db.prepare(`SELECT * FROM "${name}"`).all() as Args[]) {
      if (name === 'sqlite_sequence' && LOCAL_SEQUENCES.has(String(row.name))) continue;
      const kept: Args = {};
      for (const [k, v] of Object.entries(row))
        if (!skip.has(k)) kept[k] = v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v;
      lines.push(JSON.stringify(kept));
    }
    out.set(name, lines.sort());
  }
  return out;
}

/** Per table, the lines only one side has. */
export function diffDumps(left: Dump, right: Dump) {
  const diffs: { table: string; onlyLeft: string[]; onlyRight: string[] }[] = [];
  for (const table of new Set([...left.keys(), ...right.keys()])) {
    const a = left.get(table) ?? [];
    const b = right.get(table) ?? [];
    if (a.length === b.length && a.every((l, i) => l === b[i])) continue;
    diffs.push({
      table,
      onlyLeft: a.filter((l) => !b.includes(l)),
      onlyRight: b.filter((l) => !a.includes(l)),
    });
  }
  return diffs;
}
