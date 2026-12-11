# budgero

Your [Budgero](https://budgero.app) budget from the terminal, and an MCP server so AI agents
(Claude Desktop and Code, OpenAI Codex, Cursor, VS Code Copilot, Gemini CLI, Windsurf, Zed, …) can read
and update it.

Budgero is end-to-end encrypted: the server never sees your budget. `budgero` runs a small sync
worker on your machine that holds your workspace key, decrypts your budget in memory, keeps it in
sync, and answers the commands below. Budgero's servers only ever receive the encrypted changes the
app would send too. (What an AI assistant reads through the MCP tools goes to the company that runs
that assistant, like anything else you share in a chat; use a read-only key if it should not change
anything.)

Needs Node.js 22 or later. Works with Budgero Cloud and self-hosted Budgero, on Linux, macOS and Windows.
On Windows PowerShell, use `npx.cmd` if PowerShell says that running scripts is disabled.

## Connect

1. In Budgero open **Settings → Access keys → Connect a device**. Pick a name, read-only or
   read + write, and whether deletes are allowed. The app shows a one-time code like `K7QM-2XRP-9DWA`
   (valid 10 minutes, works once).
2. Run:

   ```sh
   npx budgero@latest connect
   ```

   and type the code. Self-hosted? Add your server: `npx budgero@latest connect --server https://budget.example.com`.
   `@latest` makes npx check for a new version; plain `npx budgero` can keep reusing an older cached copy.

That is all. Everything is stored in `~/.config/budgero` (Windows: `%APPDATA%\budgero`, or
`$BUDGERO_HOME`), readable only by you. To use several spaces, give each a profile:
`budgero connect --profile work`, then `budgero --profile work budget`.

## Budgets

One connection covers every budget of its space (workspace). The budget that was open in the app
when you made the code is the default; the others work too:

```sh
budgero budgets                     # the space's budgets, the default marked
budgero accounts --budget Vacation  # any command: --budget <name or id> (or -b)
budgero tx add 80 "Hotel" --account "Travel card" --budget Vacation
budgero use Vacation                # make Vacation the default
```

Accounts and categories are looked up inside the chosen budget. `use` takes effect at once for every
command, also through a running `budgero serve`; a running `budgero mcp` keeps its default until you
restart it.

To remove a connection: `budgero disconnect` (then revoke the key in the app).

## Commands

```sh
budgero budget                      # this month: Ready to Assign, assigned / activity / available
budgero budget --month 2026-11
budgero accounts                    # balances (--all includes closed accounts)
budgero categories                  # categories and ids
budgero tx list --month 2026-12 --category Groceries
budgero tx list -q "INV-7781"       # search payee, memo, split lines, bank references
budgero tx list --amount 42.10 --status uncleared --account Checking
budgero tx list --min 100 --max 500 --outflow --month 2026-11
budgero tx duplicates               # possible double entries (same account and amount, 3 days)
budgero tx add 12.50 "Lidl" --account Checking --category Groceries
budgero tx add 2400 "Employer" --account Checking --category Income --inflow
budgero tx edit 8631 --amount 13.20 --memo "with bottle deposit"
budgero tx delete 8631              # only with a key that allows deletes
budgero transfer 300 --from Checking --to "Credit card"
budgero assign 450 --category Groceries          # sets the month's assigned total
budgero move 50 --from Fun --to Groceries        # move money between categories
budgero move 100 --from rta --to Vacation        # rta = Ready to Assign
budgero status                      # connection, default budget and sync state
```

- **Amounts** are plain decimals in the account's (or the budget's) currency: `12`, `12.5`, `12.50`,
  `12,50`; no sign, and at most the decimals the currency has, as in the app: 2 for most currencies
  (USD, EUR), none for JPY, 8 for crypto (`1.005` USD is refused). Transactions are outflows unless you
  pass `--inflow`. Internally Budgero counts in milliunits (12.50 = 12500; crypto in 1e-8 units);
  `budgero` converts for you.
- **Accounts and categories** take a name (any case), the unique start of a name, an id, or
  `Group/Category` when two groups have a category with the same name.
- **Dates** are real days as `YYYY-MM-DD` (default today), months `YYYY-MM` (default this month).
  `tx list --since` must not be after `--until`; `--payee` matches any part of the payee, any case
  (a transfer matches `Transfer: <account>`). A page that does not show every match ends with
  `Showing 1–50 of 120. Next: --offset 50`.
- **Search and filters** (`tx list`): `-q`/`--query` searches the payee, memo, split lines (memo, payee,
  category), the transfer label, category, account, label and import references (the bank's transaction
  id, OFX `FITID`, CAMT reference, the Push API `message_id`, and the payee and memo as the bank sent them);
  several words must all match. `--amount` (exact), `--min`, `--max` compare the size of the amount in each
  transaction's own account currency; `--inflow` / `--outflow` pick the sign. `--status` is `uncleared`,
  `cleared` (cleared, not reconciled) or `reconciled`.
- `tx duplicates` lists groups of possible double entries: same account, same amount, dates within
  `--days` (default 3, at most 14). The two sides of one transfer never count. It changes nothing.
- **`--json`** prints machine-readable output (amounts as decimal numbers) for scripts.
- `assign` and `move` refuse to over-assign Ready to Assign or overspend a later month, like the app.
  Pass `--allow-over-assign` / `--allow-overspend` to do it anyway. They only take the categories the
  app's budget page shows: not Income, Transfers or Uncategorized (an amount already stuck there can be
  set back to 0 with `assign 0`). Transactions cannot go in the Transfers category: use `transfer`.
- `budget` says which Ready to Assign mode the budget uses: **cumulative** (the default, one figure for
  every month) or **monthly** (each month its own figure). See
  [Ready to Assign](https://budgero.app/docs/ready-to-assign).
- `accounts` shows the balance as of today (future-dated transactions left out) and the cleared
  balance, like the app; `--json` adds `balanceIncludingFuture`.
- `tx delete` on one side of a transfer deletes both sides and says so.

Each command starts the sync worker, waits until it is up to date (a few seconds), runs, and stops it.
To keep it running (faster commands, background sync), run `budgero serve` in a terminal or as a
service; every other command and `budgero mcp` then use it.

Writes go to the server right away. If the server is slow to confirm, `budgero` says the change is
saved on this device; it is sent the next time budgero runs.

## MCP server

`budgero mcp` is a standard [Model Context Protocol](https://modelcontextprotocol.io) server over
stdio. Tools:

| Tool | What it does |
|---|---|
| `list_budgets` | the budgets of the space, the default marked |
| `get_budget_month` | Ready to Assign plus assigned / activity / available per category for a month, with the budget and the Ready to Assign mode |
| `get_ready_to_assign` | Ready to Assign for a month, the mode (`cumulative` or `monthly`), a one-line `explanation` and the lines that add up to it |
| `list_accounts` | accounts with balance (today), cleared balance and balance including future-dated transactions |
| `list_categories` | categories with ids and groups |
| `list_transactions` | transactions, newest first, filter by month, dates, account, category, payee (any part), text search `query` (memo, split lines, bank reference, …), `amount` / `minAmount` / `maxAmount`, `direction` and `status` (uncleared, cleared, reconciled); returns `total`, `hasMore`, `limit`, `offset` |
| `find_duplicates` | groups of possible double entries: same account and amount, dates within `days` (default 3); read-only |
| `add_transaction` | record spending or income (Income is for income and refunds of it) |
| `update_transaction` | change fields of a transaction |
| `delete_transaction` | delete a transaction (only if the key allows deletes); one side of a transfer deletes both, `deleted` lists the ids |
| `add_transfer` | move money between accounts |
| `assign_to_category` | set a category's assigned amount for a month |
| `move_money` | move money between categories or Ready to Assign |

A read-only key exposes only the read tools. Every tool except `list_budgets` takes an optional
`budget` argument (name or id) to work in another budget of the space; without it the tool uses the
default budget (`budgero use`, or `budgero mcp --budget <name>` for this server only). Agents are told
to call `list_budgets` when you name a budget. Tool errors say what to change in the tool's own terms
(for example `set allowOverAssign: true to do it anyway`).

Connect once in a terminal first (`npx budgero@latest connect`), then add the server to your client.
Use `--profile <name>` in the args for another profile.

**Claude Desktop** (`claude_desktop_config.json`), **Cursor** (`~/.cursor/mcp.json`),
**Windsurf** (`~/.codeium/windsurf/mcp_config.json`), **Gemini CLI** (`~/.gemini/settings.json`):

```json
{
  "mcpServers": {
    "budgero": { "command": "npx", "args": ["-y", "budgero@latest", "mcp"] }
  }
}
```

**Claude Code**:

```sh
claude mcp add budgero -- npx -y budgero@latest mcp
```

**OpenAI Codex CLI** (`~/.codex/config.toml`):

```toml
[mcp_servers.budgero]
command = "npx"
args = ["-y", "budgero@latest", "mcp"]
```

**VS Code** (`.vscode/mcp.json` or the user `mcp.json`):

```json
{
  "servers": {
    "budgero": { "type": "stdio", "command": "npx", "args": ["-y", "budgero@latest", "mcp"] }
  }
}
```

**Zed** (`settings.json`):

```json
{
  "context_servers": {
    "budgero": { "command": { "path": "npx", "args": ["-y", "budgero@latest", "mcp"] } }
  }
}
```

ChatGPT on the web and in the desktop app only connects to remote MCP servers on a public HTTPS URL.
`budgero` does not offer that on purpose: the server that answers must hold your budget's key, and
Budgero keeps that key only on your devices. Use Codex or another local client instead.

### HTTP mode

For agents that connect over HTTP instead of starting a process:

```sh
budgero mcp --http          # http://127.0.0.1:8790/mcp
budgero mcp --http 9100     # another port
```

It listens on 127.0.0.1 only (Streamable HTTP, stateless) and prints a bearer token. The token is
kept in the profile, so client configs keep working after a restart; `--new-token` makes a new one.
Example client configs:

```json
{ "mcpServers": { "budgero": { "url": "http://127.0.0.1:8790/mcp",
  "headers": { "Authorization": "Bearer <token>" } } } }
```

```sh
claude mcp add --transport http budgero http://127.0.0.1:8790/mcp --header "Authorization: Bearer <token>"
```

## Troubleshooting

- `budgero status` shows the sync state and versions; `budgero status --log` the worker's log.
- "update budgero": the server runs a newer Budgero that this version cannot read. Run
  `npx budgero@latest`.
- "the access key was revoked": make a new code in the app and run `budgero connect` again.

## License

AGPL-3.0-only. Source: https://github.com/tombadilo-bombadilo/budgero/tree/master/packages/cli
