const WASM_URL = '/sql.js/sql-wasm.wasm';

/**
 * Starts downloading the database engine (sql.js script and wasm) so both are
 * already cached when the local database opens. Without it the download only
 * starts after the server has answered the startup requests.
 */
export function preloadSqlJs(): void {
  if (typeof document === 'undefined') return;
  if (document.head.querySelector(`link[rel="preload"][href="${WASM_URL}"]`)) return;
  const script = document.createElement('link');
  script.rel = 'preload';
  script.as = 'script';
  script.href = '/sql.js/sql-wasm.js';
  const wasm = document.createElement('link');
  wasm.rel = 'preload';
  wasm.as = 'fetch';
  wasm.type = 'application/wasm';
  // Matches the same-origin fetch sql.js makes, so the preloaded response is reused.
  wasm.crossOrigin = 'anonymous';
  wasm.href = WASM_URL;
  document.head.append(script, wasm);
}
