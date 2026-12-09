import { describe, expect, it } from 'vitest';
import { rowsFromHeader } from './pdf-header-rows';

const label = (n: number) => `Column ${n}`;

describe('rowsFromHeader', () => {
  it('uses the header row and turns every later row into a row object', () => {
    const table = [
      ['Example Bank', '', ''],
      ['Date', 'Payee', 'Amount'],
      ['2026-12-01', 'Employer Ltd', '2,850.00'],
      ['2026-12-02', 'Fresh Market', '-64.35'],
    ];
    expect(rowsFromHeader(table, 1, label)).toEqual({
      headers: ['Date', 'Payee', 'Amount'],
      rows: [
        { Date: '2026-12-01', Payee: 'Employer Ltd', Amount: '2,850.00' },
        { Date: '2026-12-02', Payee: 'Fresh Market', Amount: '-64.35' },
      ],
    });
  });

  it('names unlabeled columns and keeps duplicate labels apart', () => {
    const table = [
      ['Date', '', 'Amount', 'Amount'],
      ['2026-12-01', 'x', '1', '2'],
    ];
    const picked = rowsFromHeader(table, 0, label);
    expect(picked?.headers).toEqual(['Date', 'Column 2', 'Amount', 'Amount (2)']);
    expect(picked?.rows).toEqual([
      { Date: '2026-12-01', 'Column 2': 'x', Amount: '1', 'Amount (2)': '2' },
    ]);
  });

  it('returns null for a header index outside the table', () => {
    expect(rowsFromHeader([['Date']], 3, label)).toBeNull();
  });
});
