import { useState, useCallback, useEffect } from 'react';
import type { TransactionColumnId } from '@features/transactions/lib/table-columns';

export interface ColumnWidths {
  checkbox: number;
  date: number;
  memo: number;
  account: number;
  payee: number;
  label: number;
  category: number;
  inflow: number;
  outflow: number;
  exchangeRate: number;
  balance: number;
  status: number;
}

const DEFAULT_WIDTHS: ColumnWidths = {
  checkbox: 56,
  date: 110,
  memo: 200,
  account: 140,
  payee: 140,
  label: 130,
  category: 180,
  inflow: 100,
  outflow: 100,
  exchangeRate: 90,
  balance: 130,
  status: 112,
};

const MIN_WIDTHS: ColumnWidths = {
  checkbox: 56,
  date: 35,
  memo: 100,
  account: 50,
  payee: 50,
  label: 70,
  category: 80,
  inflow: 70,
  outflow: 70,
  exchangeRate: 60,
  balance: 110,
  status: 104,
};

const STORAGE_KEY = 'transaction-table-column-widths';

export function useColumnResize(columns: readonly TransactionColumnId[]) {
  const [columnWidths, setColumnWidths] = useState<ColumnWidths>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        // Older saved widths can be too narrow for the enlarged selection target,
        // projected balance labels, or the inline recurring action buttons.
        const clampSaved = (key: keyof ColumnWidths) =>
          typeof parsed[key] === 'number' && Number.isFinite(parsed[key])
            ? Math.max(MIN_WIDTHS[key], parsed[key])
            : DEFAULT_WIDTHS[key];
        return {
          ...DEFAULT_WIDTHS,
          ...parsed,
          checkbox: clampSaved('checkbox'),
          balance: clampSaved('balance'),
          status: clampSaved('status'),
        };
      }
    } catch {
      // Ignore parse errors
    }
    return DEFAULT_WIDTHS;
  });

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(columnWidths));
    } catch {
      // Ignore storage errors
    }
  }, [columnWidths]);

  const handleResize = useCallback((column: keyof ColumnWidths, delta: number) => {
    setColumnWidths((prev) => {
      const newWidth = Math.max(MIN_WIDTHS[column], prev[column] + delta);
      return { ...prev, [column]: newWidth };
    });
  }, []);

  // Calculate total width for table min-width
  const totalWidth = columns.reduce(
    (sum, column) => sum + columnWidths[column],
    columnWidths.checkbox + columnWidths.status
  );

  return {
    columnWidths,
    handleResize,
    totalWidth,
  };
}
