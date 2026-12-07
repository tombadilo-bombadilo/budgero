import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { MutationSpec } from '@budgero/runtime';
import type { Services } from '@budgero/core/browser';
import { runMutationPipeline, type PipelineDeps } from './pipeline';

const replayed: MutationSpec = {
  op: 'transactions.add',
  mutationId: 'm1',
  payload: { budgetId: 7, accountId: 1, date: '2026-09-01', outflow: 1000, memo: 'coffee' },
};
// The same add originating here: prepared, and the place rules run.
const local = (): MutationSpec => ({ ...replayed, mutationId: undefined });

function deps(overrides: Partial<PipelineDeps> = {}) {
  const executeMutation = vi.fn(async (spec: MutationSpec) => ({ result: 42, spec }) as never);
  const runRules = vi.fn(async () => {});
  return {
    executeMutation,
    runRules,
    deps: {
      coordinator: { executeMutation },
      services: () => ({}) as Services,
      runContinuousRules: false,
      runRules,
      ...overrides,
    } as PipelineDeps,
  };
}

describe('runMutationPipeline', () => {
  it('with runContinuousRules:false transactions.add executes once and runs no rules', async () => {
    const d = deps();
    const { result } = await runMutationPipeline<number>(local(), d.deps);

    expect(result).toBe(42);
    expect(d.executeMutation).toHaveBeenCalledTimes(1);
    expect(d.runRules).not.toHaveBeenCalled();
  });

  it('with true the rules run over the new row, inside wrapRun, after the hooks', async () => {
    const order: string[] = [];
    const d = deps();
    d.runRules.mockImplementation(async () => void order.push('rules'));
    await runMutationPipeline<number>(local(), {
      ...d.deps,
      runContinuousRules: true,
      onPrepared: () => order.push('prepared'),
      onExecuted: (_spec, result) => order.push(`executed:${result}`),
      wrapRun: async (run) => {
        order.push('wrap');
        return run();
      },
    });

    expect(d.runRules).toHaveBeenCalledWith(7, [42]);
    expect(order).toEqual(['prepared', 'wrap', 'executed:42', 'rules']);
  });

  it('a replayed op (mutationId) is executed as received and runs no rules', async () => {
    const d = deps({ runContinuousRules: true });
    await runMutationPipeline<number>(replayed, d.deps);

    expect(d.executeMutation).toHaveBeenCalledWith(replayed);
    expect(d.runRules).not.toHaveBeenCalled();
  });

  it('pipeline.ts imports nothing from analytics, toasts, React, i18n, the global runtime or the app', () => {
    const source = readFileSync(resolve(__dirname, 'pipeline.ts'), 'utf8');
    const imports = [...source.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map(
      (m) => m[1]!
    );
    expect(imports.length).toBeGreaterThan(0);
    expect(
      imports.filter((path) =>
        /analytics|toast|react|@lingui|@shared|\/runtime\/global|\.\.\/app|^\.\/runtime$/.test(path)
      )
    ).toEqual([]);
  });
});
