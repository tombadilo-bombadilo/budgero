import { render, screen, within } from '@testing-library/react';
import { DEFAULT_IMPORT_CONFIG, type ParsedData } from '@features/import/model/types';
import { MappingTab } from './MappingTab';

vi.mock('@shared/contexts/RegisterDisplayContext', () => ({
  useRegisterDisplay: () => ({ showTime: false }),
}));

const parsedData = {
  headers: ['Day', 'Sum', 'Text', 'Ref'],
  rows: [
    { Day: '03/04/2026', Sum: '-1.234,50', Text: 'Shop', Ref: 'X1' },
    { Day: 'n/a', Sum: '5,00', Text: 'Cafe', Ref: 'X2' },
  ],
  source: { type: 'csv' },
} as unknown as ParsedData;

it('previews the file the way it will be imported', () => {
  const noop = () => {};
  render(
    <MappingTab
      parsedData={parsedData}
      columnMapping={{ date: 'Day', amount: 'Sum', payee: 'Text' }}
      importConfig={{
        ...DEFAULT_IMPORT_CONFIG,
        dateFormat: 'DD/MM/YYYY',
        thousandSeparator: '.',
        decimalSeparator: ',',
      }}
      rawTableData={null}
      selectedHeaderIndex={null}
      skippedRowIndices={new Set()}
      onColumnMappingChange={noop}
      onImportConfigChange={noop}
      onToggleSkippedRow={noop}
      onSetSkippedRowsInRange={noop}
      onHeaderSelect={noop}
    />
  );
  const table = within(screen.getByRole('table'));
  const headers = table.getAllByRole('columnheader').map((cell) => cell.textContent);
  expect(headers).toEqual(['#', 'DayDate', 'SumAmount', 'TextPayee', 'RefNot imported']);
  expect(table.getByText('Apr 3, 2026')).toBeInTheDocument();
  expect(table.getByText('-1,234.50')).toBeInTheDocument();
  expect(table.getByText('n/a')).toHaveAttribute('title', "Can't be read: n/a");
});
