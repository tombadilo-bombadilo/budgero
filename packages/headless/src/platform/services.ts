import { ServiceManager, type Services } from '@budgero/core/browser';
import type { DatabaseAdapter } from '@budgero/core/database/interface.js';
import { log } from '../logging.js';

const cache = new WeakMap<object, Services>();

/**
 * The Services over `db`, built once per DB instance and shared by the op registry (getRuntime) and the
 * REST reads. Same init the web app runs on every DB it opens (ServiceManager.initialize: foreign keys on,
 * orphan cleanup, prune), so ops apply here exactly as on a peer. Its synchronous part binds the services;
 * only the integrity check's tail is async, and its failure is logged.
 */
export function servicesFor(db: object): Services {
  let s = cache.get(db);
  if (s) return s;
  const manager = new ServiceManager();
  manager
    .initialize(db as DatabaseAdapter)
    .catch((err) => log('error', 'service init failed', { err }));
  s = manager.getServices(); // throws 'Services not initialized' if the synchronous part failed
  cache.set(db, s);
  return s;
}
