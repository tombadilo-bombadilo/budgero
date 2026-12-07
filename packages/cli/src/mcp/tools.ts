// The MCP tools. Written for any MCP client: plain descriptions, decimal amounts, ids or names.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import * as actions from '../actions.js';
import type { ApiClient } from '../api.js';
import { parseAmount, toDecimal } from '../money.js';
import { CliError } from '../paths.js';
import type { ProfileMeta } from '../profile.js';
import {
  accountView,
  assertMonth,
  Lookup,
  monthView,
  thisMonth,
  txView,
  type RawMonth,
  type RawTx,
} from '../views.js';

export interface McpContext {
  meta: ProfileMeta;
  client: ApiClient;
  /** Resolves once the worker is live (first call after start waits for the sync). */
  ensureReady: () => Promise<void>;
  version: string;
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
  .union([z.number().nonnegative(), z.string().regex(/^\d+([.,]\d{1,3})?$/)])
  .describe(
    'A positive decimal amount in the currency of the account or budget, e.g. 12.5 means 12.50. At most 3 decimals, no sign.'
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

async function run(ctx: McpContext, fn: (lookup: Lookup) => Promise<unknown>) {
  try {
    await ctx.ensureReady();
    return text(await fn(new Lookup(ctx.client)));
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

const written = (r: actions.ActionResult) => ({
  ...r,
  note:
    r.state === 'pending'
      ? 'Saved on this device; the sync to the server is still in flight and will finish automatically.'
      : 'Saved and synced.',
});

const amountMilli = (v: number | string, allowZero = false) => parseAmount(v, { allowZero });

export const TOOL_NAMES = {
  read: [
    'get_budget_month',
    'get_ready_to_assign',
    'list_accounts',
    'list_categories',
    'list_transactions',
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
        `Budgero envelope budget "${meta.budgetName}" in space "${meta.spaceName}". ` +
        `Amounts are decimal numbers in the currency of the account (transactions) or of the budget (categories, Ready to Assign). ` +
        `Every dollar of income goes to Ready to Assign; assign_to_category and move_money give it a job. ` +
        `Use list_accounts and list_categories to find ids; tools also accept exact names. ${
          canWrite
            ? `Writes are allowed${canDelete ? ', deletes too' : '; deletes are not'}.`
            : 'This connection is read-only: no write tools.'
        }`,
    }
  );

  server.registerTool(
    'get_budget_month',
    {
      title: 'Budget month',
      description:
        'The budget for one month: Ready to Assign, and per category group and category the amount assigned, the activity (spending is negative) and what is available.',
      inputSchema: { month: month.optional() },
      annotations: { readOnlyHint: true },
    },
    ({ month: m }) =>
      run(ctx, async () =>
        monthView(await ctx.client.get<RawMonth>(`/v1/months/${assertMonth(m ?? thisMonth())}`))
      )
  );

  server.registerTool(
    'get_ready_to_assign',
    {
      title: 'Ready to Assign',
      description:
        'Money that has no job yet in the given month (income minus what is assigned to categories), with the numbers behind it. Negative means more was assigned than there is.',
      inputSchema: { month: month.optional() },
      annotations: { readOnlyHint: true },
    },
    ({ month: m }) =>
      run(ctx, async () => {
        const raw = await ctx.client.get<RawMonth>(`/v1/months/${assertMonth(m ?? thisMonth())}`);
        const b = raw.readyToAssign ?? ({} as RawMonth['readyToAssign']);
        const breakdown: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(b))
          if (typeof v === 'number' && k !== 'readyToAssign') breakdown[k] = toDecimal(v);
        return {
          month: raw.month,
          readyToAssign: toDecimal(b.readyToAssign),
          mode: b.mode,
          breakdown,
        };
      })
  );

  server.registerTool(
    'list_accounts',
    {
      title: 'Accounts',
      description:
        'The accounts of the budget with their current and cleared balance, currency, and whether they are on budget.',
      inputSchema: {
        includeClosed: z.boolean().optional().describe('Also list closed accounts. Default false.'),
      },
      annotations: { readOnlyHint: true },
    },
    ({ includeClosed }) =>
      run(ctx, async (lookup) =>
        (await lookup.listAccounts()).map(accountView).filter((a) => includeClosed || !a.closed)
      )
  );

  server.registerTool(
    'list_categories',
    {
      title: 'Categories',
      description:
        'All categories with their id and group, in budget order. Use get_budget_month for amounts.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () => run(ctx, async (lookup) => lookup.listCategories())
  );

  server.registerTool(
    'list_transactions',
    {
      title: 'Transactions',
      description:
        'Transactions, newest first. amount is signed in the account currency: negative = money out, positive = money in. Filter by month or date range, account, category or payee.',
      inputSchema: {
        month: month.optional().describe('Only this month (YYYY-MM). Overrides since/until.'),
        since: date.optional().describe('From this date, inclusive (YYYY-MM-DD).'),
        until: date.optional().describe('Up to this date, inclusive (YYYY-MM-DD).'),
        account: ref('Account', 'list_accounts').optional(),
        category: categoryRef.optional(),
        payee: z.string().optional().describe('Exact payee name.'),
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
      run(ctx, async (lookup) => {
        let { since, until } = a;
        if (a.month) {
          assertMonth(a.month);
          since = `${a.month}-01`;
          until = `${a.month}-31`;
        }
        const rows = await ctx.client.get<RawTx[]>('/v1/transactions', {
          since,
          until,
          account: a.account === undefined ? undefined : (await lookup.account(a.account)).ID,
          category: a.category === undefined ? undefined : (await lookup.category(a.category)).id,
          payee: a.payee,
          limit: a.limit ?? 100,
          offset: a.offset,
        });
        return rows.map(txView);
      })
  );

  if (canWrite) {
    server.registerTool(
      'add_transaction',
      {
        title: 'Add transaction',
        description:
          'Records a transaction in an account. Spending is an outflow (default); income is an inflow, with the category "Income" (that money goes to Ready to Assign). Returns the new transaction id when the server confirmed it.',
        inputSchema: {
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
        run(ctx, async (lookup) =>
          written(
            await actions.addTransaction(ctx.client, lookup, {
              ...a,
              amount: amountMilli(a.amount),
            })
          )
        )
    );

    server.registerTool(
      'update_transaction',
      {
        title: 'Update transaction',
        description:
          'Changes fields of one transaction (id from list_transactions). Only the fields given change. A new amount keeps the current direction unless direction is given.',
        inputSchema: {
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
        run(ctx, async (lookup) =>
          written(
            await actions.updateTransaction(ctx.client, lookup, {
              ...a,
              amount: a.amount === undefined ? undefined : amountMilli(a.amount),
            })
          )
        )
    );

    if (canDelete)
      server.registerTool(
        'delete_transaction',
        {
          title: 'Delete transaction',
          description:
            'Deletes one transaction (id from list_transactions). This cannot be undone from here.',
          inputSchema: {
            id: z.number().int().positive().describe('Transaction id from list_transactions.'),
          },
          annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
        },
        ({ id }) => run(ctx, async () => written(await actions.deleteTransaction(ctx.client, id)))
      );

    server.registerTool(
      'add_transfer',
      {
        title: 'Transfer between accounts',
        description:
          'Moves money from one account to another (for example paying a credit card from checking). Between accounts with different currencies also give toAmount, the amount that arrives.',
        inputSchema: {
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
        run(ctx, async (lookup) =>
          written(
            await actions.addTransfer(ctx.client, lookup, {
              ...a,
              amount: amountMilli(a.amount),
              toAmount: a.toAmount === undefined ? undefined : amountMilli(a.toAmount),
            })
          )
        )
    );

    server.registerTool(
      'assign_to_category',
      {
        title: 'Assign to category',
        description:
          'Sets how much is assigned to a category in a month. amount is the NEW TOTAL assigned for that month, not an amount to add (use move_money to add or shift money). Refused when it needs more than Ready to Assign, unless allowOverAssign is true.',
        inputSchema: {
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
        run(ctx, async (lookup) =>
          written(
            await actions.assign(ctx.client, lookup, {
              ...a,
              month: a.month ?? thisMonth(),
              amount: amountMilli(a.amount, true),
            })
          )
        )
    );

    server.registerTool(
      'move_money',
      {
        title: 'Move money',
        description:
          'Moves an amount between two categories in a month, or between a category and Ready to Assign (use "rta" for Ready to Assign as from or to). From a category, the amount must not be more than its available amount.',
        inputSchema: {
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
        run(ctx, async (lookup) =>
          written(
            await actions.move(ctx.client, lookup, {
              ...a,
              month: a.month ?? thisMonth(),
              amount: amountMilli(a.amount),
            })
          )
        )
    );
  }

  return server;
}
