import { readSnapshotVersions, SYNC_PROTOCOL_VERSION } from '@budgero/runtime';
import type { RuntimeCoordinatorDeps } from '@budgero/runtime';

/** Download-only for the database: no blob upload anywhere in this file. The one write is the Push API queue ack. */

/** Every path used, relative to the API base; the contract test checks each against its source. */
export const HTTP_PATHS = {
  login: '/auth/local/login',
  profile: '/profile',
  budgetSpaces: '/budget-spaces',
  health: '/health',
  databaseState: '/database/state',
  databaseBlob: '/database/blob',
  versionLatest: '/version/latest',
  pushQueue: '/push/queue',
} as const;

const TIMEOUT_MS = 30_000;
const BODY_CAP = 4096;

export class TransportFailure extends Error {
  constructor(
    message: string,
    readonly cause?: unknown
  ) {
    super(message);
    this.name = 'TransportFailure';
  }
}
export class ServerFailure extends Error {
  constructor(
    readonly status: number,
    readonly body: string
  ) {
    super(`server ${status}`);
    this.name = 'ServerFailure';
  }
}
/** A 2xx whose body is not JSON (e.g. the SPA's HTML when `url` misses `/api/v1`): retrying cannot help. */
export class BadResponse extends ServerFailure {
  constructor(
    readonly path: string,
    cause?: unknown
  ) {
    super(200, `non-JSON 2xx from ${path}`);
    this.name = 'BadResponse';
    this.cause = cause;
  }
}
/** Parses a 2xx body as JSON; a non-JSON body is a BadResponse (server), never a transport failure. */
async function jsonOf<T>(res: Response, path: string): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch (e) {
    throw new BadResponse(path, e);
  }
}
export class AuthFailure extends Error {
  constructor() {
    super('unauthorized');
    this.name = 'AuthFailure';
  }
}
/** For the caller to throw when a 200 blob fails hash/integrity checks. */
export class IntegrityFailure extends Error {
  constructor(message = 'integrity failure') {
    super(message);
    this.name = 'IntegrityFailure';
  }
}

/** Walks `.cause`; anything not recognised (timeouts, fetch TypeErrors) is transport. */
export function classifyFailure(e: unknown): 'transport' | 'server' | 'auth' {
  for (let c = e, depth = 0; c instanceof Error && depth < 8; c = c.cause, depth++) {
    if (c instanceof AuthFailure) return 'auth';
    if (c instanceof ServerFailure) return 'server';
    if (c instanceof TransportFailure) return 'transport';
  }
  return 'transport';
}

export const throwingUploadBlob: RuntimeCoordinatorDeps['uploadBlob'] = async () => {
  throw new Error('headless never uploads');
};

export interface DatabaseStateBody {
  version: number;
  mutation_version?: number;
  hash?: string;
}

interface Opts {
  baseUrl: string;
  origin: string;
  getToken: () => string | null;
  fetch?: typeof fetch;
}

type PushQueueItem = { id: string; message_id?: string; encrypted_payload: string };

export class HeadlessHttp {
  private readonly base: string;

  private blobBound: { present: boolean; value?: number } = { present: false };

  private dbState: DatabaseStateBody | undefined;

  constructor(private readonly opts: Opts) {
    this.base = opts.baseUrl.replace(/\/+$/, '');
  }

  /** Throws Transport/Server/AuthFailure; returns the Response for 2xx and for 404 when allow404. */
  private async request(path: string, init: RequestInit = {}, allow404 = false): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('Origin', this.opts.origin);
    const token = this.opts.getToken();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    let res: Response;
    try {
      res = await (this.opts.fetch ?? globalThis.fetch)(`${this.base}${path}`, {
        ...init,
        headers,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      throw new TransportFailure(e instanceof Error ? e.message : String(e), e);
    }
    if (res.ok) return res;
    if (res.status === 401) throw new AuthFailure();
    if (res.status === 404 && allow404) return res;
    // 429 too: transient (the server's login limiter refills one attempt per ~10 s), a rebuild loop must wait, not halt
    if (res.status >= 500 || res.status === 429) throw new TransportFailure(`http ${res.status}`);
    throw new ServerFailure(res.status, (await res.text().catch(() => '')).slice(0, BODY_CAP));
  }

  /**
   * The login response carries `{token, user}` and no expiry field, so expiry is the
   * JWT `exp` claim (seconds) of the token, converted to ms epoch.
   */
  async login(user: string, password: string): Promise<{ token: string; expiresAt: number }> {
    const res = await this.request(HTTP_PATHS.login, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: user, password }),
    });
    const { token } = await jsonOf<{ token: string }>(res, HTTP_PATHS.login);
    let exp: unknown;
    try {
      exp = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()).exp;
    } catch {
      /* handled below */
    }
    if (typeof exp !== 'number') throw new ServerFailure(200, 'login token has no exp claim');
    return { token, expiresAt: exp * 1000 };
  }

  async getProfile(): Promise<unknown | null> {
    const res = await this.request(HTTP_PATHS.profile, {}, true);
    return res.status === 404 ? null : jsonOf<unknown>(res, HTTP_PATHS.profile);
  }

  async listSpaces(): Promise<unknown[]> {
    return jsonOf<unknown[]>(await this.request(HTTP_PATHS.budgetSpaces), HTTP_PATHS.budgetSpaces);
  }

  async checkApiHealth(): Promise<boolean> {
    try {
      await this.request(HTTP_PATHS.health, { method: 'HEAD' });
      return true;
    } catch {
      return false;
    }
  }

  async getDatabaseState(spaceId: string): Promise<DatabaseStateBody | null> {
    const res = await this.request(
      `${HTTP_PATHS.databaseState}?space_id=${encodeURIComponent(spaceId)}`,
      {},
      true
    );
    if (res.status === 404) {
      this.dbState = undefined; // never judge a later restore against a stale body
      return null;
    }
    this.dbState = await jsonOf<DatabaseStateBody>(res, HTTP_PATHS.databaseState);
    return this.dbState;
  }

  async downloadBlob(spaceId: string): Promise<{ data: Uint8Array; headers: Headers } | null> {
    const res = await this.request(
      `${HTTP_PATHS.databaseBlob}?space_id=${encodeURIComponent(spaceId)}`,
      { headers: { 'X-Budgero-Protocol': String(SYNC_PROTOCOL_VERSION) } },
      true
    );
    if (res.status === 404) {
      this.blobBound = { present: false };
      return null;
    }
    const data = new Uint8Array(await res.arrayBuffer());
    // Each 200 overwrites: after a hash-mismatch retry loop the last one is the accepted one.
    const mv = readSnapshotVersions(res.headers).mutationVersion;
    this.blobBound = mv === undefined ? { present: false } : { present: true, value: mv };
    return { data, headers: res.headers };
  }

  async versionLatest(): Promise<{ build_version: string }> {
    return jsonOf<{ build_version: string }>(
      await this.request(HTTP_PATHS.versionLatest),
      HTTP_PATHS.versionLatest
    );
  }

  /** Pending Push API items of the space (the web app's pushApi.getQueue). */
  async pushQueue(spaceId: string): Promise<PushQueueItem[]> {
    const res = await this.request(
      `${HTTP_PATHS.pushQueue}?space_id=${encodeURIComponent(spaceId)}`
    );
    const body = await jsonOf<{ items?: PushQueueItem[] | null }>(res, HTTP_PATHS.pushQueue);
    return body.items ?? [];
  }

  /** Marks a Push API item done (the web app's pushApi.ackQueueItem). */
  async ackPushItem(id: string, status: 'processed' | 'failed'): Promise<void> {
    await this.request(`${HTTP_PATHS.pushQueue}/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
  }

  lastBlobBound(): { present: boolean; value?: number } {
    return this.blobBound;
  }

  lastDatabaseState(): { mutation_version?: number } | undefined {
    return this.dbState;
  }
}

/** Core's FX fetch uses a relative `/api/...` URL; resolve those against the server. */
export function installFetchBaseUrl(baseUrl: string): void {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    typeof input === 'string' && input.startsWith('/api/')
      ? original(new URL(input, baseUrl).toString(), init)
      : original(input, init)) as typeof fetch;
}
