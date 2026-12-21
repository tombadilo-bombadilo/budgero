/**
 * Whether this browser can run the app: cascade layers (every style is in one;
 * Chrome 99, Safari 15.4, Firefox 97), `Array.at` and `Object.hasOwn`. Older
 * ones show unstyled pages and fail on the first save, so they get a notice
 * instead of an account that can't store anything.
 */
export function isBrowserSupported(scope: typeof globalThis = globalThis): boolean {
  return (
    'CSSLayerBlockRule' in scope &&
    typeof scope.Array.prototype.at === 'function' &&
    'hasOwn' in scope.Object
  );
}
