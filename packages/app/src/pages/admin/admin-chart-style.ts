import type { Palette } from '@shared/lib/charts/palette';
import { tooltipBase } from '@shared/lib/charts/echarts-chrome';

/**
 * The admin dashboard's chart look: recessive axes and grid, rounded bar
 * tops, soft area fills and emphasized end points. Shared by the revenue,
 * signups and stickiness sections so they read as one page.
 */

/** A hex color with an alpha suffix; non-hex colors pass through. */
export function withAlpha(color: string, alpha: number): string {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return color;
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 255)
    .toString(16)
    .padStart(2, '0');
  return `${color}${a}`;
}

/** Vertical fade from the series color to transparent, for area fills. */
export function areaFill(color: string, strength = 0.28) {
  return {
    type: 'linear' as const,
    x: 0,
    y: 0,
    x2: 0,
    y2: 1,
    colorStops: [
      { offset: 0, color: withAlpha(color, strength) },
      { offset: 1, color: withAlpha(color, 0) },
    ],
  };
}

/** Grid, category x axis, value y axis and axis tooltip in the admin style. */
export function adminAxes(
  palette: Palette,
  categories: string[],
  yFormatter?: (value: number) => string
) {
  const { chrome } = palette;
  return {
    animationDuration: 300,
    grid: { left: 4, right: 16, top: 16, bottom: 4, containLabel: true },
    xAxis: {
      type: 'category' as const,
      data: categories,
      axisLine: { lineStyle: { color: chrome.axisLine } },
      axisTick: { show: false },
      axisLabel: { color: chrome.axisText, fontSize: 11, hideOverlap: true },
    },
    yAxis: {
      type: 'value' as const,
      axisLine: { show: false },
      splitLine: { lineStyle: { color: chrome.grid, width: 1 } },
      axisLabel: {
        color: chrome.axisText,
        fontSize: 11,
        ...(yFormatter ? { formatter: yFormatter } : {}),
      },
    },
    tooltip: {
      ...tooltipBase(chrome),
      trigger: 'axis' as const,
      axisPointer: { type: 'line' as const, lineStyle: { color: chrome.axisLine } },
    },
  };
}

/** Small trend line with a soft fill and a dot on the latest value. */
export function sparklineOption(palette: Palette, values: number[]) {
  const color = palette.series[0];
  const last = values.length - 1;
  return {
    animation: false,
    grid: { left: 2, right: 6, top: 6, bottom: 4 },
    xAxis: { type: 'category' as const, show: false, data: values.map((_, i) => i) },
    yAxis: { type: 'value' as const, show: false, min: 'dataMin' as const },
    series: [
      {
        type: 'line' as const,
        data: values,
        smooth: 0.3,
        symbol: 'none',
        lineStyle: { width: 2, color },
        areaStyle: { color: areaFill(color, 0.25) },
        markPoint:
          last >= 0
            ? {
                symbol: 'circle',
                symbolSize: 7,
                itemStyle: { color, borderColor: palette.chrome.surface, borderWidth: 2 },
                label: { show: false },
                data: [{ coord: [last, values[last]] }],
              }
            : undefined,
      },
    ],
  };
}
