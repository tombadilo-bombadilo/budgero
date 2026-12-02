import { setRuntime as setOpsRuntime } from '@budgero/ops/runtime';
import type { AppRuntime } from '@shared/runtime/app-runtime';

let runtimeInstance: AppRuntime | null = null;

export function setRuntime(instance: AppRuntime) {
  runtimeInstance = instance;
  // The op-code registry in @budgero/ops reads its own holder.
  setOpsRuntime(instance);
}

export function getRuntime(): AppRuntime | null {
  return runtimeInstance;
}
