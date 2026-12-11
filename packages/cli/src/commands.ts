import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import * as actions from './actions.js';
import { budgetClient, findBudget, listBudgets, setDefaultBudget } from './budgets.js';
import { confirm, table, promptHidden, type Io } from './io.js';
import { httpToken, DEFAULT_HTTP_PORT, runStdio, startHttp } from './mcp/run.js';
import { TOOL_NAMES } from './mcp/tools.js';
import {
  checkDays,
  checkQuery,
  checkStatus,
  DUPLICATE_DAYS_MAX,
  findDuplicates,
  listTransactions,
} from './search.js';
import { formatDecimal, parseDecimal, showDecimal } from './money.js';
import {
  apiBaseFrom,
  checkAccessKey,
  decryptBundle,
  DEFAULT_SERVER,
  deriveFromCode,
  fetchPairing,
  normalizeCode,
  type Fetcher,
} from './pairing.js';
import { CliError, profileDir, readTextOrUndefined, UsageError } from './paths.js';
import { FILES, listProfiles, readMeta, refreshSpaceName, writeProfile } from './profile.js';
import {
  isAlive,
  openSession,
  readSupervisorFile,
  type OpenOptions,
  type Session,
} from './session.js';
import { haltError, type WorkerStatus } from './supervisor.js';
import {
  accountView,
  assertMonth,
  assertRange,
  lastDay,
  Lookup,
  monthView,
  requireWrite,
  thisMonth,
  type RawMonth,
  type TransactionView,
} from './views.js';

declare const __VERSION__: string | undefined;
export const VERSION = typeof __VERSION__ === 'string' ? __VERSION__ : '0.0.0-dev';

export interface Ctx {
  io: Io;
  profile: string;
  json: boolean;
  verbose: boolean;
  /** `--budget <name|id>`: the budget of the space to work in (default: the profile's default budget). */
  budget?: string;
  fetcher?: Fetcher;
  /** Session opener, swappable in tests. */
  open?: (name: string, opts?: OpenOptions) => Promise<Session>;
  /** Set while a command holds a session, so a signal can stop its worker. */
  active?: Session;
}

type Opts = NonNullable<ParseArgsConfig['options']>;
const COMMON: Opts = {
  profile: { type: 'string', short: 'p' },
  json: { type: 'boolean' },
  verbose: { type: 'boolean', short: 'v' },
  help: { type: 'boolean', short: 'h' },
};

export function parse(argv: string[], options: Opts) {
  try {
    return parseArgs({
      args: argv,
      options: { ...COMMON, ...options },
      allowPositionals: true,
      strict: true,
    });
  } catch (e) {
    throw new UsageError((e as Error).message.replace(/^.*?: /, '').split('\n')[0]!);
  }
}

function needWrite(ctx: Ctx): void {
  requireWrite(readMeta(ctx.profile).meta.rights);
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

async function withSession<T>(
  ctx: Ctx,
  fn: (s: Session) => Promise<T>,
  opts: OpenOptions = {}
): Promise<T> {
  const open = ctx.open ?? openSession;
  const s = await open(ctx.profile, {
    onEvent: ctx.verbose ? (m) => ctx.io.err(`budgero: ${m}`) : undefined,
    fetcher: ctx.fetcher as typeof fetch | undefined,
    ...opts,
  });
  ctx.active = s;
  try {
    return await fn(s);
  } finally {
    ctx.active = undefined;
    await s.close();
  }
}

/** withSession, with `s.client` working in the budget `--budget` names (else the profile's default). */
function inBudget<T>(ctx: Ctx, fn: (s: Session) => Promise<T>): Promise<T> {
  return withSession(ctx, async (s) => {
    const { client } = await budgetClient(s.client, s.meta, ctx.budget);
    return fn({ ...s, client });
  });
}

function printWrite(ctx: Ctx, r: actions.ActionResult, what: string): void {
  if (ctx.json) return ctx.io.out(JSON.stringify(r));
  const ids = r.transfer
    ? ` (ids ${r.transfer.sourceId} and ${r.transfer.destinationId})`
    : r.id !== undefined
      ? ` (id ${r.id})`
      : '';
  ctx.io.out(`${what}${ids}.`);
  if (r.warning) ctx.io.err(`Note: ${r.warning}`);
  if (r.state === 'pending')
    ctx.io.err(
      'Saved on this device; the server has not confirmed it yet. It syncs the next time budgero runs.'
    );
}

// ---- connect / disconnect / status ----------------------------------------------------------------

export async function cmdConnect(ctx: Ctx, argv: string[]): Promise<void> {
  const { values, positionals } = parse(argv, {
    code: { type: 'string' },
    server: { type: 'string' },
    force: { type: 'boolean' },
  });
  const dir = profileDir(ctx.profile);
  const sup = readSupervisorFile(dir);
  if (sup && isAlive(sup.pid))
    throw new CliError(
      `budgero is running for this profile (pid ${sup.pid})`,
      'stop `budgero serve`/`budgero mcp` first'
    );
  if (existsSync(join(dir, FILES.meta)) && !values.force && !ctx.io.isTTY)
    throw new CliError(
      `profile "${ctx.profile}" is already connected`,
      'pass --force to replace it, or --profile <name>'
    );
  if (existsSync(join(dir, FILES.meta)) && !values.force) {
    const { meta } = readMeta(ctx.profile);
    if (
      !(await confirm(
        ctx.io,
        `Profile "${ctx.profile}" is connected to "${meta.spaceName}". Replace it?`
      ))
    )
      throw new CliError('cancelled');
  }
  let code = str(values.code) ?? positionals[0] ?? process.env.BUDGERO_PAIRING_CODE;
  if (!code) {
    ctx.io.err(
      'In Budgero open Settings → Access keys → Connect a device, then type the code shown there.'
    );
    code = await promptHidden(ctx.io, 'Pairing code: ');
  }
  normalizeCode(code); // fail fast before 600k PBKDF2 rounds
  const server = apiBaseFrom(str(values.server) ?? process.env.BUDGERO_SERVER ?? DEFAULT_SERVER);
  const { lookupId, encKey } = await deriveFromCode(code);
  const ciphertext = await fetchPairing(server, lookupId, ctx.fetcher);
  const bundle = decryptBundle(ciphertext, encKey);
  let apiUrl = bundle.apiUrl.replace(/\/+$/, '');
  let self;
  try {
    self = await checkAccessKey(apiUrl, bundle.accessKey, ctx.fetcher);
  } catch (e) {
    // the app's own URL may not be reachable from here (e.g. a LAN name); the one we paired through is
    if (apiUrl === server || !(e instanceof CliError) || !e.message.startsWith('cannot reach'))
      throw e;
    self = await checkAccessKey(server, bundle.accessKey, ctx.fetcher);
    apiUrl = server;
  }
  if (self.accessKey.spaceId && self.accessKey.spaceId !== bundle.spaceId)
    throw new CliError('the access key belongs to another space than the bundle says');
  const rights = self.accessKey.rights ?? bundle.rights;
  const { meta } = writeProfile(
    ctx.profile,
    {
      ...bundle,
      rights,
      allowDestructive: self.accessKey.allowDestructive ?? bundle.allowDestructive,
    },
    apiUrl,
    self.accessKey.id
  );
  if (ctx.json) return ctx.io.out(JSON.stringify({ profile: ctx.profile, ...meta }));
  ctx.io.out(`Connected to "${meta.spaceName}" (${new URL(apiUrl).host}).`);
  ctx.io.out(
    `Default budget: "${meta.budgetName}". The space's other budgets work too: budgero budgets, then --budget <name>.`
  );
  ctx.io.out(
    `Access: ${meta.rights === 'write' ? 'read and write' : 'read only'}${meta.rights === 'write' ? (meta.allowDestructive ? ', deletes allowed' : ', no deletes') : ''}. Key: "${meta.keyName}". Profile: ${ctx.profile}.`
  );
  ctx.io.out('Try: budgero budget');
}

export async function cmdDisconnect(ctx: Ctx, argv: string[]): Promise<void> {
  parse(argv, {});
  const { dir, meta } = readMeta(ctx.profile);
  const sup = readSupervisorFile(dir);
  if (sup && isAlive(sup.pid))
    throw new CliError(`budgero is running for this profile (pid ${sup.pid})`, 'stop it first');
  rmSync(dir, { recursive: true, force: true });
  if (ctx.json) return ctx.io.out(JSON.stringify({ profile: ctx.profile, disconnected: true }));
  ctx.io.out(`Removed profile "${ctx.profile}" and its local data.`);
  ctx.io.out(
    `The access key "${meta.keyName}" still exists: revoke it in Budgero (Settings → Access keys).`
  );
}

const NOT_SETTLING = new Set(['bootstrapping', 'restoring', 'not_configured']);

export async function cmdStatus(ctx: Ctx, argv: string[]): Promise<void> {
  const { values } = parse(argv, { log: { type: 'boolean' }, lines: { type: 'string' } });
  if (values.log) {
    const text = readTextOrUndefined(join(profileDir(ctx.profile), FILES.log)) ?? '';
    const n = Number(str(values.lines) ?? 50);
    ctx.io.out(text.trimEnd().split('\n').slice(-n).join('\n') || '(no worker log yet)');
    return;
  }
  const { dir: profileDirPath, meta: stored } = readMeta(ctx.profile);
  const meta = await refreshSpaceName(profileDirPath, stored); // the space may have been renamed in the app
  // a worker that cannot reach the server stays in bootstrapping: report it after a short wait
  const giveUpAt = Date.now() + 10_000;
  const { status, budgets } = await withSession(
    ctx,
    async (s) => {
      const st = await s.client.status();
      // reads answer only in live; elsewhere status shows what the profile knows
      const list =
        st.state === 'live'
          ? await listBudgets(s.client, meta.budgetId).catch(() => undefined)
          : undefined;
      return { status: st, budgets: list };
    },
    { accept: (st: WorkerStatus) => !NOT_SETTLING.has(st.state) || Date.now() > giveUpAt }
  );
  const others = (budgets ?? []).filter((b) => !b.isDefault).map((b) => b.name);
  const defaultName = budgets?.find((b) => b.isDefault)?.name ?? meta.budgetName;
  const versions = {
    server: status.serverVersion ?? status.versions?.server ?? null,
    bundled: status.bundledVersion ?? status.versions?.bundled ?? null,
  };
  if (ctx.json)
    return ctx.io.out(
      JSON.stringify({
        profile: ctx.profile,
        ...meta,
        ...(budgets ? { budgets } : {}),
        cliVersion: VERSION,
        worker: status,
      })
    );
  const lines = [
    `Profile:   ${ctx.profile} (${listProfiles().length} connected)`,
    `Space:     ${meta.spaceName}`,
    `Budget:    ${defaultName} (default)${others.length ? `; also ${others.join(', ')} (use --budget)` : ''}`,
    `Server:    ${new URL(meta.apiUrl).host}${versions.server ? ` (v${versions.server})` : ''}`,
    `Access:    ${meta.rights === 'write' ? `read and write${meta.allowDestructive ? ', deletes allowed' : ', no deletes'}` : 'read only'} (key "${meta.keyName}")`,
    `State:     ${status.state}${status.reason ? ` (${status.reason})` : ''}${status.state === 'bootstrapping' ? ' (still syncing, or the server is unreachable: see budgero status --log)' : ''}`,
    `Unsynced:  ${status.outbox_size ?? 0} change(s)`,
    `Version:   budgero ${VERSION}${versions.bundled ? `, worker ${versions.bundled}` : ''}`,
  ];
  if (status.state === 'halted') {
    const { hint } = haltError(status.reason);
    if (hint) lines.push(`Fix:       ${hint}`);
  }
  if (versions.server && versions.bundled && versions.server !== versions.bundled)
    lines.push(
      'Note:      the server runs another version; if something fails, run npx budgero@latest'
    );
  ctx.io.out(lines.join('\n'));
}

// ---- reads ----------------------------------------------------------------------------------------

export async function cmdAccounts(ctx: Ctx, argv: string[]): Promise<void> {
  const { values } = parse(argv, { all: { type: 'boolean' } });
  const rows = await inBudget(ctx, async (s) =>
    (await new Lookup(s.client).listAccounts()).map(accountView)
  );
  const shown = rows.filter((a) => values.all || !a.closed);
  if (ctx.json) return ctx.io.out(JSON.stringify(shown));
  const money = formatDecimal;
  ctx.io.out(
    table(shown, [
      { title: 'ID', value: (a) => String(a.id), align: 'right' },
      { title: 'Account', value: (a) => a.name, max: 32 },
      { title: 'Type', value: (a) => a.type },
      { title: 'Budget', value: (a) => (a.onBudget ? 'on' : 'off') },
      { title: 'Balance', value: (a) => money(a.balance), align: 'right' },
      { title: 'Cleared', value: (a) => money(a.clearedBalance), align: 'right' },
      { title: 'Cur', value: (a) => a.currency },
      ...(values.all
        ? [{ title: 'Closed', value: (a: { closed: boolean }) => (a.closed ? 'yes' : '') }]
        : []),
    ])
  );
}

export async function cmdCategories(ctx: Ctx, argv: string[]): Promise<void> {
  parse(argv, {});
  const rows = await inBudget(ctx, (s) => new Lookup(s.client).listCategories());
  if (ctx.json) return ctx.io.out(JSON.stringify(rows));
  ctx.io.out(
    table(rows, [
      { title: 'ID', value: (c) => String(c.id), align: 'right' },
      { title: 'Group', value: (c) => c.group, max: 28 },
      { title: 'Category', value: (c) => c.name, max: 36 },
    ])
  );
}

export async function cmdBudget(ctx: Ctx, argv: string[]): Promise<void> {
  const { values, positionals } = parse(argv, { month: { type: 'string', short: 'm' } });
  const month = assertMonth(str(values.month) ?? positionals[0] ?? thisMonth());
  const view = await inBudget(ctx, async (s) =>
    monthView(
      await s.client.get<RawMonth>(`/v1/months/${month}`),
      await new Lookup(s.client).budgetCurrency()
    )
  );
  if (ctx.json) return ctx.io.out(JSON.stringify(view));
  const money = formatDecimal;
  type Row = {
    name: string;
    assigned: number;
    activity: number;
    available: number;
    group?: boolean;
  };
  const rows: Row[] = [];
  for (const g of view.groups) {
    rows.push({ ...g, name: g.name.toUpperCase(), group: true });
    for (const c of g.categories) rows.push({ ...c, name: `  ${c.name}` });
  }
  ctx.io.out(`${view.month}   Ready to Assign: ${money(view.readyToAssign)}`);
  ctx.io.out(`${view.explanation}\n`);
  ctx.io.out(
    table(rows, [
      { title: 'Category', value: (r) => r.name, max: 40 },
      { title: 'Assigned', value: (r) => money(r.assigned), align: 'right' },
      { title: 'Activity', value: (r) => money(r.activity), align: 'right' },
      { title: 'Available', value: (r) => money(r.available), align: 'right' },
    ])
  );
}

// ---- budgets --------------------------------------------------------------------------------------

export async function cmdBudgets(ctx: Ctx, argv: string[]): Promise<void> {
  parse(argv, {});
  const rows = await withSession(ctx, (s) => listBudgets(s.client, s.meta.budgetId));
  if (ctx.json) return ctx.io.out(JSON.stringify(rows));
  ctx.io.out(
    table(rows, [
      { title: 'ID', value: (b) => String(b.id), align: 'right' },
      { title: 'Budget', value: (b) => b.name, max: 40 },
      { title: 'Cur', value: (b) => b.currency ?? '' },
      { title: 'Default', value: (b) => (b.isDefault ? 'yes' : '') },
    ])
  );
  if (rows.length > 1)
    ctx.io.err(
      'Use another budget with --budget <name|id>, or make it the default: budgero use <name|id>'
    );
}

export async function cmdUse(ctx: Ctx, argv: string[]): Promise<void> {
  const { positionals } = parse(argv, {});
  const query = positionals[0];
  if (!query || positionals.length > 1) throw new UsageError('usage: budgero use <budget name|id>');
  const { dir } = readMeta(ctx.profile);
  const b = await withSession(ctx, (s) => findBudget(s.client, s.meta.budgetId, query));
  const meta = setDefaultBudget(dir, b);
  // commands send the budget with every request, so they follow at once; a running MCP server read it at start
  const sup = readSupervisorFile(dir);
  const mcpRunning = sup && isAlive(sup.pid) && sup.kind === 'mcp';
  if (ctx.json)
    return ctx.io.out(
      JSON.stringify({ profile: ctx.profile, budgetId: meta.budgetId, budgetName: meta.budgetName })
    );
  ctx.io.out(`Default budget is now "${meta.budgetName}" (id ${meta.budgetId}).`);
  if (mcpRunning)
    ctx.io.err(
      `The running \`budgero mcp\` (pid ${sup.pid}) keeps its default budget until you restart it.`
    );
}

// ---- tx -------------------------------------------------------------------------------------------

/** --month M or --since/--until. */
function dateRange(values: Record<string, unknown>): { since?: string; until?: string } {
  const month = str(values.month);
  if (month) assertMonth(month);
  const since = month ? `${month}-01` : str(values.since);
  const until = month ? lastDay(month) : str(values.until);
  assertRange(since, until);
  return { since, until };
}

function paging(values: Record<string, unknown>, def: number): { limit: number; offset: number } {
  const limit = Number(str(values.limit) ?? def);
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
    throw new UsageError('--limit must be 1-1000');
  const offset = Number(str(values.offset) ?? 0);
  if (!Number.isInteger(offset) || offset < 0) throw new UsageError('--offset must be 0 or more');
  return { limit, offset };
}

const filterAmount = (text: string | undefined) =>
  text === undefined ? undefined : parseDecimal(text, { allowZero: true });

const txTable = (rows: TransactionView[]) =>
  table(rows, [
    { title: 'ID', value: (t) => String(t.id), align: 'right' },
    { title: 'Date', value: (t) => t.date },
    { title: 'Account', value: (t) => t.account ?? '', max: 18 },
    {
      title: 'Payee',
      value: (t) => (t.transferAccount ? `→ ${t.transferAccount}` : (t.payee ?? '')),
      max: 24,
    },
    { title: 'Category', value: (t) => t.category ?? '', max: 22 },
    { title: 'Amount', value: (t) => formatDecimal(t.amount), align: 'right' },
    { title: 'C', value: (t) => (t.reconciled ? 'R' : t.cleared ? 'c' : '') },
    { title: 'Memo', value: (t) => t.memo, max: 30 },
  ]);

async function txList(ctx: Ctx, argv: string[]): Promise<void> {
  const { values } = parse(argv, {
    month: { type: 'string', short: 'm' },
    since: { type: 'string' },
    until: { type: 'string' },
    account: { type: 'string', short: 'a' },
    category: { type: 'string', short: 'c' },
    payee: { type: 'string' },
    query: { type: 'string', short: 'q' },
    amount: { type: 'string' },
    min: { type: 'string' },
    max: { type: 'string' },
    inflow: { type: 'boolean' },
    outflow: { type: 'boolean' },
    status: { type: 'string' },
    limit: { type: 'string', short: 'n' },
    offset: { type: 'string' },
  });
  const range = dateRange(values);
  const { limit, offset } = paging(values, 50);
  if (values.inflow && values.outflow)
    throw new UsageError('--inflow and --outflow exclude each other');
  const filters = {
    query: checkQuery(str(values.query)),
    amount: filterAmount(str(values.amount)),
    min: filterAmount(str(values.min)),
    max: filterAmount(str(values.max)),
    direction: values.inflow
      ? ('inflow' as const)
      : values.outflow
        ? ('outflow' as const)
        : undefined,
    status: checkStatus(str(values.status)),
  };
  const r = await inBudget(ctx, (s) =>
    listTransactions(s.client, new Lookup(s.client), {
      ...range,
      ...filters,
      account: str(values.account),
      category: str(values.category),
      payee: str(values.payee),
      limit,
      offset,
    })
  );
  const { transactions: rows, total } = r;
  if (ctx.json) return ctx.io.out(JSON.stringify(rows));
  if (rows.length === 0)
    return ctx.io.out(
      total > 0 ? `No transactions past ${offset} (there are ${total}).` : 'No transactions.'
    );
  ctx.io.out(txTable(rows));
  if (offset > 0 || total > rows.length)
    ctx.io.out(
      `Showing ${offset + 1}–${offset + rows.length} of ${total}.${r.hasMore ? ` Next: --offset ${offset + rows.length}` : ''}`
    );
}

async function txDuplicates(ctx: Ctx, argv: string[]): Promise<void> {
  const { values } = parse(argv, {
    month: { type: 'string', short: 'm' },
    since: { type: 'string' },
    until: { type: 'string' },
    account: { type: 'string', short: 'a' },
    days: { type: 'string' },
    limit: { type: 'string', short: 'n' },
    offset: { type: 'string' },
  });
  const range = dateRange(values);
  const { limit, offset } = paging(values, 50);
  const daysText = str(values.days);
  if (daysText !== undefined && !/^\d+$/.test(daysText))
    throw new UsageError(`--days must be a whole number from 0 to ${DUPLICATE_DAYS_MAX}`);
  const days = checkDays(daysText === undefined ? undefined : Number(daysText));
  const within = `same account and amount within ${days} day${days === 1 ? '' : 's'}`;
  const r = await inBudget(ctx, (s) =>
    findDuplicates(s.client, new Lookup(s.client), {
      ...range,
      account: str(values.account),
      days,
      limit,
      offset,
    })
  );
  if (ctx.json) return ctx.io.out(JSON.stringify(r.groups));
  if (r.groups.length === 0)
    return ctx.io.out(
      r.total > 0
        ? `No groups past ${offset} (there are ${r.total}).`
        : `No possible duplicates (${within}).`
    );
  r.groups.forEach((g, i) => {
    if (i) ctx.io.out('');
    ctx.io.out(
      `${g.account ?? g.accountId}: ${formatDecimal(g.amount)} × ${g.transactions.length}`
    );
    ctx.io.out(txTable(g.transactions));
  });
  ctx.io.out(
    `\n${r.total} group${r.total === 1 ? '' : 's'} of possible duplicates (${within}).${r.hasMore ? ` Next: --offset ${offset + r.groups.length}` : ''} Nothing was changed.`
  );
}

const TX_FIELDS: Opts = {
  account: { type: 'string', short: 'a' },
  category: { type: 'string', short: 'c' },
  payee: { type: 'string' },
  date: { type: 'string', short: 'd' },
  memo: { type: 'string' },
  inflow: { type: 'boolean' },
  outflow: { type: 'boolean' },
  cleared: { type: 'boolean' },
};

async function txAdd(ctx: Ctx, argv: string[]): Promise<void> {
  const { values, positionals } = parse(argv, TX_FIELDS);
  const [amountText, payee, ...rest] = positionals;
  if (!amountText)
    throw new UsageError(
      'usage: budgero tx add <amount> [payee] --account <account> [--category <category>]'
    );
  if (rest.length)
    throw new UsageError(`unexpected argument "${rest[0]}" (quote a payee with spaces)`);
  const account = str(values.account);
  if (!account) throw new UsageError('--account is required');
  if (values.inflow && values.outflow)
    throw new UsageError('--inflow and --outflow exclude each other');
  const amount = parseDecimal(amountText);
  needWrite(ctx);
  const r = await inBudget(ctx, (s) =>
    actions.addTransaction(s.client, new Lookup(s.client), {
      account,
      amount,
      direction: values.inflow ? 'inflow' : 'outflow',
      payee: str(values.payee) ?? payee,
      category: str(values.category),
      date: str(values.date),
      memo: str(values.memo),
      cleared: values.cleared === true ? true : undefined,
    })
  );
  printWrite(ctx, r, `Added ${values.inflow ? 'inflow' : 'outflow'} ${showDecimal(amount)}`);
}

async function txEdit(ctx: Ctx, argv: string[]): Promise<void> {
  const { values, positionals } = parse(argv, {
    ...TX_FIELDS,
    amount: { type: 'string' },
    uncleared: { type: 'boolean' },
  });
  const id = Number(positionals[0]);
  if (!Number.isSafeInteger(id) || id < 1)
    throw new UsageError('usage: budgero tx edit <id> [--amount 12.50] [--payee ...]');
  if (values.inflow && values.outflow)
    throw new UsageError('--inflow and --outflow exclude each other');
  if (values.cleared && values.uncleared)
    throw new UsageError('--cleared and --uncleared exclude each other');
  const amountText = str(values.amount);
  needWrite(ctx);
  const r = await inBudget(ctx, (s) =>
    actions.updateTransaction(s.client, new Lookup(s.client), {
      id,
      amount: amountText === undefined ? undefined : parseDecimal(amountText, { allowZero: true }),
      direction: values.inflow ? 'inflow' : values.outflow ? 'outflow' : undefined,
      payee: str(values.payee),
      category: str(values.category),
      account: str(values.account),
      date: str(values.date),
      memo: str(values.memo),
      cleared: values.cleared ? true : values.uncleared ? false : undefined,
    })
  );
  printWrite(ctx, r, `Updated transaction ${id}`);
}

async function txDelete(ctx: Ctx, argv: string[]): Promise<void> {
  const { values, positionals } = parse(argv, { yes: { type: 'boolean', short: 'y' } });
  const id = Number(positionals[0]);
  if (!Number.isSafeInteger(id) || id < 1)
    throw new UsageError('usage: budgero tx delete <id> [--yes]');
  const { meta } = readMeta(ctx.profile);
  requireWrite(meta.rights);
  if (!meta.allowDestructive)
    throw new CliError(
      'this access key does not allow deletes',
      'make a key with "allow deletes" in Budgero and run `budgero connect`'
    );
  if (!values.yes) {
    if (!ctx.io.isTTY) throw new UsageError('pass --yes to delete without a prompt');
    if (!(await confirm(ctx.io, `Delete transaction ${id}?`))) throw new CliError('cancelled');
  }
  const r = await inBudget(ctx, (s) => actions.deleteTransaction(s.client, id));
  const others = (r.deleted ?? []).filter((x) => x !== id);
  printWrite(
    ctx,
    r,
    others.length
      ? `Deleted transaction ${id} and ${others.length === 1 ? 'the other side of its transfer' : 'its linked transactions'} (${others.join(', ')})`
      : `Deleted transaction ${id}`
  );
}

export async function cmdTx(ctx: Ctx, argv: string[]): Promise<void> {
  const [sub, ...rest] = argv;
  switch (sub) {
    case 'list':
    case 'ls':
      return txList(ctx, rest);
    case 'add':
      return txAdd(ctx, rest);
    case 'edit':
      return txEdit(ctx, rest);
    case 'delete':
    case 'rm':
      return txDelete(ctx, rest);
    case 'duplicates':
    case 'dupes':
      return txDuplicates(ctx, rest);
    case undefined:
      return txList(ctx, []);
    default:
      throw new UsageError(`unknown tx command "${sub}" (list, duplicates, add, edit, delete)`);
  }
}

// ---- money moves ----------------------------------------------------------------------------------

export async function cmdTransfer(ctx: Ctx, argv: string[]): Promise<void> {
  const { values, positionals } = parse(argv, {
    from: { type: 'string', short: 'f' },
    to: { type: 'string', short: 't' },
    'to-amount': { type: 'string' },
    date: { type: 'string', short: 'd' },
    memo: { type: 'string' },
    category: { type: 'string', short: 'c' },
  });
  const from = str(values.from);
  const to = str(values.to);
  if (!positionals[0] || !from || !to)
    throw new UsageError('usage: budgero transfer <amount> --from <account> --to <account>');
  const amount = parseDecimal(positionals[0]);
  const toAmountText = str(values['to-amount']);
  needWrite(ctx);
  const r = await inBudget(ctx, (s) =>
    actions.addTransfer(s.client, new Lookup(s.client), {
      from,
      to,
      amount,
      toAmount: toAmountText === undefined ? undefined : parseDecimal(toAmountText),
      date: str(values.date),
      memo: str(values.memo),
      category: str(values.category),
    })
  );
  printWrite(ctx, r, `Transferred ${showDecimal(amount)} from ${from} to ${to}`);
}

const OVER: Opts = {
  month: { type: 'string', short: 'm' },
  'allow-over-assign': { type: 'boolean' },
  'allow-overspend': { type: 'boolean' },
};

export async function cmdAssign(ctx: Ctx, argv: string[]): Promise<void> {
  const { values, positionals } = parse(argv, {
    ...OVER,
    category: { type: 'string', short: 'c' },
  });
  const category = str(values.category) ?? positionals[1];
  if (!positionals[0] || !category)
    throw new UsageError('usage: budgero assign <amount> --category <category> [--month YYYY-MM]');
  const amount = parseDecimal(positionals[0], { allowZero: true });
  const month = assertMonth(str(values.month) ?? thisMonth());
  needWrite(ctx);
  const r = await inBudget(ctx, (s) =>
    actions.assign(s.client, new Lookup(s.client), {
      month,
      category,
      amount,
      allowOverAssign: values['allow-over-assign'] === true,
      allowOverspend: values['allow-overspend'] === true,
    })
  );
  printWrite(ctx, r, `Assigned ${showDecimal(amount)} to ${category} for ${month}`);
}

export async function cmdMove(ctx: Ctx, argv: string[]): Promise<void> {
  const { values, positionals } = parse(argv, {
    ...OVER,
    from: { type: 'string', short: 'f' },
    to: { type: 'string', short: 't' },
  });
  const from = str(values.from);
  const to = str(values.to);
  if (!positionals[0] || !from || !to)
    throw new UsageError(
      'usage: budgero move <amount> --from <category|rta> --to <category|rta> [--month YYYY-MM]'
    );
  const amount = parseDecimal(positionals[0]);
  const month = assertMonth(str(values.month) ?? thisMonth());
  needWrite(ctx);
  const r = await inBudget(ctx, (s) =>
    actions.move(s.client, new Lookup(s.client), {
      month,
      from,
      to,
      amount,
      allowOverAssign: values['allow-over-assign'] === true,
      allowOverspend: values['allow-overspend'] === true,
    })
  );
  printWrite(ctx, r, `Moved ${showDecimal(amount)} from ${from} to ${to} in ${month}`);
}

// ---- long-running ---------------------------------------------------------------------------------

function untilSignal(): Promise<void> {
  return new Promise((resolve) => {
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
  });
}

const HALT_POLL_MS = 2000;

/**
 * Resolves with the error once the worker halts (a revoked key, a removed space, …) or stops for good:
 * a halted worker never recovers by itself, so `serve` reports it and exits instead of idling.
 */
async function untilHalted(s: Session, stopped: () => boolean): Promise<CliError> {
  while (!stopped()) {
    await new Promise((r) => setTimeout(r, HALT_POLL_MS).unref());
    if (s.supervisor?.failure) return s.supervisor.failure;
    const st = await s.client.status().catch(() => undefined);
    if (st?.state === 'halted') return haltError(st.reason);
  }
  return new CliError('stopped');
}

export async function cmdServe(ctx: Ctx, argv: string[]): Promise<void> {
  parse(argv, {});
  const s = await (ctx.open ?? openSession)(ctx.profile, {
    persistent: true,
    kind: 'serve',
    noWait: true,
    onEvent: (m) => ctx.io.err(`budgero: ${m}`),
  });
  ctx.active = s;
  ctx.io.err(
    `Keeping Budgero in sync for "${s.meta.spaceName}", every budget (profile ${ctx.profile}). Ctrl-C to stop.`
  );
  void s.supervisor
    ?.waitReady({ timeoutMs: 24 * 3600_000 })
    .then(() => ctx.io.err('Live. Other budgero commands and `budgero mcp` now use this worker.'))
    .catch(() => undefined); // a halt is reported below
  let stopped = false;
  const halt = await Promise.race([
    untilSignal().then(() => undefined),
    untilHalted(s, () => stopped),
  ]);
  stopped = true;
  if (!halt) ctx.io.err('Stopping…');
  ctx.active = undefined;
  await s.close();
  if (halt) throw halt;
}

export async function cmdMcp(ctx: Ctx, argv: string[]): Promise<void> {
  const { values, positionals } = parse(argv, {
    http: { type: 'boolean' },
    port: { type: 'string' },
    'new-token': { type: 'boolean' },
    stdio: { type: 'boolean' },
  });
  // `--http 8790` arrives as --http plus a positional
  const portText = str(values.port) ?? (values.http ? positionals[0] : undefined);
  // stdio mode run by hand in a terminal: an AI app should start it, so explain how instead of
  // waiting silently for JSON-RPC (an app's pipes are never a TTY; --stdio forces the server)
  if (!values.http && portText === undefined && !values.stdio && ctx.io.isTTY) {
    ctx.io.err(mcpSetupHelp(ctx.profile));
    return;
  }
  const port = portText === undefined ? DEFAULT_HTTP_PORT : Number(portText);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new UsageError(`invalid port "${portText}"`);
  const s = await (ctx.open ?? openSession)(ctx.profile, {
    persistent: true,
    kind: 'mcp',
    noWait: true,
    onEvent: (m) => ctx.io.err(`budgero: ${m}`), // stderr only: stdout is the protocol in stdio mode
  });
  ctx.active = s;
  const ensureReady = async () => {
    if (s.supervisor) await s.supervisor.waitReady({ timeoutMs: 60_000 });
    else {
      const st = await s.client.status();
      if (st.state !== 'live')
        throw new CliError(`Budgero is not ready (state: ${st.state})`, 'try again in a moment');
    }
  };
  const mctx = {
    meta: s.meta,
    client: s.client,
    ensureReady,
    version: VERSION,
    defaultBudget: ctx.budget,
  };
  try {
    if (!values.http && portText === undefined) {
      const { closed } = await runStdio(mctx);
      await Promise.race([closed, untilSignal()]);
    } else {
      const token = httpToken(s.dir, values['new-token'] === true);
      const http = await startHttp(mctx, port, token);
      const addr = http.address();
      const bound = typeof addr === 'object' && addr ? addr.port : port;
      const tools = [
        ...TOOL_NAMES.read,
        ...(s.meta.rights === 'write' ? TOOL_NAMES.write : []),
        ...(s.meta.rights === 'write' && s.meta.allowDestructive ? TOOL_NAMES.destructive : []),
      ];
      ctx.io.out(
        `Budgero MCP server (Streamable HTTP) for "${s.meta.spaceName}" (default budget "${ctx.budget ?? s.meta.budgetName}")`
      );
      ctx.io.out(`  URL:    http://127.0.0.1:${bound}/mcp`);
      ctx.io.out(`  Header: Authorization: Bearer ${token}`);
      ctx.io.out(`  Tools:  ${tools.join(', ')}`);
      ctx.io.out(
        'The token stays the same across restarts (--new-token makes a new one). Ctrl-C to stop.'
      );
      await untilSignal();
      await new Promise<void>((r) => http.close(() => r()));
    }
  } finally {
    ctx.active = undefined;
    await s.close();
  }
}

/** What `budgero mcp` prints when started by hand: how an AI app should start it instead. */
export function mcpSetupHelp(profile: string): string {
  const args = [
    '-y',
    'budgero@latest',
    'mcp',
    ...(profile === 'default' ? [] : ['--profile', profile]),
  ];
  const cmd = `npx ${args.join(' ')}`;
  return [
    'budgero mcp is an MCP server: your AI app starts it and talks to it over stdin/stdout.',
    'Do not run it by hand. Add it to your app once, then restart the app:',
    '',
    'Config file (Claude Desktop, Cursor, Windsurf; VS Code and Zed use other keys, see the README):',
    JSON.stringify({ mcpServers: { budgero: { command: 'npx', args } } }, null, 2)
      .split('\n')
      .map((l) => `  ${l}`)
      .join('\n'),
    '',
    'Command line:',
    `  Claude Code:  claude mcp add budgero -- ${cmd}`,
    `  Codex:        codex mcp add budgero -- ${cmd}`,
    `  Gemini CLI:   gemini mcp add budgero ${cmd}`,
    '',
    'Apps that connect over HTTP instead: budgero mcp --http (prints a local URL and a token).',
    'To start the stdio server here anyway: budgero mcp --stdio',
  ].join('\n');
}
