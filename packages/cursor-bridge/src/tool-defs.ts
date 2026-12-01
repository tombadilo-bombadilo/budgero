/** Budget tools mirrored from the Budgero chat tool registry (JSON Schema). */

export interface BridgeToolDef {
  name: string;
  description: string;
  mutating: boolean;
  inputSchema: Record<string, unknown>;
}

export const BRIDGE_TOOL_DEFS: BridgeToolDef[] = [
  {
    name: 'query_transactions',
    description:
      'Flexibly query transactions with filters, aggregations, and grouping. Use this for questions like "biggest transaction", "spending by category", "transactions from Amazon", etc.',
    mutating: false,
    inputSchema: {
      type: 'object',
      properties: {
        filters: { type: 'object' },
        groupBy: { type: 'string' },
        aggregate: { type: 'string' },
        limit: { type: 'number' },
        orderBy: { type: 'string' },
      },
      additionalProperties: true,
    },
  },
  {
    name: 'query_budget',
    description:
      'Query budget data including ready to assign, account balances, category spending, recent transactions, and monthly summaries. Read-only operation.',
    mutating: false,
    inputSchema: {
      type: 'object',
      properties: {
        queryType: { type: 'string' },
        month: { type: 'string' },
        categoryName: { type: 'string' },
        accountName: { type: 'string' },
        limit: { type: 'number' },
      },
      additionalProperties: true,
    },
  },
  {
    name: 'run_analytics_sql',
    description:
      'Run read-only SQL against the analytics database for open-ended budget questions.',
    mutating: false,
    inputSchema: {
      type: 'object',
      properties: {
        sql: { type: 'string', description: 'Read-only SELECT query' },
      },
      required: ['sql'],
      additionalProperties: false,
    },
  },
  {
    name: 'render_chart',
    description:
      'Draw a chart inline from a SQL query (bar/line/pie/etc.). Always also summarize the takeaway in text.',
    mutating: false,
    inputSchema: {
      type: 'object',
      properties: {
        sql: { type: 'string' },
        chartType: { type: 'string' },
        title: { type: 'string' },
      },
      required: ['sql'],
      additionalProperties: true,
    },
  },
  {
    name: 'search_docs',
    description:
      "Search Budgero's official documentation and privacy policy. Use whenever the user asks about Budgero itself.",
    mutating: false,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'add_transaction',
    description:
      'Add a new transaction to the budget. Use when the user wants to record an expense or income. Do NOT call unless the user explicitly wants to add/record a transaction.',
    mutating: true,
    inputSchema: {
      type: 'object',
      properties: {
        amount: { type: 'number' },
        isExpense: { type: 'boolean' },
        accountId: { type: 'number' },
        accountName: { type: 'string' },
        categoryId: { type: 'number' },
        categoryName: { type: 'string' },
        date: { type: 'string' },
        memo: { type: 'string' },
        payee: { type: 'string' },
      },
      required: ['amount', 'isExpense', 'date'],
      additionalProperties: true,
    },
  },
  {
    name: 'edit_transaction',
    description:
      'Edit an existing transaction: re-categorize it or change its payee, memo, or date. Requires the transactionId.',
    mutating: true,
    inputSchema: {
      type: 'object',
      properties: {
        transactionId: { type: 'number' },
        categoryId: { type: 'number' },
        categoryName: { type: 'string' },
        payee: { type: 'string' },
        memo: { type: 'string' },
        date: { type: 'string' },
      },
      required: ['transactionId'],
      additionalProperties: true,
    },
  },
];
