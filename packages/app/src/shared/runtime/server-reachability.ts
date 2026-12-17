import { getConnectivityService } from '@shared/runtime/connectivity-service';

/** A probe older than this says nothing about the connection now. */
const PROBE_FRESH_MS = 30_000;

/**
 * True when the device says it is offline, or when the last connectivity probe
 * (every 10 s) could not reach the server. A phone can report a connection
 * that carries nothing (weak signal, a VPN without a network, a Wi-Fi login
 * page); requests then hang until they time out. Callers use this to stop
 * waiting for the server and go on with the local copy.
 */
export function isServerKnownUnreachable(): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  try {
    const state = getConnectivityService().getState();
    return (
      state.lastChecked > 0 &&
      Date.now() - state.lastChecked < PROBE_FRESH_MS &&
      !state.apiReachable
    );
  } catch {
    return false;
  }
}
