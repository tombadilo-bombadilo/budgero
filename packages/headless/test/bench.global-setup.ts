import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Bench runs spawn dist/headless.mjs: build it once, before any worker loads it (a throw aborts the run).
// Every bench run rebuilds once: a stale dist would test old sources.
export default function setup(): void {
  if (!process.env.HEADLESS_BENCH) return;
  execFileSync('pnpm', ['build'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    stdio: 'pipe',
    maxBuffer: 16 << 20,
  }); // a failure throws with the build's stderr
}
