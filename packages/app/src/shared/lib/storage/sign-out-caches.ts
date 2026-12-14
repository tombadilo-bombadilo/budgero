/**
 * Caches of the service worker that hold only the app's own public files (its
 * code and the database engine), never anything of the user.
 *
 * Sign-out must leave them and the service worker alone: the same cleanup also
 * runs on every signed-out page load, where wiping them broke the install that
 * was just running. The app then could not start offline until it had been
 * opened online a second time.
 */
function isAppFilesCache(name: string): boolean {
  return name.startsWith('workbox-precache') || name === 'wasm-runtime-assets';
}

/** Deletes every cache except the app's own files. */
export async function clearCachesForSignOut(): Promise<void> {
  const names = await caches.keys();
  await Promise.all(names.filter((name) => !isAppFilesCache(name)).map((n) => caches.delete(n)));
}
