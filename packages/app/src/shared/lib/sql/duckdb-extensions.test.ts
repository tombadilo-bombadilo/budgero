import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import {
  DUCKDB_EXTENSIONS_PATH,
  DUCKDB_WASM_PACKAGE_VERSION,
  VENDORED_DUCKDB_EXTENSIONS,
  VENDORED_DUCKDB_VERSION,
} from './duckdb-extensions';

const appRoot = resolve(__dirname, '../../../..');

// icu: CURRENT_DATE and today() need it; without it saved SQL widgets fail.
it.each(VENDORED_DUCKDB_EXTENSIONS)('vendors the %s extension for both DuckDB builds', (name) => {
  for (const platform of ['wasm_eh', 'wasm_mvp']) {
    const file = resolve(
      appRoot,
      'public',
      DUCKDB_EXTENSIONS_PATH.slice(1),
      VENDORED_DUCKDB_VERSION,
      platform,
      `${name}.duckdb_extension.wasm`
    );
    expect(existsSync(file)).toBe(true);
  }
});

it('matches the installed duckdb-wasm (re-vendor the extensions when it changes)', () => {
  const require = createRequire(import.meta.url);
  const main = require.resolve('@duckdb/duckdb-wasm');
  let dir = dirname(main);
  while (!existsSync(resolve(dir, 'package.json'))) dir = dirname(dir);
  const pkg = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8')) as { version: string };
  expect(pkg.version).toBe(DUCKDB_WASM_PACKAGE_VERSION);
});
