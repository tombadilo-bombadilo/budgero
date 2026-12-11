// The MCP tools. Written for any MCP client: plain descriptions, decimal amounts, ids or names.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import * as actions from '../actions.js';
import type { ApiClient } from '../api.js';
import { budgetClient, findBudget, listBudgets } from '../budgets.js';
import { parseDecimal } from '../money.js';
import { CliError } from '../paths.js';
import type { ProfileMeta } from '../profile.js';
import {
  DUPLICATE_DAYS_DEFAULT,
  DUPLICATE_DAYS_MAX,
  findDuplicates,
  listTransactions,
  QUERY_MAX,
  STATUSES,
} from '../search.js';
import {
  accountView,
  assertDate,
  assertMonth,
  lastDay,
  Lookup,
  monthView,
  rtaView,
  thisMonth,
  type RawMonth,
} from '../views.js';

export interface McpContext {
  meta: ProfileMeta;
  client: ApiClient;
  /** Resolves once the worker is live (first call after start waits for the sync). */
  ensureReady: () => Promise<void>;
  version: string;
  /** `budgero mcp --budget X`: the budget tools use when they name none (else the profile's default). */
  defaultBudget?: string;
}

const month = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
  .describe('Month as YYYY-MM. Default: the current month.');
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe('Date as YYYY-MM-DD.');
const amount = z
  .union([z.number().nonnegative(), z.string().regex(/^\d+([.,]\d{1,8})?$/)])
  .describe(
    'A positive decimal amount in the currency of the account or budget, e.g. 12.5 means 12.50. No sign. At most the decimals the currency has: 2 for most (USD, EUR), 0 for JPY, 8 for crypto.'
  );
const ref = (what: string, listTool: string) =>
  z
    .union([z.number().int().positive(), z.string().min(1)])
    .describe(`${what}: its id (a number from ${listTool}) or its exact name.`);
const categoryRef = ref('Category', 'list_categories').describe(
  'Category: its id (a number from list_categories), its exact name, or "Group/Name" when two groups have a category with the same name.'
);
const direction = z
  .enum(['outflow', 'inflow'])
  .describe(
    '"outflow" = money leaving the account (spending, the default); "inflow" = money coming in (income, refund).'
  );

const text = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }],
});

// No budget or space name in a description: names change in the app while a server runs (finding 9).
const budget = z
  .union([z.number().int().positive(), z.string().min(1)])
  .optional()
  .describe(
    'Budget to use: its id or name from list_budgets. Default: the default budget (list_budgets marks it with isDefault). When the user names a budget (or a budget other than the default may be meant), call list_budgets first and pass it here.'
  );

interface Scope {
  lookup: Lookup;
  client: ApiClient;
  budget: { id: number; name: string };
}

/**
 * `budgero mcp --budget X` names the default by name or id; it is resolved to an id once, so a later rename
 * in the app does not lose it.
 */
const startDefault = new WeakMap<McpContext, Promise<number | undefined>>();
function defaultBudgetId(ctx: McpContext, client: ApiClient): Promise<number | undefined> {
  if (ctx.defaultBudget === undefined || ctx.defaultBudget === '')
    return Promise.resolve(undefined);
  let p = startDefault.get(ctx);
  if (!p) {
    p = findBudget(client, ctx.meta.budgetId, ctx.defaultBudget).then((b) => b.id);
    p.catch(() => startDefault.delete(ctx)); // a failed lookup is retried on the next call
    startDefault.set(ctx, p);
  }
  return p;
}

/** Runs a tool in the budget it names (else the default), reporting errors as tool errors. */
async function run(
  ctx: McpContext,
  budget: string | number | undefined,
  fn: (scope: Scope) => Promise<unknown>
) {
  try {
    await ctx.ensureReady();
    const base = ctx.client.forTransport('mcp');
    const scoped = await budgetClient(base, ctx.meta, budget ?? (await defaultBudgetId(ctx, base)));
    return text(await fn({ ...scoped, lookup: new Lookup(scoped.client) }));
  } catch (e) {
    const err = e as Error & { hint?: string };
    const msg =
      e instanceof CliError || err.name === 'UsageError'
        ? err.message
        : `unexpected error: ${err.message}`;
    return {
      isError: true,
      content: [{ type: 'text' as const, text: err.hint ? `${msg}. ${err.hint}` : msg }],
    };
  }
}

const written = (
  r: actions.ActionResult,
  budget: { id: number; name: string },
  extra?: string
) => ({
  ...r,
  budget,
  note: `${
    r.state === 'pending'
      ? 'Saved on this device; the sync to the server is still in flight and will finish automatically.'
      : 'Saved and synced.'
  }${extra ? ` ${extra}` : ''}`,
});

const dec = (v: number | string, allowZero = false) => parseDecimal(v, { allowZero });

export const TOOL_NAMES = {
  read: [
    'list_budgets',
    'get_budget_month',
    'get_ready_to_assign',
    'list_accounts',
    'list_categories',
    'list_transactions',
    'find_duplicates',
  ],
  write: [
    'add_transaction',
    'update_transaction',
    'add_transfer',
    'assign_to_category',
    'move_money',
  ],
  destructive: ['delete_transaction'],
} as const;

export function buildMcpServer(ctx: McpContext): McpServer {
  const { meta } = ctx;
  const canWrite = meta.rights === 'write';
  const canDelete = canWrite && meta.allowDestructive;
  const server = new McpServer(
    { name: 'budgero', version: ctx.version },
    {
      instructions:
        `Budgero envelope budgeting. A space can hold several budgets (each with its own accounts, categories and months); ` +
        `list_budgets lists them and marks the default. Every other tool works in one budget: the default unless its budget argument names another (id or name). ` +
        `When the user names a budget, call list_budgets and pass that budget. ` +
        `Amounts are decimal numbers in the currency of the account (transactions) or of the budget (categories, Ready to Assign), with at most the decimals the currency has. ` +
        `Every dollar of income goes to Ready to Assign; assign_to_category and move_money give it a job. ` +
        `Ready to Assign has two modes, a budget setting: cumulative (the default; the same figure in every month) or monthly (per month); get_ready_to_assign says which one is on. ` +
        `Use list_accounts and list_categories to find ids; tools also accept exact names. ` +
        `To find transactions (reconciling, a bank reference, a memo), use list_transactions with query, amount or minAmount/maxAmount, and status instead of reading whole months; find_duplicates lists possible double entries. ${
          canWrite
            ? `Writes are allowed${canDelete ? ', deletes too' : '; deletes are not'}.`
            : 'This connection is read-only: no write tools.'
        }`,
    }
  );

  server.registerTool(
    'list_budgets',
    {
      title: 'Budgets',
      description:
        'The budgets of this space with their id, name, currency and which one is the default. Other tools take a budget argument (id or name) to work in a budget other than the default.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () =>
      run(ctx, undefined, async ({ budget: def }) =>
        (await listBudgets(ctx.client, def.id)).map((b) => ({ ...b, isDefault: b.id === def.id }))
      )
  );

  server.registerTool(
    'get_budget_month',
    {
      title: 'Budget month',
      description:
        'The budget for one month: Ready to Assign (with mode and explanation, see get_ready_to_assign), and per category group and category the amount assigned, the activity (spending is negative) and what is available. ' +
        'A negative available means the category is overspent: in "cumulative" mode it stays in the category and carries into later months until money is moved in; in "monthly" mode cash overspending resets the category to zero next month and is taken from that month\'s Ready to Assign instead.',
      inputSchema: { budget, month: month.optional() },
      annotations: { readOnlyHint: true },
    },
    (a) =>
      run(ctx, a.budget, async ({ client, lookup, budget: which }) => ({
        budget: which,
        ...monthView(
          await client.get<RawMonth>(`/v1/months/${assertMonth(a.month ?? thisMonth())}`),
          await lookup.budgetCurrency()
        ),
      }))
  );

  server.registerTool(
    'get_ready_to_assign',
    {
      title: 'Ready to Assign',
      description:
        'Money that has no job yet (income minus what is assigned to categories), with the lines that add up to it. Negative means more was assigned than there is. ' +
        'mode is the budget setting the app uses: "cumulative" (the default) adds up all income and assignments up to today, so the figure is the same for every month and month does not change it; ' +
        '"monthly" (YNAB-style) counts income and assignments through the given month, subtracts last month\'s cash overspending, and holds back money already assigned in later months (never below zero), so each month has its own figure. explanation says this in one line.',
      inputSchema: { budget, month: month.optional() },
      annotations: { readOnlyHint: true },
    },
    (a) =>
      run(ctx, a.budget, async ({ client, lookup, budget: which }) => {
        const raw = await client.get<RawMonth>(`/v1/months/${assertMonth(a.month ?? thisMonth())}`);
        return { budget: which, month: raw.month, ...rtaView(raw, await lookup.budgetCurrency()) };
      })
  );

  server.registerTool(
    'list_accounts',
    {
      title: 'Accounts',
      description:
        'The accounts of the budget with currency, whether they are on budget, and three balances as the app shows them: balance (today: future-dated transactions left out), clearedBalance (cleared transactions only) and balanceIncludingFuture (also scheduled, future-dated ones).',
      inputSchema: {
        budget,
        includeClosed: z.boolean().optional().describe('Also list closed accounts. Default false.'),
      },
      annotations: { readOnlyHint: true },
    },
    (a) =>
      run(ctx, a.budget, async ({ lookup }) =>
        (await lookup.listAccounts()).map(accountView).filter((x) => a.includeClosed || !x.closed)
      )
  );

  server.registerTool(
    'list_categories',
    {
      title: 'Categories',
      description:
        'All categories with their id and group, in budget order. Use get_budget_month for amounts.',
      inputSchema: { budget },
      annotations: { readOnlyHint: true },
    },
    (a) => run(ctx, a.budget, async ({ lookup }) => lookup.listCategories())
  );

  const filterAmount = (what: string) =>
    amount.describe(
      `${what} A decimal in the account's currency, no sign (direction picks the sign). Compared with the amount in each transaction's own account currency, so without an account it works across currencies.`
    );
  const monthArg = month.optional().describe('Only this month (YYYY-MM). Overrides since/until.');
  const sinceArg = date.optional().describe('From this date, inclusive (YYYY-MM-DD).');
  const untilArg = date
    .optional()
    .describe('Up to this date, inclusive (YYYY-MM-DD, not before since).');
  const range = (a: { month?: string; since?: string; until?: string }) =>
    a.month
      ? { since: `${assertMonth(a.month)}-01`, until: lastDay(a.month) }
      : { since: a.since, until: a.until };

  server.registerTool(
    'list_transactions',
    {
      title: 'Transactions',
      description:
        'Transactions, newest first. amount is signed in the account currency: negative = money out, positive = money in; cleared and reconciled give its status. ' +
        'Filter by month or date range, account, category, payee, a text search (query), amount and status; filters combine (all must match). ' +
        'To reconcile or find a bank line: search its reference or memo text with query, or its amount with amount (exact) or minAmount/maxAmount, and status "uncleared" for what is not cleared yet. ' +
        'Returns total (how many match), hasMore, limit and offset with the rows: page with offset while hasMore is true.',
      inputSchema: {
        budget,
        month: monthArg,
        since: sinceArg,
        until: untilArg,
        account: ref('Account', 'list_accounts').optional(),
        category: categoryRef.optional(),
        payee: z
          .string()
          .optional()
          .describe(
            'Payee name or a part of it, any case. A transfer row matches "Transfer: <other account>" too.'
          ),
        query: z
          .string()
          .max(QUERY_MAX)
          .optional()
          .describe(
            `Text search, any case, at most ${QUERY_MAX} characters. Searches payee, memo, split lines (memo, payee, category), the transfer label "Transfer: <account>", category, account name, label, and import references: the bank's transaction id (bank sync, OFX FITID, CAMT reference), the Push API message_id and the payee and memo exactly as the bank sent them. ` +
              'Several words must all match (each anywhere in the transaction). Use it to look up a bank reference, an invoice number or a word in a memo.'
          ),
        amount: filterAmount('Only transactions of exactly this size.').optional(),
        minAmount: filterAmount('Only transactions of at least this size.').optional(),
        maxAmount: filterAmount('Only transactions of at most this size.').optional(),
        direction: z
          .enum(['outflow', 'inflow'])
          .optional()
          .describe('"outflow" = only money out; "inflow" = only money in. Default: both.'),
        status: z
          .enum(STATUSES)
          .optional()
          .describe(
            '"uncleared" = not yet seen on the bank statement; "cleared" = cleared but not reconciled; "reconciled" = locked by a reconciliation. Default: all.'
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(1000)
          .optional()
          .describe('At most this many rows. Default 100.'),
        offset: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe('Skip this many rows (paging). Default 0.'),
      },
      annotations: { readOnlyHint: true },
    },
    (a) =>
      run(ctx, a.budget, async ({ lookup, client, budget: which }) => ({
        budget: which,
        ...(await listTransactions(client, lookup, {
          ...range(a),
          account: a.account,
          category: a.category,
          payee: a.payee,
          query: a.query,
          amount: a.amount === undefined ? undefined : dec(a.amount, true),
          min: a.minAmount === undefined ? undefined : dec(a.minAmount, true),
          max: a.maxAmount === undefined ? undefined : dec(a.maxAmount, true),
          direction: a.direction,
          status: a.status,
          limit: a.limit ?? 100,
          offset: a.offset ?? 0,
        })),
      }))
  );

  server.registerTool(
    'find_duplicates',
    {
      title: 'Find duplicate transactions',
      description:
        'Groups of transactions that may be the same payment entered twice: same account, same signed amount, dates within days of each other (default 3). ' +
        'The two sides of one transfer are never a pair. Read-only: it changes nothing; review the groups with the user before deleting anything (delete_transaction). ' +
        'Returns total (number of groups), hasMore, limit and offset with the groups, newest first; rows in a group oldest first.',
      inputSchema: {
        budget,
        account: ref('Account', 'list_accounts')
          .optional()
          .describe('Only this account. Default: all.'),
        month: monthArg,
        since: sinceArg,
        until: untilArg,
        days: z
          .number()
          .int()
          .min(0)
          .max(DUPLICATE_DAYS_MAX)
          .optional()
          .describe(
            `How many days apart two dates may be (0 = same day only, at most ${DUPLICATE_DAYS_MAX}). Default ${DUPLICATE_DAYS_DEFAULT}.`
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(1000)
          .optional()
          .describe('At most this many groups. Default 100.'),
        offset: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe('Skip this many groups (paging). Default 0.'),
      },
      annotations: { readOnlyHint: true },
    },
    (a) =>
      run(ctx, a.budget, async ({ lookup, client, budget: which }) => ({
        budget: which,
        ...(await findDuplicates(client, lookup, {
          ...range(a),
          account: a.account,
          days: a.days,
          limit: a.limit ?? 100,
          offset: a.offset ?? 0,
        })),
      }))
  );

  if (canWrite) {
    server.registerTool(
      'add_transaction',
      {
        title: 'Add transaction',
        description:
          'Records a transaction in an account. Spending is an outflow (default); income is an inflow, with the category "Income" (that money goes to Ready to Assign). ' +
          'The Income category is for income and for refunds or reversals of income; a refund of spending goes back to the category it was spent from (an inflow there). ' +
          'The Transfers category is not for transactions: use add_transfer to move money between accounts. Returns the new transaction id when the server confirmed it.',
        inputSchema: {
          budget,
          account: ref('Account', 'list_accounts'),
          amount,
          direction: direction.optional(),
          payee: z.string().optional().describe('Who was paid or who paid, e.g. "Lidl".'),
          category: categoryRef.optional(),
          date: date.optional().describe('Date as YYYY-MM-DD. Default: today.'),
          memo: z.string().optional(),
          cleared: z
            .boolean()
            .optional()
            .describe('Already seen on the bank statement. Default false.'),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      },
      (a) =>
        run(ctx, a.budget, async ({ lookup, client, budget: b }) =>
          written(
            await actions.addTransaction(client, lookup, {
              ...a,
              date: a.date === undefined ? undefined : assertDate(a.date),
              amount: dec(a.amount),
            }),
            b
          )
        )
    );

    server.registerTool(
      'update_transaction',
      {
        title: 'Update transaction',
        description:
          'Changes fields of one transaction (id from list_transactions). Only the fields given change. A new amount keeps the current direction unless direction is given; it is in the account currency. ' +
          'One side of a transfer between two budget accounts has no category and cannot move to another account; delete the transfer and add a new one instead.',
        inputSchema: {
          budget,
          id: z.number().int().positive().describe('Transaction id from list_transactions.'),
          amount: amount.optional(),
          direction: direction.optional(),
          payee: z.string().optional(),
          category: categoryRef.optional(),
          account: ref('Account', 'list_accounts')
            .optional()
            .describe('Move the transaction to this account.'),
          date: date.optional(),
          memo: z.string().optional(),
          cleared: z.boolean().optional(),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      },
      (a) =>
        run(ctx, a.budget, async ({ lookup, client, budget: b }) =>
          written(
            await actions.updateTransaction(client, lookup, {
              ...a,
              amount: a.amount === undefined ? undefined : dec(a.amount),
            }),
            b
          )
        )
    );

    if (canDelete)
      server.registerTool(
        'delete_transaction',
        {
          title: 'Delete transaction',
          description:
            'Deletes one transaction (id from list_transactions). Deleting one side of a transfer deletes the other side too; the result lists every deleted id under deleted. This cannot be undone from here.',
          inputSchema: {
            budget,
            id: z.number().int().positive().describe('Transaction id from list_transactions.'),
          },
          annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
        },
        (a) =>
          run(ctx, a.budget, async ({ client, budget: b }) => {
            const r = await actions.deleteTransaction(client, a.id);
            const others = (r.deleted ?? []).filter((x) => x !== a.id);
            return written(
              r,
              b,
              others.length
                ? `Transaction ${a.id} was one side of a transfer: the other side (${others.join(', ')}) was deleted too.`
                : undefined
            );
          })
      );

    server.registerTool(
      'add_transfer',
      {
        title: 'Transfer between accounts',
        description:
          'Moves money from one account to another (for example paying a credit card from checking). Between accounts with different currencies also give toAmount, the amount that arrives. The result fields transfer.sourceId and transfer.destinationId are the two new transactions (use them with update_transaction or delete_transaction).',
        inputSchema: {
          budget,
          from: ref('Account the money leaves', 'list_accounts'),
          to: ref('Account the money arrives in', 'list_accounts'),
          amount: amount.describe(
            'Amount that leaves the from account, a positive decimal, e.g. 100 or 99.95.'
          ),
          toAmount: amount
            .optional()
            .describe(
              'Amount that arrives, in the to account currency. Only needed when the currencies differ.'
            ),
          date: date.optional().describe('Date as YYYY-MM-DD. Default: today.'),
          memo: z.string().optional(),
          category: categoryRef
            .optional()
            .describe(
              'Only for a transfer to an off-budget account: the category the money is spent from.'
            ),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      },
      (a) =>
        run(ctx, a.budget, async ({ lookup, client, budget: b }) =>
          written(
            await actions.addTransfer(client, lookup, {
              ...a,
              amount: dec(a.amount),
              toAmount: a.toAmount === undefined ? undefined : dec(a.toAmount),
            }),
            b
          )
        )
    );

    server.registerTool(
      'assign_to_category',
      {
        title: 'Assign to category',
        description:
          'Sets how much is assigned to a category in a month. amount is the NEW TOTAL assigned for that month, not an amount to add (use move_money to add or shift money). Refused when it needs more than Ready to Assign, unless allowOverAssign is true. ' +
          'Only categories of the budget page take money: not Income, Transfers or Uncategorized (an amount already stuck there can be set back to 0). Credit card payment categories are fine.',
        inputSchema: {
          budget,
          category: categoryRef,
          amount: amount.describe(
            'The new assigned total for the month, a decimal ≥ 0 (0 clears it).'
          ),
          month: month.optional(),
          allowOverAssign: z
            .boolean()
            .optional()
            .describe(
              'Allow assigning more than Ready to Assign (it goes negative). Default false.'
            ),
          allowOverspend: z
            .boolean()
            .optional()
            .describe('Allow a decrease that leaves a later month overspent. Default false.'),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      },
      (a) =>
        run(ctx, a.budget, async ({ lookup, client, budget: b }) =>
          written(
            await actions.assign(client, lookup, {
              ...a,
              month: a.month ?? thisMonth(),
              amount: dec(a.amount, true),
            }),
            b
          )
        )
    );

    server.registerTool(
      'move_money',
      {
        title: 'Move money',
        description:
          'Moves an amount between two categories in a month, or between a category and Ready to Assign (use "rta" for Ready to Assign as from or to). From a category, the amount must not be more than its available amount. ' +
          'Income, Transfers and Uncategorized are not budget categories and cannot be used.',
        inputSchema: {
          budget,
          from: categoryRef.describe(
            'Source: a category (id, name or "Group/Name") or "rta" for Ready to Assign.'
          ),
          to: categoryRef.describe(
            'Target: a category (id, name or "Group/Name") or "rta" for Ready to Assign.'
          ),
          amount,
          month: month.optional(),
          allowOverAssign: z
            .boolean()
            .optional()
            .describe('From "rta": allow more than Ready to Assign. Default false.'),
          allowOverspend: z
            .boolean()
            .optional()
            .describe(
              'Allow a move that leaves a later month of the source overspent. Default false.'
            ),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      },
      (a) =>
        run(ctx, a.budget, async ({ lookup, client, budget: b }) =>
          written(
            await actions.move(client, lookup, {
              ...a,
              month: a.month ?? thisMonth(),
              amount: dec(a.amount),
            }),
            b
          )
        )
    );
  }

  return server;
}
