import { parseAmountDetailed, parseDateDetailed } from '@budgero/core/browser';
import type { ColumnMapping, ImportConfig } from '@features/import/model/types';

export type MappedField =
  'date' | 'time' | 'amount' | 'inflow' | 'outflow' | 'payee' | 'memo' | 'account' | 'category';

const FIELDS: MappedField[] = [
  'date',
  'time',
  'amount',
  'inflow',
  'outflow',
  'payee',
  'memo',
  'account',
  'category',
];

/**
 * What each file column is imported as. With an amount column mapped the
 * import ignores inflow and outflow, so they are left out here too.
 */
export function fieldsByColumn(mapping: ColumnMapping): Map<string, MappedField[]> {
  const byColumn = new Map<string, MappedField[]>();
  for (const field of FIELDS) {
    const column = mapping[field];
    if (!column) continue;
    if (mapping.amount && (field === 'inflow' || field === 'outflow')) continue;
    byColumn.set(column, [...(byColumn.get(column) ?? []), field]);
  }
  return byColumn;
}

export type PreviewCell =
  | { kind: 'text' }
  | { kind: 'date'; iso: string }
  | { kind: 'amount'; value: number }
  /** There is a value, but the current settings can't read it. */
  | { kind: 'unreadable' };

/** How the import will read `raw` in a column mapped to `fields`. */
export function readPreviewCell(
  raw: string,
  fields: readonly MappedField[],
  config: ImportConfig
): PreviewCell {
  if (fields.includes('date')) {
    const parsed = parseDateDetailed(raw, config.dateFormat, config.defaultYear);
    if (parsed.ok) return { kind: 'date', iso: parsed.date };
    return parsed.empty ? { kind: 'text' } : { kind: 'unreadable' };
  }
  const signed = fields.includes('amount');
  if (signed || fields.includes('inflow') || fields.includes('outflow')) {
    const parsed = parseAmountDetailed(raw, config, signed);
    if (parsed.ok) return { kind: 'amount', value: parsed.value };
    return parsed.empty ? { kind: 'text' } : { kind: 'unreadable' };
  }
  return { kind: 'text' };
}
