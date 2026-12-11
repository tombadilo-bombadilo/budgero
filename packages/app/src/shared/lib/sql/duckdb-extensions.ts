/**
 * DuckDB autoloads extensions at runtime: json (read_json in
 * duckdb-reporting-engine) and icu (CURRENT_DATE and today() in saved and
 * Explorer SQL; duckdb-wasm does not link icu in). Their signed builds are
 * vendored under public/duckdb-extensions/<DuckDB version>/, so the browser
 * runs no code from extensions.duckdb.org. An extension that is not vendored
 * fails to load, and so does every query that needs it.
 * Upgrading @duckdb/duckdb-wasm changes the DuckDB version: download the
 * matching <name>.duckdb_extension.wasm of every VENDORED_DUCKDB_EXTENSIONS
 * entry for wasm_eh and wasm_mvp from
 * https://extensions.duckdb.org/<version>/<platform>/ and bump these.
 */
export const DUCKDB_WASM_PACKAGE_VERSION = '1.32.0';
export const VENDORED_DUCKDB_VERSION = 'v1.4.3';
export const DUCKDB_EXTENSIONS_PATH = '/duckdb-extensions';
export const VENDORED_DUCKDB_EXTENSIONS = ['json', 'icu'] as const;
