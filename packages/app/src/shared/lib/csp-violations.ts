/**
 * Remembers recent Content-Security-Policy blocks so a failed request can say
 * why it failed: fetch() only reports "Failed to fetch".
 */
const MAX_ENTRIES = 20;
const blocked: { url: string; at: number }[] = [];
let installed = false;

function install(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  document.addEventListener('securitypolicyviolation', (event) => {
    if (!event.effectiveDirective.startsWith('connect-src')) return;
    blocked.push({ url: event.blockedURI, at: Date.now() });
    if (blocked.length > MAX_ENTRIES) blocked.shift();
  });
}

install();

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * Whether a connection to `url`'s origin was blocked by the CSP in the last
 * `withinMs`. The violation event fires asynchronously, so call this after
 * the failed request settled (wait a tick first).
 */
export function wasBlockedByCsp(url: string, withinMs = 10_000): boolean {
  const origin = originOf(url);
  if (!origin) return false;
  const since = Date.now() - withinMs;
  return blocked.some((b) => b.at >= since && originOf(b.url) === origin);
}
