import { execSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const pkgDir = fileURLToPath(new URL('..', import.meta.url));
const rootVersion = JSON.parse(readFileSync(join(pkgDir, '../../package.json'), 'utf8'))
  .version as string;
const URL_BASE = 'http://127.0.0.1:8787'; // the worker has no --port flag; not_configured listens on the default

async function poll(path: string, ms: number): Promise<Response> {
  const until = Date.now() + ms;
  for (;;) {
    try {
      return await fetch(URL_BASE + path);
    } catch (e) {
      if (Date.now() > until) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

describe.sequential('bundle smoke (dist/headless.mjs in bare Node)', { timeout: 60_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'hl-smoke-'));
  let child: ReturnType<typeof spawn>;

  beforeAll(() => {
    execSync('pnpm build', { cwd: pkgDir, stdio: 'pipe' });
    child = spawn(process.execPath, ['dist/headless.mjs', '--config-dir', dir], {
      cwd: pkgDir,
      stdio: 'ignore',
    });
  }, 60_000);

  afterAll(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  });

  it('serves /healthz 200 not_configured within 5 s', async () => {
    const res = await poll('/healthz', 5_000);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ state: 'not_configured', reason: null });
  });

  it('bundles the server version it must match (root package.json)', async () => {
    const body = (await (await fetch(`${URL_BASE}/v1/status`)).json()) as {
      versions: { bundled: string };
    };
    expect(body.versions.bundled).toBe(rootVersion);
  });

  it('exits 143 on SIGTERM within 5 s', async () => {
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    const [code] = (await Promise.race([
      exited,
      new Promise((_, rej) => setTimeout(() => rej(new Error('no exit in 5 s')), 5_000)),
    ])) as [number];
    expect(code).toBe(143);
  });
});

describe('bundle smoke: init', () => {
  it('init with no flags exits 2 with a usage line on stderr', () => {
    // runs after the build above (same file, sequential)
    const r = spawnSync(process.execPath, ['dist/headless.mjs', 'init'], {
      cwd: pkgDir,
      input: '',
      encoding: 'utf8',
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/^usage: init /m);
    expect(r.stdout).toBe('');
  });
});
