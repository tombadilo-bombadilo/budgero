import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BENCH_TOKENS,
  runHeadless,
  workerArgs,
  type HeadlessHandle,
} from '../bench/run-headless.js';

// Stub worker: exits with the code in $STUB_EXITS (consumed one per launch through a counter file), else idles.
const STUB = [
  process.execPath,
  '-e',
  `const fs=require('fs'),p=require('path');const d=process.argv[process.argv.indexOf('--config-dir')+1];
   const f=p.join(d,'launches');const n=fs.existsSync(f)?Number(fs.readFileSync(f,'utf8')):0;fs.writeFileSync(f,String(n+1));
   const c=(process.env.STUB_EXITS||'').split(',').filter(Boolean)[n];
   if(c){fs.writeFileSync(p.join(d,'exit-info'),JSON.stringify({code:+c,reason:'stub',at:'',uptime_s:0}));process.exit(+c);}
   setInterval(()=>{},1000);process.on('SIGTERM',()=>process.exit(143));`,
  '--',
];
let h: HeadlessHandle | undefined;
let dir: string | undefined;
afterEach(async () => {
  await h?.stop();
  h = undefined;
  delete process.env.STUB_EXITS;
  if (dir) await rm(dir, { recursive: true, force: true });
});

const start = async (crashAt?: string) => {
  dir = await mkdtemp(join(tmpdir(), 'hl-runner-'));
  h = await runHeadless({
    dir,
    worker: STUB,
    crashAt,
    config: { url: 'http://127.0.0.1:9/api/v1', user: 'u', spaceId: 's', budgetId: 1 },
    secrets: {
      password: 'pw',
      spaceKeyB64: Buffer.alloc(32).toString('base64'),
      tokens: BENCH_TOKENS,
    },
  });
  return h;
};

describe('bench runHeadless (stub worker, no docker)', () => {
  it('workerArgs adds --crash-at only when given', () => {
    expect(workerArgs({ dir: '/d', crashAt: 'snapshot_download' })).toContain(
      '--crash-at=snapshot_download'
    );
    expect(workerArgs({ dir: '/d' }).some((a) => a.startsWith('--crash-at'))).toBe(false);
  });

  it('relaunch() drops the initial crash point; relaunch({crashAt}) sets a new one', async () => {
    const r = await start('snapshot_download');
    expect(r.spawnArgs()).toContain('--crash-at=snapshot_download');
    for (const f of ['password', 'space.key', 'tokens'])
      expect((await stat(join(dir!, f))).mode & 0o777).toBe(0o600);
    await r.relaunch();
    expect(r.spawnArgs().some((a) => a.startsWith('--crash-at'))).toBe(false);
    await r.relaunch({ crashAt: 'create_database' });
    expect(r.spawnArgs()).toContain('--crash-at=create_database');
  });

  it('waitExitCode(since) returns an exit that a relaunch already replaced', async () => {
    process.env.STUB_EXITS = '77';
    const r = await start();
    await expect.poll(() => readFile(join(dir!, 'launches'), 'utf8'), { timeout: 5_000 }).toBe('2');
    expect(await r.waitExitCode(1_000, 0)).toBe(77);
  });

  it('77 and 78 relaunch on their own, 1 stays down; reasons come from exit-info', async () => {
    process.env.STUB_EXITS = '77,78,1';
    const r = await start();
    await expect.poll(async () => (await r.exits()).length, { timeout: 5_000 }).toBe(3);
    await new Promise((ok) => setTimeout(ok, 300));
    expect(await r.exits()).toMatchObject([
      { code: 77, reason: 'stub' },
      { code: 78, reason: 'stub' },
      { code: 1, reason: 'stub' },
    ]);
  });
});
