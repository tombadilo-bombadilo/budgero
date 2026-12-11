import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Windows cannot open a directory as a file: fs.open(dir) fails there (EPERM/EISDIR). Simulate it, and a
// rename that is briefly refused (an indexer or antivirus holding the target), to prove the writer copes.
const state = vi.hoisted(() => ({ dirOpens: 0, renameFailures: 0 }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...real,
    open: async (path: string, ...rest: unknown[]) => {
      if (process.platform === 'win32' && !String(path).includes('.tmp')) {
        const st = await real.stat(path).catch(() => undefined);
        if (st?.isDirectory()) {
          state.dirOpens++;
          throw Object.assign(new Error('EPERM: operation not permitted, open'), { code: 'EPERM' });
        }
      }
      return (real.open as (...a: unknown[]) => unknown)(path, ...rest);
    },
    rename: async (from: string, to: string) => {
      if (process.platform === 'win32' && state.renameFailures > 0) {
        state.renameFailures--;
        throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
      }
      return real.rename(from, to);
    },
  };
});

const { FileChain } = await import('../src/platform/files.js');
const { writeApiPort } = await import('../src/api-port.js');

describe('durable writes on Windows', () => {
  const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
  let dir: string;
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { ...real, value: 'win32' });
    dir = mkdtempSync(join(tmpdir(), 'hl-win-'));
    state.dirOpens = 0;
    state.renameFailures = 0;
  });
  afterEach(() => {
    Object.defineProperty(process, 'platform', real);
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes without opening the directory (the worker lock no longer fails with EPERM)', async () => {
    const chain = new FileChain(join(dir, 'worker.lock'));
    await chain.write({ pid: 1 });
    await chain.write({ pid: 2 });
    expect(JSON.parse(readFileSync(join(dir, 'worker.lock'), 'utf8'))).toEqual({ pid: 2 });
    expect(state.dirOpens).toBe(0);
  });

  it('retries a rename Windows refuses for a moment', async () => {
    state.renameFailures = 2;
    await new FileChain(join(dir, 'ledger.json')).write({ ok: true });
    expect(JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'))).toEqual({ ok: true });
    state.renameFailures = 1;
    await writeApiPort(dir, 41234);
    expect(readFileSync(join(dir, 'api-port'), 'utf8')).toBe('41234\n');
  });

  it('still fails when the rename keeps being refused', async () => {
    state.renameFailures = 50;
    await expect(new FileChain(join(dir, 'x.json')).write({})).rejects.toMatchObject({
      code: 'EPERM',
    });
  });
});
