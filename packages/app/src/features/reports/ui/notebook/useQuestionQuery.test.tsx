import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createQuestion, type QuestionSpec } from '@features/reports/lib/question';
import { useQuestionQuery } from './useQuestionQuery';

const execute = vi.fn(async (sql: string) => ({
  columns: ['x'],
  rows: [[sql.length]],
  rowCount: 1,
  executionTime: 1,
}));

const runtime = { getDatabase: () => ({}) };
vi.mock('@shared/runtime/runtime-provider', () => ({
  useRuntime: () => runtime,
}));
vi.mock('@shared/lib/sql/report-query-executor', () => ({
  executeReportQuery: (sql: string) => execute(sql),
}));

let queryClient: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

beforeEach(() => {
  vi.useFakeTimers();
  execute.mockClear();
  queryClient = new QueryClient();
});
afterEach(() => vi.useRealTimers());

async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
}

describe('useQuestionQuery', () => {
  it('does not run the query again for display-only changes', async () => {
    const spec = createQuestion();
    const { result, rerender } = renderHook(
      ({ spec: current }: { spec: QuestionSpec }) =>
        useQuestionQuery({ spec: current, budgetId: 1 }),
      { initialProps: { spec }, wrapper }
    );
    await settle();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.current.isRunning).toBe(false);

    const tweaked: QuestionSpec = { ...spec, display: { goal: 100, showValues: true } };
    rerender({ spec: tweaked });
    await settle();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.current.isRunning).toBe(false);
    expect(result.current.resultCompiled?.spec.display?.goal).toBe(100);
  });

  it('debounces quick changes into one run', async () => {
    const spec = createQuestion();
    const { rerender } = renderHook(
      ({ spec: current }: { spec: QuestionSpec }) =>
        useQuestionQuery({ spec: current, budgetId: 1 }),
      { initialProps: { spec }, wrapper }
    );
    rerender({ spec: { ...spec, limit: 10 } });
    rerender({ spec: { ...spec, limit: 11 } });
    await settle();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][0]).toContain('11');
  });

  it('moves "today" on when the notebook stays open past midnight', async () => {
    vi.setSystemTime(new Date(2026, 10, 11, 23, 59, 0));
    const spec = createQuestion('transactions', {
      filters: [{ field: 'date', op: 'current', unit: 'day', values: [] }],
    });
    const { result } = renderHook(() => useQuestionQuery({ spec, budgetId: 1 }), { wrapper });
    await settle();
    expect(result.current.compiled?.sql).toContain("'2026-11-11'");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60_000);
    });
    expect(result.current.compiled?.sql).toContain("'2026-11-12'");
    await settle();
    expect(execute.mock.calls.at(-1)?.[0]).toContain("'2026-11-12'");
  });
});

describe('useQuestionQuery after data changes', () => {
  it('runs the question again when budget data changes, not for report-only invalidations', async () => {
    const spec = createQuestion();
    const { result } = renderHook(() => useQuestionQuery({ spec, budgetId: 1 }), { wrapper });
    queryClient.setQueryData(['transactions', 1], []);
    queryClient.setQueryData(['accounts', 1], []);
    queryClient.setQueryData(['reports'], []);
    await settle();
    expect(execute).toHaveBeenCalledTimes(1);

    // Saving a question only touches report queries: no re-run.
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['reports'] });
    });
    await settle();
    await settle();
    expect(execute).toHaveBeenCalledTimes(1);

    // An edit (e.g. a relabel) invalidates several data roots at once: one re-run.
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['transactions'] });
      await queryClient.invalidateQueries({ queryKey: ['accounts'] });
    });
    await settle(); // the change is noticed
    await settle(); // the debounced run
    expect(execute).toHaveBeenCalledTimes(2);
    expect(result.current.isRunning).toBe(false);
  });
});
