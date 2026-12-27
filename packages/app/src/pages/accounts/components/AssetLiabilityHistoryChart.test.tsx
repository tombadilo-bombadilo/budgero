import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { MonthlyAssetPoint } from '@entities/account/api/useMonthlyAssetHistory';
import { AssetLiabilityHistoryChart } from './AssetLiabilityHistoryChart';

const captured = vi.hoisted(() => ({ option: null as unknown }));
vi.mock('@shared/ui/echart', () => ({
  EChart: ({ option }: { option: unknown }) => {
    captured.option = option;
    return null;
  },
}));

const EMPTY: MonthlyAssetPoint = {
  month: '2026-12',
  label: "Dec '26",
  cash: 0,
  investments: 0,
  crypto: 0,
  retirement: 0,
  realEstate: 0,
  otherAssets: 0,
  credit: 0,
  loans: 0,
  totalAssets: 0,
  totalLiabilities: 0,
  netWorth: 0,
};

/** Bar heights and hover text of a chart with one month. */
function draw(point: Partial<MonthlyAssetPoint>) {
  render(
    <AssetLiabilityHistoryChart
      monthlyAssetHistory={[{ ...EMPTY, ...point }]}
      netWorth={0}
      formatCurrency={(milli) => `$${(milli / 1000).toFixed(2)}`}
    />
  );
  const option = captured.option as {
    series: { name: string; data: number[] }[];
    tooltip: { formatter: (params: { dataIndex: number }[]) => string };
  };
  const body = new DOMParser().parseFromString(
    option.tooltip.formatter([{ dataIndex: 0 }]),
    'text/html'
  ).body;
  return {
    bar: (name: string) => option.series.find((series) => series.name === name)?.data[0],
    hover: body.textContent,
  };
}

describe('AssetLiabilityHistoryChart', () => {
  it('draws what is owed below zero and names it without a sign', () => {
    const { bar, hover } = draw({ cash: 1_000_000, credit: 50_000, loans: 300_000 });
    expect([bar('Cash'), bar('Credit'), bar('Loans')]).toEqual([1000, -50, -300]);
    expect(hover).toContain('$300.00Loans$50.00Credit');
    expect(hover).not.toContain('+');
  });

  it('draws a credit above zero and marks it with a plus', () => {
    const { bar, hover } = draw({ cash: 1_000_000, credit: -50_000, loans: -20_000 });
    expect([bar('Cash'), bar('Credit'), bar('Loans')]).toEqual([1000, 50, 20]);
    expect(hover).toContain('+$20.00Loans+$50.00Credit');
    expect(hover).toContain('$1000.00Cash');
    expect(hover).not.toContain('+$1000.00');
  });
});
