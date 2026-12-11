import type { LedgerRecord } from '../platform/ledger.js';

export interface WriteAnswer {
  status?: 'pending' | 'blocked' | 'unknown';
  results?: unknown[];
  mutationIds: string[];
  ops: {
    id: string;
    state: string;
    version: number | null;
    result?: unknown;
    requery?: true;
    entry?: unknown;
    reason?: string;
  }[];
  reordered?: true;
  partial?: true;
  error?: string;
  /** `failed`: why core refused the op, when it said (its ValidationError/NotFoundError message). */
  reason?: string;
}

export type Decision =
  | { kind: 'proceed' }
  | { kind: 'key_reuse' }
  | { kind: 'answer'; status: 200 | 202 | 409 | 422; body: WriteAnswer }
  | { kind: 'wait'; opIds: string[] }
  | { kind: 'reexecute'; fromIndex: number }; // fromIndex is 0-based (ops[] index); opIdFor's i is 1-based

export function answerBody(rec: LedgerRecord, extra: Partial<WriteAnswer> = {}): WriteAnswer {
  const ops: WriteAnswer['ops'] = rec.ops.map((o) => {
    const r: WriteAnswer['ops'][number] = {
      id: o.opId,
      state: o.state,
      version: o.version ?? null,
    };
    if (o.state === 'acked') {
      if (o.drained) {
        r.result = null;
        r.entry = o.entry;
      } else if (rec.reordered && o.create) {
        r.result = null;
        r.requery = true;
      } else if (o.result !== undefined) r.result = o.result;
    }
    if (o.state === 'failed' && o.reason) r.reason = o.reason;
    return r;
  });
  return {
    mutationIds: rec.ops.map((o) => o.opId),
    ops,
    results: ops.filter((o) => o.state === 'acked').map((o) => o.result ?? null),
    ...(rec.reordered ? { reordered: true as const } : {}),
    ...extra,
  };
}

/**
 * Ledger rules, evaluated in order: dropped, unknown, nacked, then mixed/acked.
 * Takes no machine state: in `outbox_blocked` the engine must itself answer queued/intent
 * records as 202 `blocked` instead of acting on `wait`/`reexecute`.
 * A record with no ops is corrupt and answers 422 `failed`.
 */
export function decide(rec: LedgerRecord | undefined, hash: string): Decision {
  if (!rec) return { kind: 'proceed' };
  if (rec.bodyHash !== hash) return { kind: 'key_reuse' };
  const has = (s: string) => rec.ops.some((o) => o.state === s);
  if (has('dropped'))
    return { kind: 'answer', status: 409, body: answerBody(rec, { error: 'dropped' }) };
  if (has('unknown'))
    return { kind: 'answer', status: 202, body: answerBody(rec, { status: 'unknown' }) };
  if (has('nacked'))
    return { kind: 'answer', status: 202, body: answerBody(rec, { status: 'blocked' }) };
  if (rec.ops.length === 0 || rec.ops[0].state === 'failed')
    return {
      kind: 'answer',
      status: 422,
      body: answerBody(rec, {
        error: 'failed',
        ...(rec.ops[0]?.reason ? { reason: rec.ops[0].reason } : {}),
      }),
    };
  const acked = (s: string) => s === 'acked';
  if (rec.ops.every((o) => acked(o.state))) {
    return {
      kind: 'answer',
      status: 200,
      body: answerBody(rec, rec.partial ? { partial: true } : {}),
    };
  }
  // the ops of a reordered request landed out of order: its intent ops are never re-run (the engine marks them skipped)
  const intent = rec.reordered && has('intent');
  const queued = rec.ops.filter((o) => o.state === 'queued').map((o) => o.opId);
  if (queued.length) return { kind: 'wait', opIds: queued };
  if (intent || has('failed') || has('skipped')) {
    return { kind: 'answer', status: 200, body: answerBody(rec, { partial: true }) };
  }
  // only acked + intent remain
  return { kind: 'reexecute', fromIndex: rec.ops.findIndex((o) => o.state === 'intent') };
}
