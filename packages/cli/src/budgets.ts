// The budgets of a space. One connection (one access key, one worker) covers all of them; the profile
// keeps a default budget, and every command or MCP tool can name another one.

import { join } from 'node:path';
import type { ApiClient } from './api.js';
import { readJsonOrUndefined, writePrivateFile } from './paths.js';
import { FILES, type ProfileMeta, type WorkerConfig } from './profile.js';
import { pick } from './views.js';

export interface BudgetView {
  id: number;
  name: string;
  currency: string | null;
  /** The profile's default budget (what commands use without --budget). */
  isDefault: boolean;
}

interface RawBudget {
  id: number;
  name: string;
  currency?: string;
}

/** Every budget of the space, the profile's default marked. */
export async function listBudgets(client: ApiClient, defaultId: number): Promise<BudgetView[]> {
  const rows = await client.get<RawBudget[]>('/v1/budgets');
  return rows.map((b) => ({
    id: b.id,
    name: b.name,
    currency: b.currency ?? null,
    isDefault: b.id === defaultId,
  }));
}

/** A budget by id, exact name (case-insensitive) or unique start of a name. */
export async function findBudget(
  client: ApiClient,
  defaultId: number,
  query: string | number
): Promise<BudgetView> {
  const list = await listBudgets(client, defaultId);
  const hit = pick(
    'budget',
    list.map((b) => ({ id: b.id, label: b.name })),
    query
  );
  return list.find((b) => b.id === hit.id)!;
}

/**
 * A client for the budget `query` names, or for the default budget when it names none. Every request
 * carries the budget explicitly, so a running worker started with another default still answers for it.
 */
export async function budgetClient(
  client: ApiClient,
  meta: Pick<ProfileMeta, 'budgetId' | 'budgetName'>,
  query?: string | number
): Promise<{ client: ApiClient; budget: { id: number; name: string } }> {
  if (query === undefined || query === '') {
    // the name the budget has now (it may have been renamed in the app since pairing)
    const live = await listBudgets(client, meta.budgetId)
      .then((list) => list.find((b) => b.id === meta.budgetId))
      .catch(() => undefined);
    return {
      client: client.forBudget(meta.budgetId),
      budget: { id: meta.budgetId, name: live?.name ?? meta.budgetName },
    };
  }
  const b = await findBudget(client, meta.budgetId, query);
  return { client: client.forBudget(b.id), budget: { id: b.id, name: b.name } };
}

/** Makes `budget` the profile's default: config.json (the worker's next start) and profile.json. */
export function setDefaultBudget(dir: string, budget: { id: number; name: string }): ProfileMeta {
  const configPath = join(dir, FILES.config);
  const metaPath = join(dir, FILES.meta);
  const config = readJsonOrUndefined<WorkerConfig>(configPath)!;
  const meta = readJsonOrUndefined<ProfileMeta>(metaPath)!;
  const next: ProfileMeta = { ...meta, budgetId: budget.id, budgetName: budget.name };
  writePrivateFile(configPath, `${JSON.stringify({ ...config, budgetId: budget.id }, null, 2)}\n`);
  writePrivateFile(metaPath, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}
