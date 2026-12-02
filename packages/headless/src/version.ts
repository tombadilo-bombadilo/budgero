// Replaced at bundle time by esbuild `define`; unbundled runs (tests, tsx) see 'dev'.
declare const __BUNDLED_VERSION__: string | undefined;

export const BUNDLED_VERSION: string =
  typeof __BUNDLED_VERSION__ === 'string' ? __BUNDLED_VERSION__ : 'dev';
