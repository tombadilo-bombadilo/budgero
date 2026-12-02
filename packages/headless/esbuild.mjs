import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

// Startup halts version_mismatch unless this equals the server's build_version, which the
// server reads from the same monorepo package.json (appmeta.detectBuildVersion): not git describe.
const { version } = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8')
);

await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/headless.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['sql.js'],
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
  define: {
    __BUNDLED_VERSION__: JSON.stringify(version),
  },
  alias: {
    '@lingui/core/macro': './src/platform/lingui.ts',
    '@budgero/ops': '../ops/src',
    '@budgero/core/browser': '../core/src/browser.ts',
    '@budgero/core': '../core/src',
    '@budgero/runtime': '../runtime/src/index.ts',
  },
});
