import type { IncomingMessage } from 'node:http';
import type { ApiCtx } from '../startup.js';

export interface Result {
  status: number;
  body: unknown;
}
export type Kind = 'healthz' | 'status';
export interface Route {
  method: string;
  path: RegExp;
  kind: Kind;
  handle(
    ctx: ApiCtx,
    params: string[],
    query: URLSearchParams,
    req?: IncomingMessage
  ): Result | Promise<Result>;
}

export const json = (status: number, body: unknown): Result => ({ status, body });
export const NOT_FOUND = json(404, { error: 'not_found' });
export const NOT_READY = json(503, { error: 'not_ready' });
