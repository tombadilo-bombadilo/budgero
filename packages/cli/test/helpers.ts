import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Io } from '../src/io.js';
import type { PairingBundle } from '../src/pairing.js';
import { writeProfile } from '../src/profile.js';

export const FAKE_WORKER = fileURLToPath(new URL('./fixtures/fake-worker.mjs', import.meta.url));

export const BUNDLE: PairingBundle = {
  v: 1,
  apiUrl: 'https://budget.example.test/api/v1',
  spaceId: 'space-1',
  spaceName: 'Household',
  budgetId: 1,
  budgetName: 'Household budget',
  accessKey: `bgk_${'A'.repeat(43)}`,
  spaceKey: Buffer.alloc(32, 7).toString('base64'),
  rights: 'write',
  allowDestructive: false,
  keyName: 'Laptop',
};

/** A fresh $BUDGERO_HOME; returns a cleanup that restores the env. */
export function tempHome(): { home: string; cleanup: () => void } {
  const home = mkdtempSync(join(tmpdir(), 'budgero-cli-test-'));
  const before = { home: process.env.BUDGERO_HOME, worker: process.env.BUDGERO_WORKER };
  process.env.BUDGERO_HOME = home;
  process.env.BUDGERO_WORKER = FAKE_WORKER;
  return {
    home,
    cleanup: () => {
      if (before.home === undefined) delete process.env.BUDGERO_HOME;
      else process.env.BUDGERO_HOME = before.home;
      if (before.worker === undefined) delete process.env.BUDGERO_WORKER;
      else process.env.BUDGERO_WORKER = before.worker;
      rmSync(home, { recursive: true, force: true });
    },
  };
}

export function makeProfile(name = 'default', over: Partial<PairingBundle> = {}) {
  return writeProfile(name, { ...BUNDLE, ...over }, BUNDLE.apiUrl, 'key-id-1');
}

export function memIo(): Io & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    out: (t) => void stdout.push(t),
    err: (t) => void stderr.push(t),
    stdin: process.stdin,
    isTTY: false,
  };
}
