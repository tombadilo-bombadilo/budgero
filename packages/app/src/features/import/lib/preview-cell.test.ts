import { DEFAULT_IMPORT_CONFIG } from '@features/import/model/types';
import { fieldsByColumn, readPreviewCell } from './preview-cell';

const config = { ...DEFAULT_IMPORT_CONFIG, dateFormat: 'DD/MM/YYYY' };
const european = { ...config, thousandSeparator: '.', decimalSeparator: ',' };

describe('import preview cells', () => {
  it('reads dates and amounts with the chosen formatting', () => {
    expect(readPreviewCell('03/04/2026', ['date'], config)).toEqual({
      kind: 'date',
      iso: '2026-04-03',
    });
    expect(
      readPreviewCell('03/04/2026', ['date'], { ...config, dateFormat: 'MM/DD/YYYY' })
    ).toEqual({ kind: 'date', iso: '2026-03-04' });
    expect(readPreviewCell('-1.234,50', ['amount'], european)).toEqual({
      kind: 'amount',
      value: -1234.5,
    });
  });

  it('flags values it cannot read, but not empty cells', () => {
    expect(readPreviewCell('Pending', ['amount'], config).kind).toBe('unreadable');
    expect(readPreviewCell('n/a', ['date'], config).kind).toBe('unreadable');
    expect(readPreviewCell('', ['outflow'], config).kind).toBe('text');
    expect(readPreviewCell('12', ['memo'], config).kind).toBe('text');
  });

  it('names what each column becomes; an amount column replaces inflow and outflow', () => {
    const mapping = { date: 'Day', payee: 'Text', memo: 'Text', inflow: 'In', outflow: 'Out' };
    expect([...fieldsByColumn(mapping)]).toEqual([
      ['Day', ['date']],
      ['In', ['inflow']],
      ['Out', ['outflow']],
      ['Text', ['payee', 'memo']],
    ]);
    expect(fieldsByColumn({ ...mapping, amount: 'Sum' }).has('In')).toBe(false);
  });
});
