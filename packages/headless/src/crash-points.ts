import { writeExitInfo } from './exit-info.js';

export const CRASH_POINTS = [
  'snapshot_download',
  'create_database',
  'before_catchup_settled',
  'ws_before_apply',
  'after_ledger_intent',
  'after_ledger_queued_before_rename',
  'after_outbox_add_before_send',
  'after_send_before_ack',
  'in_dequeuing_save',
] as const;
export type CrashPoint = (typeof CRASH_POINTS)[number];

let config: { dir: string; point?: CrashPoint } | undefined;
let startedAt = Date.now();

export function configureCrashPoints(opts: { dir: string; point?: CrashPoint }): void {
  config = opts;
  startedAt = Date.now();
}

export function crashAt(point: CrashPoint, outboxSize?: number): void {
  if (!config || config.point !== point) return;
  // Sync write: process.exit(137) follows immediately, nothing async survives.
  writeExitInfo(config.dir, {
    code: 137,
    reason: `crash_at:${point}`,
    ...(outboxSize === undefined ? {} : { outbox_size: outboxSize }),
    at: new Date().toISOString(),
    uptime_s: Math.round((Date.now() - startedAt) / 1000),
  });
  process.exit(137);
}
