import type { DatabaseAdapter } from '@budgero/core/database/interface.js';

// The app's op-fuzz dump (packages/app/src/shared/mutations/fuzz/harness.ts) with sequences and
// crossDevice on: rows that must match between two devices that applied the same log.
const EXCLUDED_TABLES = new Set([
  'mutation_history',
  'schema_migrations',
  'sqlite_stat1',
  'currency_rates',
]);
const VOLATILE_ANY = ['CreatedAt', 'UpdatedAt', 'applied_at'];
const VOLATILE_BY_TABLE: Record<string, string[]> = {
  recurring_transaction_occurrences: ['ID', 'ReadyAt', 'NotifiedAt'],
  recurring_transactions: ['LastOccurrenceDate'],
  transaction_rule_runs: ['StartedAt', 'CompletedAt'],
  transaction_rules: ['LastRunAt'],
};
const LOCAL_SEQUENCES = new Set([
  'mutation_history',
  'recurring_transaction_occurrences',
  'currency_rates',
]);
const OCCURRENCE_CUTOFF = '2027-03-31';

export type Dump = Map<string, string[]>;
export interface TableDiff {
  table: string;
  onlyLeft: string[];
  onlyRight: string[];
}

const encode = (v: unknown) =>
  v instanceof Uint8Array
    ? `blob:${Buffer.from(v).toString('hex')}`
    : typeof v === 'bigint'
      ? Number(v)
      : v;

function equivalent(table: string, row: Record<string, unknown>): boolean {
  if (table === 'assignments') return Number(row.Amount) !== 0; // an undone first assignment leaves Amount 0
  if (table === 'recurring_transaction_occurrences')
    return row.Status !== 'scheduled' || String(row.DueDate) <= OCCURRENCE_CUTOFF;
  return true;
}

export function dumpDb(adapter: DatabaseAdapter): Dump {
  const tables = adapter
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all() as { name: string }[];
  const out: Dump = new Map();
  for (const { name } of tables) {
    if (EXCLUDED_TABLES.has(name)) continue;
    const skip = new Set([...VOLATILE_ANY, ...(VOLATILE_BY_TABLE[name] ?? [])]);
    const lines: string[] = [];
    for (const row of adapter.prepare(`SELECT * FROM "${name}"`).all() as Record<
      string,
      unknown
    >[]) {
      if (name === 'sqlite_sequence' && LOCAL_SEQUENCES.has(String(row.name))) continue;
      if (!equivalent(name, row)) continue;
      lines.push(
        JSON.stringify(
          Object.fromEntries(
            Object.entries(row)
              .filter(([k]) => !skip.has(k))
              .map(([k, v]) => [k, encode(v)])
          )
        )
      );
    }
    out.set(name, lines.sort());
  }
  return out;
}

export function diffDumps(left: Dump, right: Dump): TableDiff[] {
  const diffs: TableDiff[] = [];
  for (const table of new Set([...left.keys(), ...right.keys()])) {
    const a = left.get(table) ?? [];
    const b = right.get(table) ?? [];
    if (a.length === b.length && a.every((line, i) => line === b[i])) continue;
    diffs.push({
      table,
      onlyLeft: a.filter((l) => !b.includes(l)),
      onlyRight: b.filter((l) => !a.includes(l)),
    });
  }
  return diffs;
}
