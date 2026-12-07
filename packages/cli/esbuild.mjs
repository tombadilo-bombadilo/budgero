// Builds dist/budgero.mjs (CLI + MCP, dependencies bundled) and copies the headless worker bundle
// next to it as dist/worker/headless.mjs. sql.js stays external: a runtime dependency of the package.
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const { version } = JSON.parse(readFileSync(here('./package.json'), 'utf8'));

rmSync(here('./dist'), { recursive: true, force: true });

if (!process.env.BUDGERO_SKIP_WORKER_BUILD) {
  execFileSync(process.execPath, ['esbuild.mjs'], { cwd: here('../headless'), stdio: 'inherit' });
}
mkdirSync(here('./dist/worker'), { recursive: true });
copyFileSync(here('../headless/dist/headless.mjs'), here('./dist/worker/headless.mjs'));

await build({
  entryPoints: [here('./src/bin.ts')],
  outfile: here('./dist/budgero.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  minifyWhitespace: true,
  minifySyntax: true,
  legalComments: 'linked',
  banner: {
    js: "import { createRequire as __budgeroRequire } from 'node:module'; const require = __budgeroRequire(import.meta.url);",
  },
  define: { __VERSION__: JSON.stringify(version) },
});
chmodSync(here('./dist/budgero.mjs'), 0o755);
