// Routes that must stay reachable without an active plan — resubscribing,
// exporting data, and redeeming a workspace share code (/join) are exactly
// what a lapsed user needs to regain access.
const EXACT_RECOVERY_ROUTES = ['/subscription/success', '/join'] as const;

const RECOVERY_ROUTE_PREFIXES = [
  '/settings/subscription',
  '/settings/workspaces',
  '/settings/account',
  '/settings/data',
] as const;

export function isRecoveryRoute(pathname: string): boolean {
  return (
    (EXACT_RECOVERY_ROUTES as readonly string[]).includes(pathname) ||
    RECOVERY_ROUTE_PREFIXES.some((route) => pathname.startsWith(route))
  );
}

/**
 * Whether a route skips the startup guards (and with them the workspace).
 * The exact recovery routes always do. The settings ones only for someone
 * the normal startup would stop on a screen: no active plan, or no workspace
 * or budget to open (e.g. restoring a backup into an empty workspace).
 * Everyone else gets the normal startup, so a settings page opened directly
 * (bookmark, new tab) has the workspace loaded like any other page.
 */
export function bypassesStartupGuards(
  pathname: string,
  { canAccessApp, nothingToOpen }: { canAccessApp: boolean; nothingToOpen: boolean }
): boolean {
  if ((EXACT_RECOVERY_ROUTES as readonly string[]).includes(pathname)) return true;
  if (!isRecoveryRoute(pathname)) return false;
  return !canAccessApp || nothingToOpen;
}

export function isDecryptionFailure(error: string): boolean {
  const normalized = error.toLowerCase();
  return normalized.includes('decryption failed') || normalized.includes('failed to decrypt');
}

export function isSecureContextFailure(error: string): boolean {
  return error.toLowerCase().includes('webcryptounavailable');
}
