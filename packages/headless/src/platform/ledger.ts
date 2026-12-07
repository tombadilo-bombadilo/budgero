import { join } from 'node:path';
import { deserializeMutation, type MutationPayload } from '@budgero/runtime';
import { ConfigError } from '../errors.js';
import { log } from '../logging.js';
import { FileChain, readJsonOrAbsent } from './files.js';
import { keyRef } from '../writes/canonical.js';

export type OpState =
  'intent' | 'queued' | 'acked' | 'nacked' | 'failed' | 'skipped' | 'dropped' | 'unknown';

export interface LedgerOp {
  opId: string;
  state: OpState;
  drained?: boolean;
  entry?: MutationPayload;
  result?: unknown;
  version?: number;
  create?: boolean; // set by the write engine: lets decide() flag requery on reordered creates
  requery?: true; // set by the verdict on a reordered create: its row id names another row elsewhere
  reason?: string; // a failed op: core's refusal message (ValidationError/NotFoundError), for the answer
}

export interface LedgerRecord {
  key: string;
  bodyHash: string;
  nonce: string;
  base: number;
  reordered: boolean;
  partial: boolean;
  generated: { transferId?: string; deleted?: number[] };
  ops: LedgerOp[];
  updatedAt?: string; // ISO, drives the 30-day prune
}

const TERMINAL: ReadonlySet<OpState> = new Set(['acked', 'failed', 'skipped', 'dropped']);
const PRUNE_AGE_MS = 30 * 86_400_000;

/** Idempotency ledger (`ledger.json`), keyed by Idempotency-Key with an opId index. */
export class Ledger {
  readonly chain: FileChain;

  private readonly path: string;

  private recs = new Map<string, LedgerRecord>();

  private opIndex = new Map<string, string>(); // opId -> key

  constructor(
    dir: string,
    private readonly isInOutbox: (id: string) => boolean
  ) {
    this.path = join(dir, 'ledger.json');
    this.chain = new FileChain(this.path, 0o600); // holds decrypted args
  }

  async load(): Promise<void> {
    const raw = await readJsonOrAbsent<{ records?: unknown }>(this.path);
    const valid = (r: unknown) =>
      !!r && typeof (r as LedgerRecord).key === 'string' && Array.isArray((r as LedgerRecord).ops);
    if (raw !== undefined && !(Array.isArray(raw?.records) && raw.records.every(valid))) {
      throw new ConfigError('config:ledger.json');
    }
    this.recs = new Map();
    this.opIndex = new Map();
    for (const r of (raw?.records ?? []) as LedgerRecord[]) {
      for (const op of r.ops) {
        if (op.entry)
          op.entry = deserializeMutation(
            op.entry as unknown as Record<string, unknown>,
            op.entry.spaceId
          );
      }
      this.index(r);
    }
  }

  /** Returns a copy: mutate through upsert/setOpState/reconcile. */
  byKey(key: string): LedgerRecord | undefined {
    const r = this.recs.get(key);
    return r && structuredClone(r);
  }

  /** Returns a copy of the record holding opId. */
  byOpId(opId: string): LedgerRecord | undefined {
    const key = this.opIndex.get(opId);
    return key === undefined ? undefined : this.byKey(key);
  }

  /** Returns copies. */
  records(): LedgerRecord[] {
    return structuredClone([...this.recs.values()]);
  }

  upsert(record: LedgerRecord): Promise<void> {
    const old = this.recs.get(record.key);
    if (old) for (const op of old.ops) this.opIndex.delete(op.opId);
    this.index({ ...record, updatedAt: new Date().toISOString() });
    return this.save();
  }

  setOpState(opId: string, patch: Partial<LedgerOp>): Promise<void> {
    const key = this.opIndex.get(opId);
    const rec = key === undefined ? undefined : this.recs.get(key);
    const op = rec?.ops.find((o) => o.opId === opId);
    if (!rec || !op) {
      log('warn', 'ledger: setOpState on unknown op', { opId });
      return Promise.resolve();
    }
    Object.assign(op, patch);
    rec.updatedAt = new Date().toISOString();
    return this.save();
  }

  prune(now: Date): Promise<void> {
    let removed = false;
    for (const r of this.recs.values()) {
      const old = now.getTime() - Date.parse(r.updatedAt ?? '') > PRUNE_AGE_MS; // missing/invalid date => kept
      if (old && r.ops.every((o) => TERMINAL.has(o.state) && !this.isInOutbox(o.opId))) {
        this.recs.delete(r.key);
        for (const o of r.ops) this.opIndex.delete(o.opId);
        removed = true;
      }
    }
    return removed ? this.save() : Promise.resolve();
  }

  /** Startup reconciliation: mutates records in memory (caller persists via save()) and returns the outbox fix-up. */
  reconcile(
    outboxIds: Set<string>,
    outboxEntries: MutationPayload[]
  ): { append: MutationPayload[]; remove: string[] } {
    const append: MutationPayload[] = [];
    const remove: string[] = [];
    const stamp = new Date().toISOString();
    for (const r of this.recs.values()) {
      for (let i = 0; i < r.ops.length; i++) {
        const op = r.ops[i];
        const present = outboxIds.has(op.opId);
        let fail = false;
        if (op.state === 'queued' && !present) {
          if (op.entry) append.push(op.entry);
          else {
            log('warn', 'ledger: queued op has no stored entry, marking failed', {
              record: keyRef(r.key),
              opId: op.opId,
            });
            fail = true;
          }
        } else if ((op.state === 'dropped' || op.state === 'acked') && present) {
          remove.push(op.opId);
        } else if (op.state === 'unknown') {
          if (present) {
            op.state = 'queued';
            op.entry ??= outboxEntries.find((e) => e.id === op.opId);
            r.updatedAt = stamp;
          } else fail = true;
        }
        if (fail) {
          op.state = 'failed';
          for (const later of r.ops.slice(i + 1)) later.state = 'skipped';
          r.updatedAt = stamp;
          break;
        }
      }
    }
    return { append, remove };
  }

  /** Drain rule: mutates in memory (caller persists via save()). */
  markDrained(ids: Set<string>): void {
    for (const r of this.recs.values())
      for (const op of r.ops) if (ids.has(op.opId)) op.drained = true;
  }

  save(): Promise<void> {
    return this.chain.write({ records: [...this.recs.values()] });
  }

  private index(r: LedgerRecord): void {
    this.recs.set(r.key, r);
    for (const op of r.ops) this.opIndex.set(op.opId, r.key);
  }
}
