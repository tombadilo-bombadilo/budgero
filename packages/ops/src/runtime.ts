import type { Services } from '@budgero/core/browser';

/** What the registry needs from its host: the app's AppRuntime, or a headless client. */
export interface OpsRuntime {
  services(): Services;
  mutationsRouter(): unknown;
}

let runtimeInstance: OpsRuntime | null = null;

export function setRuntime(rt: OpsRuntime | null): void {
  runtimeInstance = rt;
}

export function getRuntime(): OpsRuntime | null {
  return runtimeInstance;
}
