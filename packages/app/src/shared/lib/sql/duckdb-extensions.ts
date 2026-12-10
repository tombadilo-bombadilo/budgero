/**
 * DuckDB autoloads the json extension (read_json in duckdb-reporting-engine)
 * at runtime. Its signed builds are vendored under
 * public/duckdb-extensions/<DuckDB version>/, so the browser runs no code
 * from extensions.duckdb.org. Upgrading
 * @duckdb/duckdb-wasm changes the DuckDB version: download the matching
 * json.duckdb_extension.wasm for wasm_eh and wasm_mvp from
 * https://extensions.duckdb.org/<version>/<platform>/ and bump these.
 */
export const DUCKDB_WASM_PACKAGE_VERSION = '1.32.0';
export const VENDORED_DUCKDB_VERSION = 'v1.4.3';
export const DUCKDB_EXTENSIONS_PATH = '/duckdb-extensions';
