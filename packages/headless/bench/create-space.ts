import { randomBytes } from 'node:crypto';
import { generateSpaceKey, wrapSpaceKeyWithMaster } from '@budgero/runtime';
import { BENCH_ORIGIN } from './docker-server.js';
import { Peer } from './peer.js';

export interface BenchSpace {
  user: string;
  password: string;
  masterPassword: string;
  token: string;
  spaceId: string;
  spaceKey: Uint8Array;
  /** Raw base64: the headless `space.key` secret. */
  spaceKeyB64: string;
  budgetId: number;
  peer: Peer;
}

async function call<T>(
  url: string,
  init: RequestInit & { token?: string; json?: unknown } = {}
): Promise<T> {
  const headers: Record<string, string> = { Origin: BENCH_ORIGIN };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  if (init.json !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, {
    ...init,
    headers,
    body: init.json === undefined ? init.body : JSON.stringify(init.json),
  });
  const text = await res.text();
  if (!res.ok)
    throw new Error(
      `${init.method ?? 'GET'} ${new URL(url).pathname}: ${res.status} ${text.slice(0, 200)}`
    );
  return (text ? JSON.parse(text) : undefined) as T;
}

/**
 * A fresh user + space the way the web app sets one up: register, create the space, generate a space
 * key, wrap it with the master password and PUT it as this member's encrypted_space_key (api-client
 * spaceApi.updateEncryptedKey, what KeyVault.provisionSpaceKey uploads), then a Peer — which unwraps
 * the server copy — runs `budgets.create` and uploads the first snapshot.
 */
export async function createSpace(
  serverUrl: string,
  opts: { user?: string; password?: string; origin?: string; budgetName?: string } = {}
): Promise<BenchSpace> {
  const base = serverUrl.replace(/\/+$/, '');
  const user = opts.user ?? `bench-${randomBytes(4).toString('hex')}`;
  const password = opts.password ?? `Pw-${randomBytes(9).toString('base64url')}`;
  const masterPassword = `Mp-${randomBytes(12).toString('base64url')}`;
  const { token } = await call<{ token: string }>(`${base}/auth/local/register`, {
    method: 'POST',
    json: { name: user, username: user, password },
  });
  const space = await call<{ space_id: string }>(`${base}/budget-spaces`, {
    method: 'POST',
    token,
    json: { display_name: 'Bench' },
  });
  const spaceKey = generateSpaceKey();
  await call(`${base}/budget-spaces/${space.space_id}/members/me/encrypted-key`, {
    method: 'PUT',
    token,
    json: { encrypted_space_key: await wrapSpaceKeyWithMaster(spaceKey, masterPassword) },
  });
  const peer = await Peer.start({
    url: base,
    origin: opts.origin ?? BENCH_ORIGIN,
    user,
    password,
    spaceId: space.space_id,
    spaceKey,
    masterPassword,
  });
  try {
    const created = (await peer.write('budgets.create', {
      name: opts.budgetName ?? 'Bench',
      spaceId: space.space_id,
      displayCurrency: 'EUR',
      badgeIcon: '💰',
      numberFormat: '$1,096.56',
      createDefaultCategories: true,
    })) as { ID?: number } | number;
    const budgetId = typeof created === 'number' ? created : Number(created?.ID);
    if (!Number.isSafeInteger(budgetId) || budgetId < 1)
      throw new Error(`budgets.create returned ${JSON.stringify(created)}`);
    await peer.uploadNow();
    return {
      user,
      password,
      masterPassword,
      token,
      spaceId: space.space_id,
      spaceKey,
      spaceKeyB64: Buffer.from(spaceKey).toString('base64'),
      budgetId,
      peer,
    };
  } catch (e) {
    await peer.stop();
    throw e;
  }
}
