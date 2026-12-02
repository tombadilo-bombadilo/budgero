import { pathToFileURL } from 'node:url';
import { defaultDeps, runStartup, type MainDeps } from './startup.js';
import type { StateMachine } from './state.js';

export type { ApiCtx, ApiServer, MainDeps } from './startup.js';

export interface MainHandle {
  sm: StateMachine;
  /** Resolves when the startup steps are done (or startup stopped early: halt, exit, not_configured). */
  ready: Promise<void>;
  blobCheckPassed(): boolean;
  /** Test seam: detaches signal handlers, clears timers, closes the API. */
  stop(): Promise<void>;
}

/** CLI entry: wires signals onto the startup sequence (src/startup.ts). */
export async function main(argv: string[], deps: Partial<MainDeps> = {}): Promise<MainHandle> {
  const s = runStartup(argv, { ...defaultDeps, ...deps });
  const onSignal = () => void s.shutdown();
  const onFatal = (err: unknown) => s.fatal(err);
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);
  process.on('uncaughtException', onFatal);
  process.on('unhandledRejection', onFatal);
  const ready = s.run().catch(onFatal);
  return {
    sm: s.sm,
    ready,
    blobCheckPassed: s.blobCheckPassed,
    stop: async () => {
      process.off('SIGTERM', onSignal);
      process.off('SIGINT', onSignal);
      process.off('uncaughtException', onFatal);
      process.off('unhandledRejection', onFatal);
      await s.stop();
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) void main(process.argv.slice(2));
