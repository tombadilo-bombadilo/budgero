/**
 * Characterization tests for the YNAB importer's per-import date-order state
 * (ambiguousDayFirst) before date parsing moves out of
 * ynab-import-service.ts: the per-row day/month swap when the month is above
 * 12, re-detection on every import through the same service instance, and
 * plan month formats.
 */
import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { NodeSqlJsAdapter, YNABImportService, type DatabaseAdapter } from '../src';
import type { YNABImportConfig } from '../src/services/import/types';

async function createExport(dates: string[], planMonths: string[] = ['Jan 2026']) {
  const zip = new JSZip();
  zip.file(
    'Synthetic - Register.csv',
    [
      'Account,Flag,Date,Payee,Category Group/Category,Category Group,Category,Memo,Outflow,Inflow,Cleared',
      ...dates.map(
        (date, index) =>
          `Checking,,${date},Shop,Everyday: Food,Everyday,Food,row ${index},10.00,0.00,Cleared`
      ),
    ].join('\n')
  );
  zip.file(
    'Synthetic - Plan.csv',
    [
      'Month,Category Group/Category,Category Group,Category,Assigned,Activity,Available',
      ...planMonths.map(
        (month, index) => `${month},Everyday: Food,Everyday,Food,${index + 1}0.00,0.00,0.00`
      ),
    ].join('\n')
  );
  return zip.generateAsync({ type: 'uint8array' });
}

function rows<T>(db: DatabaseAdapter, sql: string, ...params: unknown[]): T[] {
  const stmt = db.prepare(sql);
  const result = stmt.all(...params) as T[];
  stmt.finalize();
  return result;
}

async function importWith(
  service: YNABImportService,
  db: DatabaseAdapter,
  name: string,
  dates: string[],
  dateOrder?: YNABImportConfig['dateOrder'],
  planMonths?: string[]
) {
  const budgetId = await service.importYNABFromZip(await createExport(dates, planMonths), {
    spaceId: 'synthetic-date-state',
    budgetName: name,
    currency: 'USD',
    numberFormat: '123,456.78',
    badgeIcon: 'Wallet',
    dateOrder,
  });
  const dated = rows<{ Date: string }>(
    db,
    'SELECT Date FROM transactions WHERE BudgetID = ? ORDER BY Memo',
    budgetId
  ).map((row) => row.Date);
  return { budgetId, dates: dated };
}

describe('YNAB date order per row and per import', () => {
  it('swaps day and month on a row whose month would be above 12', async () => {
    const db = await NodeSqlJsAdapter.create();
    try {
      const service = new YNABImportService(db);
      // Chosen month-first, but the second row only parses day-first.
      expect(
        (await importWith(service, db, 'Month first', ['09/01/2026', '13/09/2026'], 'month-first'))
          .dates
      ).toEqual(['2026-09-01', '2026-09-13']);
      // Chosen day-first, but the second row only parses month-first.
      expect(
        (await importWith(service, db, 'Day first', ['09/01/2026', '09/13/2026'], 'day-first'))
          .dates
      ).toEqual(['2026-01-09', '2026-09-13']);
    } finally {
      db.close();
    }
  });

  it('re-detects the order on every import through the same service instance', async () => {
    const db = await NodeSqlJsAdapter.create();
    try {
      const service = new YNABImportService(db);
      // Month-first evidence (13 in the middle).
      expect(
        (await importWith(service, db, 'US file', ['01/13/2026', '02/03/2026'])).dates
      ).toEqual(['2026-01-13', '2026-02-03']);
      // No evidence either way: back to the day-first default, not the
      // month-first order the previous import detected.
      expect((await importWith(service, db, 'Tie file', ['02/03/2026'])).dates).toEqual([
        '2026-03-02',
      ]);
      // An explicit choice on one import does not stick to the next.
      expect(
        (await importWith(service, db, 'Chosen', ['02/03/2026'], 'month-first')).dates
      ).toEqual(['2026-02-03']);
      expect((await importWith(service, db, 'Default again', ['04/05/2026'])).dates).toEqual([
        '2026-05-04',
      ]);
      // Day-first evidence (13 first).
      expect(
        (await importWith(service, db, 'EU file', ['13/01/2026', '02/03/2026'])).dates
      ).toEqual(['2026-01-13', '2026-03-02']);
    } finally {
      db.close();
    }
  });

  it('reads plan months as "Mon YYYY" or ISO and skips other formats', async () => {
    const db = await NodeSqlJsAdapter.create();
    try {
      const service = new YNABImportService(db);
      const { budgetId } = await importWith(service, db, 'Months', ['2026-01-05'], undefined, [
        'Jan 2026',
        '2026-02',
        '2026-03-01',
        'April 2026',
        'Apr2026',
        '',
      ]);
      expect(
        rows<{ Month: string; Amount: number }>(
          db,
          'SELECT Month, Amount FROM assignments WHERE BudgetID = ? ORDER BY Month',
          budgetId
        )
      ).toEqual([
        { Month: '2026-01', Amount: 10_000 },
        { Month: '2026-02', Amount: 20_000 },
        { Month: '2026-03', Amount: 30_000 },
      ]);
    } finally {
      db.close();
    }
  });
});
