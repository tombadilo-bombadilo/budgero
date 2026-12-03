/**
 * Why the last token request came back empty. Requests sent without a token
 * get a 401 from the server, so error reports carry this reason.
 */
export type TokenMissReason =
  'no_getter' | 'offline' | 'clerk_null' | 'clerk_error' | 'clerk_timeout';

let globalTokenGetter: (() => Promise<string | null>) | null = null;
let signedInProbe: (() => boolean) | null = null;
let lastMiss: TokenMissReason | null = null;

/**
 * `isSignedIn` tells callers whether a missing token is expected (signed
 * out) or a failure worth retrying (signed in).
 */
export function setGlobalTokenGetter(
  getter: () => Promise<string | null>,
  isSignedIn?: () => boolean
) {
  globalTokenGetter = getter;
  signedInProbe = isSignedIn ?? null;
}

export function noteTokenMiss(reason: TokenMissReason): void {
  lastMiss = reason;
}

/** The reason the most recent token request returned null, if it did. */
export function getLastTokenMiss(): TokenMissReason | null {
  return lastMiss;
}

/** True when the auth provider says a user is signed in (unknown → false). */
export function isSignedIn(): boolean {
  try {
    return signedInProbe?.() === true;
  } catch {
    return false;
  }
}

export async function getGlobalToken(): Promise<string | null> {
  if (!globalTokenGetter) {
    console.warn('[clerk-token-manager] Token getter not set');
    lastMiss = 'no_getter';
    return null;
  }
  const token = await globalTokenGetter();
  if (token) lastMiss = null;
  return token;
}
