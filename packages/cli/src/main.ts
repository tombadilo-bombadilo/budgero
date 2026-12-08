import * as c from './commands.js';
import { processIo, type Io } from './io.js';
import { checkProfileName, CliError, DEFAULT_PROFILE, UsageError } from './paths.js';

export const HELP = `budgero ${c.VERSION}: your Budgero budget from the terminal, and an MCP server for AI agents

Usage: budgero <command> [options]

Connect
  connect [--code CODE] [--server URL]   pair with a code from Budgero (Settings → Access keys)
  disconnect                             remove this profile and its local data
  status [--log]                         connection, sync state, versions (--log: worker log)
  budgets                                the budgets of the space (one connection covers all)
  use <budget>                           make another budget of the space the default

Read
  budget [--month YYYY-MM]               the month: Ready to Assign, assigned, activity, available
  accounts [--all]                       accounts and balances (--all: with closed ones)
  categories                             categories and their ids
  tx list [--month M | --since D --until D] [--account A] [--category C] [--payee P] [--limit N]
          [-q TEXT] [--amount X | --min X --max X] [--inflow|--outflow] [--status S]
                                         -q searches payee, memo, split lines, transfer, category,
                                         account and bank references (all words must match);
                                         amounts are sizes in the account's currency;
                                         --status uncleared, cleared (not reconciled) or reconciled
  tx duplicates [--days N] [--account A] [--month M | --since D --until D]
                                         possible double entries: same account and amount,
                                         dates within N days (default 3, max 14); changes nothing

Write (needs a read+write key)
  tx add <amount> [payee] --account A [--category C] [--date D] [--memo M] [--inflow] [--cleared]
  tx edit <id> [--amount X] [--inflow|--outflow] [--payee P] [--category C] [--account A]
               [--date D] [--memo M] [--cleared|--uncleared]
  tx delete <id> [--yes]                 (needs a key that allows deletes)
  transfer <amount> --from A --to B [--to-amount X] [--date D] [--memo M]
  assign <amount> --category C [--month M]          set the month's assigned total
  move <amount> --from C|rta --to C|rta [--month M] move money between categories / Ready to Assign
     assign and move take --allow-over-assign and --allow-overspend

Run
  serve                                  keep a sync worker running; other commands use it
  mcp [--http [PORT]] [--new-token]      MCP server for AI apps (they start it; run by hand for setup help)

Options (any command)
  -p, --profile NAME   connection to use (default "default"; one per space)
  -b, --budget NAME    budget of the space to use, name or id (default: see budgero budgets)
      --json           machine-readable output (amounts as decimal numbers)
  -v, --verbose        show worker restarts
  -h, --help

Amounts are plain decimals in the account's or budget's currency: 12, 12.5, 12.50, with at most the
decimals the currency has (2 for most, 0 for JPY, 8 for crypto).
Accounts and categories take a name, a unique start of a name, an id, or "Group/Category".
Config lives in $BUDGERO_HOME or ~/.config/budgero (Windows: %APPDATA%\\budgero).`;

const COMMANDS: Record<string, (ctx: c.Ctx, argv: string[]) => Promise<void>> = {
  connect: c.cmdConnect,
  disconnect: c.cmdDisconnect,
  status: c.cmdStatus,
  budgets: c.cmdBudgets,
  use: c.cmdUse,
  accounts: c.cmdAccounts,
  categories: c.cmdCategories,
  budget: c.cmdBudget,
  tx: c.cmdTx,
  transactions: c.cmdTx,
  transfer: c.cmdTransfer,
  assign: c.cmdAssign,
  move: c.cmdMove,
  serve: c.cmdServe,
  mcp: c.cmdMcp,
};

/** Pulls the global flags out of argv wherever they are; the rest goes to the command. */
export function splitGlobals(argv: string[]): {
  rest: string[];
  profile: string;
  budget?: string;
  json: boolean;
  verbose: boolean;
  help: boolean;
  version: boolean;
} {
  const rest: string[] = [];
  let profile = process.env.BUDGERO_PROFILE || DEFAULT_PROFILE;
  let budget: string | undefined;
  let json = false;
  let verbose = false;
  let help = false;
  let version = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--') {
      rest.push(...argv.slice(i));
      break;
    }
    if (a === '--profile' || a === '-p') {
      const v = argv[++i];
      if (v === undefined) throw new UsageError('--profile needs a name');
      profile = v;
    } else if (a.startsWith('--profile=')) profile = a.slice('--profile='.length);
    else if (a === '--budget' || a === '-b') {
      const v = argv[++i];
      if (v === undefined || v.trim() === '') throw new UsageError('--budget needs a name or id');
      budget = v;
    } else if (a.startsWith('--budget=')) {
      budget = a.slice('--budget='.length);
      if (budget.trim() === '') throw new UsageError('--budget needs a name or id');
    } else if (a === '--json') json = true;
    else if (a === '--verbose' || a === '-v') verbose = true;
    else if (a === '--help' || a === '-h') help = true;
    else if (a === '--version' || a === '-V') version = true;
    else rest.push(a);
  }
  return { rest, profile: checkProfileName(profile), budget, json, verbose, help, version };
}

export async function run(
  argv: string[],
  io: Io = processIo(),
  extra: Partial<c.Ctx> = {}
): Promise<number> {
  let ctx: c.Ctx | undefined;
  const stopActive = () => {
    void ctx?.active?.close().finally(() => process.exit(130));
  };
  try {
    const g = splitGlobals(argv);
    if (g.version) {
      io.out(c.VERSION);
      return 0;
    }
    const [name, ...rest] = g.rest;
    if (!name || name === 'help' || (g.help && !name)) {
      io.out(HELP);
      return name || g.help ? 0 : 2;
    }
    const cmd = COMMANDS[name];
    if (!cmd) throw new UsageError(`unknown command "${name}" (see budgero --help)`);
    if (g.help) {
      io.out(HELP);
      return 0;
    }
    ctx = {
      io,
      profile: g.profile,
      budget: g.budget,
      json: g.json,
      verbose: g.verbose,
      ...extra,
    };
    // serve/mcp handle signals themselves; one-off commands stop their worker on Ctrl-C
    if (name !== 'serve' && name !== 'mcp') {
      process.once('SIGINT', stopActive);
      process.once('SIGTERM', stopActive);
    }
    await cmd(ctx, rest);
    return 0;
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(`budgero: ${e.message}`);
      return 2;
    }
    if (e instanceof CliError) {
      io.err(`budgero: ${e.message}${e.hint ? `\n  ${e.hint}` : ''}`);
      return 1;
    }
    if ((e as Error)?.message === 'cancelled') {
      io.err('budgero: cancelled');
      return 130;
    }
    io.err(`budgero: unexpected error: ${(e as Error)?.stack ?? String(e)}`);
    return 1;
  } finally {
    process.off('SIGINT', stopActive);
    process.off('SIGTERM', stopActive);
  }
}
