/**
 * Splits a register selection into rows that still exist and ids whose
 * transaction is gone (deleted on another device or in another tab after it
 * was selected). Sending a gone id makes the whole batch edit fail.
 */
export function splitExistingSelection(
  selectedIds: readonly number[],
  rows: readonly { ID: number }[]
): { existing: number[]; missingCount: number } {
  const present = new Set(rows.map((row) => row.ID));
  const existing = selectedIds.filter((id) => present.has(id));
  return { existing, missingCount: selectedIds.length - existing.length };
}
