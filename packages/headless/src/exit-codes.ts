export const EXIT = {
  REORDERED_OR_DRAIN: 75,
  APPLY_THROW: 76,
  RESTORE: 77,
  RETRY_BOOTSTRAP: 78,
  CONFIG: 1,
  TERM: 143,
} as const;

export type HaltReason =
  | 'version_mismatch'
  | 'auth_failed'
  | 'nack_blocked'
  | 'protocol_426'
  | 'space_reset'
  | 'ws_forbidden'
  | 'format_too_new'
  | 'unknown_op'
  | 'key_changed'
  | 'password_changed'
  | 'bootstrap_failed:download'
  | 'bootstrap_failed:decrypt'
  | 'bootstrap_failed:migrations'
  | 'bootstrap_failed:unbound_blob'
  /** a 2xx with a non-JSON body: `url` is not the API base (missing `/api/v1`). */
  | 'bootstrap_failed:bad_response'
  /** config.budgetId is not a budget of the space: reads would be empty, writes would land nowhere. */
  | 'config:budget_not_found'
  | 'outbox_write_failed'
  | 'queue_cleared'
  | 'access_denied'
  | 'restore_loop'
  | 'restore_failed'
  /** A write to failures.json/quarantine.json failed inside a hook. */
  | 'durable_write_failed';
