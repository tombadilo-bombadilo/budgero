/**
 * Turns a PDF's extracted table into headers + row objects, using the row at
 * `headerIndex` as the header. Used both for the suggested header right after
 * parsing and when the user picks another header row, so both give the same
 * rows.
 *
 * Every column the parser detected gets a label, not just the ones with a
 * title in the header row: bank PDFs sometimes have summary blocks that add
 * phantom columns, or headers that span lines so a column ends up unlabeled.
 * Unlabeled columns are named by `unnamedLabel` ("Column N") so the user can
 * still map them. Duplicate labels get a " (2)" suffix so the row objects
 * don't collapse them.
 */
export function rowsFromHeader(
  allRows: string[][],
  headerIndex: number,
  unnamedLabel: (columnNumber: number) => string
): { headers: string[]; rows: Record<string, string>[] } | null {
  const headerRow = allRows[headerIndex];
  if (!headerRow) return null;

  const seen = new Set<string>();
  const headers = headerRow.map((cell, i) => {
    const trimmed = (cell || '').trim();
    const base = trimmed.length > 0 ? trimmed : unnamedLabel(i + 1);
    let label = base;
    let suffix = 2;
    while (seen.has(label)) {
      label = `${base} (${suffix})`;
      suffix++;
    }
    seen.add(label);
    return label;
  });

  const rows = allRows.slice(headerIndex + 1).map((dataRow) => {
    const row: Record<string, string> = {};
    headers.forEach((header, i) => {
      row[header] = dataRow[i] || '';
    });
    return row;
  });

  return { headers, rows };
}
