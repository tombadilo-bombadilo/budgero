// Client for the headless worker's local REST API (packages/headless/docs/api.md).

import { randomBytes } from 'node:crypto';
import { CliError } from './paths.js';
import type { WorkerStatus } from './supervisor.js';

export interface WriteAnswer {
  mutationIds?: string[];
  results?: unknown[];
  status?: 'pending' | 'blocked' | 'unknown';
  reordered?: boolean;
  partial?: boolean;
  error?: string;
  /** DELETE: every row the delete removed (a transfer's other leg too). */
  deleted?: number[];
  [k: string]: unknown;
}

/** A list page as the worker counted it. */
export interface Page {
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface WriteResult {
  /** 200: the server accepted it. 202: applied locally, the sync is still in flight. */
  httpStatus: number;
  answer: WriteAnswer;
  idempotencyKey: string;
}

export class ApiError extends CliError {
  constructor(
    readonly status: number,
    readonly body: Record<string, unknown>,
    message: string,
    hint?: string
  ) {
    super(message, hint);
    this.name = 'ApiError';
  }
}

export interface ApiClientOptions {
  /** The worker's base URL now; it changes when the worker restarts. Undefined while it has none. */
  baseUrl: () => string | undefined;
  token: string;
  fetcher?: typeof fetch;
  /** How long writes (and reads) keep retrying while the worker answers 503 or restarts. */
  retryMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Sent as `?budgetId=` on every read and write: the budget of the space this client works in. */
  budgetId?: number;
  /** Who reads the errors: the CLI names its flags (--allow-over-assign), MCP the tool parameters. */
  transport?: Transport;
}

export type Transport = 'cli' | 'mcp';

/** `[A-Za-z0-9_-]{16,128}`, never `pushq_`: what the headless accepts as an Idempotency-Key. */
export const newIdempotencyKey = (): string => `cli_${randomBytes(18).toString('base64url')}`;

/** Overrides the "anyway" switches: a flag in the CLI, a tool parameter in MCP. */
const OVERRIDES: Record<string, { what: string; cli: string; mcp: string }> = {
  allowOverAssign: {
    what: 'that is more than Ready to Assign',
    cli: 'pass --allow-over-assign to do it anyway',
    mcp: 'set allowOverAssign: true to do it anyway',
  },
  allowOverspend: {
    what: 'that would overspend this category in a later month',
    cli: 'pass --allow-overspend to do it anyway',
    mcp: 'set allowOverspend: true to do it anyway',
  },
};

/** The headless's own message, unless it is the generic `invalid argument: <field>`. */
const serverMessage = (body: Record<string, unknown>): string | undefined => {
  const m = typeof body.message === 'string' ? body.message : undefined;
  return m && m !== `invalid argument: ${String(body.field)}` ? m : undefined;
};

function describeError(
  status: number,
  body: Record<string, unknown>,
  transport: Transport = 'cli'
): ApiError {
  const err = String(body.error ?? 'error');
  if (status === 403 && err === 'read_only')
    return new ApiError(
      status,
      body,
      'this connection is read-only',
      'make a read+write access key in Budgero and run `budgero connect`'
    );
  if (status === 403 && err === 'policy')
    return new ApiError(
      status,
      body,
      'this access key does not allow deletes',
      'make a key with "allow deletes" in Budgero and run `budgero connect`'
    );
  if (status === 422 && err === 'schema') {
    const field = String(body.field ?? '?');
    const o = OVERRIDES[field];
    if (o) return new ApiError(status, body, `${o.what} (${o[transport]})`);
    return new ApiError(status, body, serverMessage(body) ?? `invalid value: ${field}`);
  }
  if (status === 422 && err === 'key_reuse')
    return new ApiError(status, body, 'idempotency key reused with a different request');
  if (status === 422 && err === 'failed')
    return new ApiError(
      status,
      body,
      typeof body.reason === 'string' && body.reason
        ? `Budgero could not apply this change: ${body.reason}`
        : 'Budgero could not apply this change'
    );
  if (status === 404 && err === 'budget_not_found')
    return new ApiError(
      status,
      body,
      'that budget is not in this space',
      transport === 'mcp'
        ? 'call list_budgets to list the budgets'
        : 'run `budgero budgets` to list the budgets'
    );
  if (status === 404) return new ApiError(status, body, 'not found');
  if (status === 409 && err === 'dropped')
    return new ApiError(status, body, 'the change was dropped');
  if (status === 429)
    return new ApiError(status, body, 'the worker is rebuilding too often; try again later');
  if (status === 503)
    return new ApiError(status, body, `Budgero is not ready (${err})`, 'try again in a moment');
  return new ApiError(status, body, `the worker answered ${status} (${err})`);
}

const isRetryable503 = (status: number, body: Record<string, unknown>) =>
  status === 503 && ['pending', 'quarantine_pending', 'not_ready'].includes(String(body.error));

export class ApiClient {
  private readonly fetcher: typeof fetch;

  private readonly retryMs: number;

  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly o: ApiClientOptions) {
    this.fetcher = o.fetcher ?? fetch;
    this.retryMs = o.retryMs ?? 30_000;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** The budget this client's reads and writes go to (undefined: the worker's default budget). */
  get budgetId(): number | undefined {
    return this.o.budgetId;
  }

  /** The same worker, with every read and write in budget `budgetId` (one connection covers the whole space). */
  forBudget(budgetId: number): ApiClient {
    return new ApiClient({ ...this.o, budgetId });
  }

  /** The same worker, with errors worded for `transport` (CLI flags or MCP tool parameters). */
  forTransport(transport: Transport): ApiClient {
    return new ApiClient({ ...this.o, transport });
  }

  get transport(): Transport {
    return this.o.transport ?? 'cli';
  }

  private withBudget(path: string): string {
    if (this.o.budgetId === undefined) return path;
    return `${path}${path.includes('?') ? '&' : '?'}budgetId=${this.o.budgetId}`;
  }

  private async send(
    method: string,
    path: string,
    headers: Record<string, string>,
    body?: unknown
  ): Promise<{ status: number; body: Record<string, unknown> } | 'unreachable'> {
    const base = this.o.baseUrl();
    if (!base) return 'unreachable';
    try {
      const res = await this.fetcher(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.o.token}`,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const parsed = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      return { status: res.status, body: parsed ?? {} };
    } catch {
      return 'unreachable';
    }
  }

  /** Retries 503 (not ready, sync pending) and an unreachable worker until `retryMs`, same request each time. */
  private async withRetry(
    method: string,
    path: string,
    headers: Record<string, string>,
    body?: unknown
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const until = Date.now() + this.retryMs;
    let wait = 250;
    for (;;) {
      const r = await this.send(method, path, headers, body);
      const retry = r === 'unreachable' || isRetryable503(r.status, r.body);
      if (!retry) return r as { status: number; body: Record<string, unknown> };
      if (Date.now() + wait > until) {
        if (r === 'unreachable')
          throw new CliError('the Budgero worker is not reachable', 'run `budgero status`');
        return r;
      }
      await this.sleep(wait);
      wait = Math.min(wait * 2, 2000);
    }
  }

  async status(): Promise<WorkerStatus> {
    const r = await this.send('GET', '/v1/status', {});
    if (r === 'unreachable') throw new CliError('the Budgero worker is not reachable');
    if (r.status !== 200) throw describeError(r.status, r.body, this.transport);
    return r.body as WorkerStatus;
  }

  /** A read route: returns `data` from the `{data, stale}` envelope. */
  async get<T>(
    path: string,
    query?: Record<string, string | number | boolean | undefined>
  ): Promise<T> {
    return (await this.getPage<T>(path, query)).data;
  }

  /** A read route with its envelope: `data`, and `page` on a list that pages. */
  async getPage<T>(
    path: string,
    query?: Record<string, string | number | boolean | undefined>
  ): Promise<{ data: T; page?: Page }> {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) qs.set(k, String(v));
    const full = this.withBudget(qs.size ? `${path}?${qs}` : path);
    const r = await this.withRetry('GET', full, {});
    if (r.status !== 200) throw describeError(r.status, r.body, this.transport);
    return { data: r.body.data as T, page: r.body.page as Page | undefined };
  }

  /**
   * A write route with a fresh Idempotency-Key (or `key` to resume one). A 503 while the sync is pending
   * is retried with the same key and body for up to `retryMs`: the worker never applies a key twice.
   */
  async write(
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    key = newIdempotencyKey()
  ): Promise<WriteResult> {
    const r = await this.withRetry(method, this.withBudget(path), { 'idempotency-key': key }, body);
    if (r.status === 200 || r.status === 202 || r.status === 201)
      return { httpStatus: r.status, answer: r.body as WriteAnswer, idempotencyKey: key };
    throw describeError(r.status, r.body, this.transport);
  }
}
