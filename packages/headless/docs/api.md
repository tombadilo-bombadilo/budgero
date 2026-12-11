# Headless REST API (v1)

`node:http` on `[::]:<config.port>` (default 8787, dual-stack). With `port: 0` it binds `127.0.0.1` on a free
port and writes that port to `<config dir>/api-port` (mode 0600, one line) once listening; a stale `api-port`
is removed at startup. JSON in and out, `content-type: application/json`.
Setup and operations: [self-hosting the headless client](../../../docs/selfhost-headless.md).

## Auth

`Authorization: Bearer <token>` (scheme case-insensitive) from the `tokens` file, compared in constant time
against every token. Missing/unknown ⇒ `401 {"error":"unauthorized"}`; role too low ⇒ `403 {"error":"role"}`.
Roles: `read` (every `GET` below except `/v1/debug/db`), `write` (+ the [write routes](#writes)),
`admin` (+ `/v1/admin/*` and `/v1/debug/db`). `GET /healthz` never needs a token; `GET /v1/status` needs
none in `not_configured`.

With `readOnly: true` in `config.json` (the default) every write route answers
`403 {"error":"read_only"}` after auth, and nothing reaches the ledger, the outbox or the server. Any
method or path with no route, including a `POST`/`PUT`/`PATCH`/`DELETE` under `/v1/`, answers
`404 {"error":"not_found"}`, whatever the token.

## States

`not_configured`, `bootstrapping`, `restoring`, `live`, `outbox_blocked`, `halted`, `shutting_down`.
`outbox_blocked`: the server refused a queued write for good (a blocking nack); the process stays up, nothing
is sent, and only `POST /v1/admin/outbox/{id}/drop` or a restart leaves it.

| Route                                         | not_configured | bootstrapping                                           | restoring | live      | outbox_blocked | halted    | shutting_down |
| --------------------------------------------- | -------------- | ------------------------------------------------------- | --------- | --------- | -------------- | --------- | ------------- |
| `GET /healthz`                                | 200            | 200                                                     | 200       | 200       | 503            | 503       | 503           |
| `GET /v1/status`                              | 200            | 200                                                     | 200       | 200       | 200            | 200       | 200           |
| `GET /v1/mutations/{id}`                      | 404            | 200                                                     | 200       | 200       | 200            | 200       | 200           |
| reads                                         | 503            | 503 (200 stale once the activation report was accepted) | 503       | 200       | 503            | 503       | 503           |
| writes, new key                               | 503            | 503                                                     | 503       | 202 / 200 | 503            | 503       | 503           |
| writes, key the ledger answers                | 503            | answer                                                  | answer    | answer    | answer         | answer    | answer        |
| `POST /v1/admin/quarantine/{key}/ack`         | 404            | 200                                                     | 200       | 200       | 200            | 200       | 503           |
| `POST /v1/admin/quarantine/{key}/retry`       | 404            | 409                                                     | 409       | 200       | 409            | 409       | 503           |
| `POST /v1/admin/outbox/{id}/drop`             | 404            | 409                                                     | 409       | 409       | 200            | 409       | 503           |
| `GET /v1/debug/db` (`--bench` only, else 404) | 404            | 200 / 503                                               | 200 / 503 | 200       | 200 / 503      | 200 / 503 | 503           |

`GET /v1/debug/db` answers 200 once a database is open, `503 {"error":"not_ready"}` before.
Reads outside the open states answer `503 {"error":"not_ready"}`; admin routes in `shutting_down` answer
`503 {"error":"shutting_down"}`, in a state they do not run in `409 {"error":"state"}`.

## Field names

Read routes return core's objects **verbatim** (core's own names: PascalCase rows such as `ID`, `Name`,
`BudgetID`, `OutflowConverted`; camelCase objects such as recurring templates and the RTA breakdown),
inside an envelope `{"data": ..., "stale": bool}`. Amounts are integer milliunits. Status and admin bodies
are snake_case.

### Budgets

One connection covers every budget of its space. `config.budgetId` is the **default budget**: startup checks
it exists (else halt `config:budget_not_found`). Every budget-scoped read and write route takes an optional
query parameter `budgetId`: missing ⇒ `config.budgetId`; anything that is not the id of a budget of the space
(another space's budget, an unknown id, not a positive integer) ⇒ `404 {"error":"budget_not_found"}`.
`GET /v1/budgets` and `GET /v1/ops` are not budget-scoped.

`GET /v1/budgets` ⇒ `{"data": [{"id": 1, "name": "Home", "currency": "EUR", "isDefault": true}, ...]}`
(`currency` is the budget's display currency, left out when empty).

| Route                             | `data`                                                                                                                             |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/budgets`                 | the space's budgets (above)                                                                                                        |
| `GET /v1/accounts`                | `accounts.listAccounts(budgetId)`                                                                                                  |
| `GET /v1/category-groups`         | `categories.getAllCategoryGroups(budgetId)`                                                                                        |
| `GET /v1/categories`              | `categories.getAllCategories(budgetId)`                                                                                            |
| `GET /v1/payees`                  | `payees.getPayeesWithUsage(budgetId)`                                                                                              |
| `GET /v1/transactions`            | `transactions.getAllTransactionsDetailed(budgetId)` rows, projected rows excluded, filtered                                        |
| `GET /v1/transactions/duplicates` | groups of candidate duplicates (below)                                                                                             |
| `GET /v1/transactions/{id}`       | one such row; `404` if not in the budget                                                                                           |
| `GET /v1/months/{YYYY-MM}`        | `{month, categories: getMonthlyBudget(month), readyToAssign: getReadyToAssignBreakdown(month)}` (process TZ); `422` on a bad month |
| `GET /v1/recurring`               | `recurring.listRecurringTransactions(budgetId)` (active templates)                                                                 |
| `GET /v1/ops`                     | `{allowed, destructive, closed, closedPrefixes, allowDestructive}` (see [op tiers](#op-tiers))                                     |

A split row (`Category: "Split"`) carries its lines under `splits`:
`[{categoryId, category, transferAccountId, outflow, inflow, memo, payee}]`.

`/v1/transactions` query (all optional, combined with AND):

- `account`, `category` (ids).
- `payee`: a case-insensitive part of the payee; a transfer row also matches what clients show for it,
  `Transfer: <other account>`.
- `query`: case-insensitive search, trimmed, at most 200 characters (else `422 field query`); blank = no
  filter. Several words (split on spaces) must all match, each anywhere in the row. Searched per row: payee,
  memo, the transfer label `Transfer: <other account>`, category (`Split` for a split row), account name,
  label, each split line's payee, memo, category and `Transfer: <account>`, and the row's import references:
  the bank's or file's own transaction id (SimpleFIN / Enable Banking transaction id, OFX `FITID`, CAMT
  entry reference), the Push API `message_id`, and the payee and memo as the bank, file or integration sent
  them (before rules or later edits). Opaque keys (file hashes, import run keys) are not searched. Use it to
  look up a bank reference or an invoice number in a memo.
- `amount`, `minAmount`, `maxAmount`: the **size** of the row's own amount, `|inflow − outflow|` in its
  account's currency (`InflowNative`/`OutflowNative`, what the register shows), never the budget-currency
  value. `amount` is exact; `minAmount`/`maxAmount` are inclusive bounds (`minAmount` ≤ `maxAmount`, else
  `422 field maxAmount`). Split lines are not compared, only the row. With `amountFormat=units` (the default)
  they are whole numbers in the account's storage units, as everywhere in this API: milliunits for fiat
  (12.50 EUR = `12500`), 1e8 per unit for crypto (0.0015 BTC = `150000`). With `amountFormat=decimal` they are
  decimal numbers (`12.5`, `0.0015`, at most 8 decimals, no sign) read in **each row's own currency**: one
  filter then works across accounts with different currencies and scales (`amount=12.5` matches 12.50 EUR,
  12.50 USD and 12.5 BTC). A fiat row is stored in milliunits, so a decimal finer than that (`0.0125`) never
  matches it exactly.
- `direction`: `inflow` (amount > 0) or `outflow` (amount < 0); a zero row matches neither.
- `status`: `uncleared` (neither cleared nor reconciled), `cleared` (cleared, not reconciled) or `reconciled`.
- `cleared` (`true|false`, older): `true` = cleared or reconciled, `false` = uncleared. Both `cleared` and
  `status` may be sent when they agree (`cleared=true&status=reconciled` = reconciled); when they contradict
  (`status=uncleared&cleared=true`, `status=cleared|reconciled&cleared=false`) ⇒ `422 field status`.
- `since`/`until`: real calendar days as `YYYY-MM-DD`, inclusive, `since` ≤ `until`.
- `limit` (default 100, clamped to 1000, ≥ 1), `offset` (≥ 0).

The envelope also carries `page: {total, limit, offset, hasMore}` (`total` = rows matching the filters). A
malformed value ⇒ `422 {"error":"schema","field":...,"message":...}` (all read routes).

`GET /v1/transactions/duplicates` lists groups of **candidate duplicates** (read-only; nothing is marked or
merged): rows of the same account with the same signed amount (the account's own, not zero) whose dates are
each within `days` of the next one in the group. Projected rows and split mirror rows (the rows a split's
transfer lines create, `TransferID` `split_transfer_…`) are left out, and two rows that share a `TransferID`
(the legs of one transfer) never pair up; the legs of one transfer sit in different accounts with opposite
signs anyway. Query: `days` (0-14, default 3), `account`, `since`/`until` (rows outside are ignored), `limit`
/ `offset` (per group, as above). `data` = `[{accountId, account, amount, transactions: [rows]}]`, newest
group first, rows oldest first, `amount` signed in storage units; `page.total` = the number of groups.

`readyToAssign.mode` is the budget's Ready to Assign setting. `cumulative` (the default): income and assignments
add up over all time up to today, so every month answers the same breakdown (`month` is today's date).
`monthly`: income and assignments through the asked month, minus last month's overspending
(`priorCashOverspend`); categories start each month fresh. `futureAssignments` (monthly mode) is money assigned in
months after the asked one, taken out of this month's Ready to Assign: capped at what the month has left over
and never negative, so `readyToAssign + futureAssignments` is what the next month starts from. In `cumulative`
mode it is `0`.

## Status

`GET /healthz` ⇒ `{state, reason}`.

`GET /v1/status` ⇒

```json
{
  "state": "live",
  "reason": "catch_up_settled",
  "stale": false,
  "cursor": 42,
  "outbox_size": 0,
  "outbox_divergent": false,
  "last_nack": null,
  "live_since": "2026-12-01T10:00:00.000Z",
  "last_exit": { "code": 77, "reason": "blob_newer", "at": "2026-12-01T09:59:58.000Z" },
  "rules_in_budget": 0,
  "restores_inproc_24h": 0,
  "quarantined": [
    {
      "key": "k1",
      "version": 7,
      "op": "transactions.add",
      "error": { "name": "E", "message": "m" },
      "acked": false,
      "covered": false,
      "tainted": false
    }
  ],
  "versions": { "server": "1.23.2", "bundled": "1.23.1" },
  "serverVersion": "1.23.2",
  "bundledVersion": "1.23.1"
}
```

- `stale`: `state` is not `live`.
- `cursor`: the last applied server mutation version, `null` before the coordinator exists.
- `outbox_size`: writes applied locally and not yet acked by the server (entries in `outbox.json`).
- `outbox_divergent`: a nack left the local DB ahead of the server (it holds a write the server refused).
- `last_nack`: `{id, code, at}` of the last nack the server sent, `null` if none.
- `live_since`: when the worker last entered `live`, `null` outside it.
- `last_exit`: the previous run's exit (`code` 1, 75, 76, 77, 78 or 143), `null` on a first start.
- `rules_in_budget`: enabled continuous rules of the budget.
- `restores_inproc_24h`: `restore_inproc` lines of `halts.log` in the last 24 h.
- `quarantined`: remote mutations that failed to apply and are skipped; `covered` once a snapshot at or
  past `version` includes them.
- `versions.server` / `serverVersion`: the server's `build_version`, `null` until the version check answered.
  `versions.bundled` / `bundledVersion`: this bundle's version (`dev` unbundled). They may differ: a different
  build is logged once (`server version differs`) and is not a halt.

`GET /v1/mutations/{id}` (role `read`) ⇒ `{id, state, version, reordered}` for a write's op id (from a write
answer's `mutationIds`); `intent` and `queued` show as `pending`, then `acked`, `nacked`, `failed`,
`skipped`, `unknown` or `dropped`. `404` for an id not in the ledger.

## Admin (role `admin`)

- `POST /v1/admin/quarantine/{key}/ack` ⇒ `{key, acked: true}`; `404` unknown key.
- `POST /v1/admin/quarantine/{key}/retry` (only in `live`) ⇒ `{key, removed: true}`: entry removed, state
  `restoring`, exit 77 scheduled at once so the next start applies the mutation again.
- `POST /v1/admin/outbox/{id}/drop` (only in `outbox_blocked`) ⇒ `{dropped: [ids]}`: `id` is any op id of
  a record with a `nacked` op still in the outbox; every op of that record still in the outbox is marked
  `dropped` in the ledger and removed from `outbox.json`, then exit 75 (the next start goes live without
  them). Other records' ops stay queued. `409 {"error":"state"}` in another state or when the record has no
  nacked op in the outbox; `404` for an id not in the ledger. A failed ledger or outbox write ⇒ halt
  `durable_write_failed`, `500 {"error":"durable_write_failed"}`.
- `GET /v1/debug/db` ⇒ the live database bytes (`application/octet-stream`), only when started with
  `--bench`; `404` otherwise.

## Writes

Role `write`, and `readOnly: false` in `config.json`. Every write needs an `Idempotency-Key` header
(`[A-Za-z0-9_-]{16,128}`, not starting with `pushq_`) and, except `DELETE`, a JSON object body of at most
64 KiB. Amounts are integer milliunits. The budget is `?budgetId=` or `config.budgetId` (see
[Budgets](#budgets)): ids are checked against it, and `budgetId` is forced to it wherever an op carries one.

| Route                                               | Ops issued                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /v1/ops/{op}`                                 | the op, body = its args (tier from `GET /v1/ops`)                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `POST /v1/transactions`                             | 1 × `transactions.add`, body = its args                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `PATCH /v1/transactions/{id}`                       | one `transactions.updateColumn` per field, in this order: `memo`, `payee`, `date`, `categoryId`, `accountId`, `outflow` (column `OutflowNative`), `inflow` (`InflowNative`); then `cleared` ⇒ `transactions.setCleared`. At least one field. Amounts are the account's own, as in `POST /v1/transactions`. `accountId` moves the row (core converts across currencies); a missing or foreign account, a transfer leg, or a split parent moved onto one of its lines' transfer accounts ⇒ `422 field accountId` |
| `DELETE /v1/transactions/{id}`                      | 1 × `transactions.delete` (no body). The answer adds `deleted: [ids]`: every row the delete removes (a transfer's other leg, a split's transfer mirrors), kept in the record for retries                                                                                                                                                                                                                                                                                                                       |
| `POST /v1/transfers`                                | 1 × `transactions.addTransfer` (`{source, destination, time?}`); `transferId` generated and kept for retries                                                                                                                                                                                                                                                                                                                                                                                                   |
| `PUT /v1/months/{YYYY-MM}/categories/{id}/assigned` | 1 × `monthlyBudgets.upsertAssignment`; body `{amount, allowOverAssign?, allowOverspend?}`, `amount` = the new assigned total                                                                                                                                                                                                                                                                                                                                                                                   |
| `POST /v1/months/{YYYY-MM}/move`                    | 1 × `monthlyBudgets.batchUpsertAssignments` (not subject to `allowDestructive`); body `{from: id\|"rta", to: id\|"rta", amount, allowOverAssign?, allowOverspend?}`                                                                                                                                                                                                                                                                                                                                            |

Checks (the web app's, run on the live DB only when the request will execute; a retry the ledger answers
skips them). Every check applies to the same op sent through `POST /v1/ops/{op}` too
(`src/writes/app-rules.ts`):

- amounts fit the currency they are stored in, as the app's amount cells allow: fiat at most
  `min(2, the currency's minor units)` decimals (USD 2, JPY 0: a milliunit amount must be a multiple of 10,
  resp. 1000), crypto (stored at 1e8 per unit) any integer. Transactions, splits and `PATCH` amounts use the
  account's currency (each transfer leg its own), assignments and moves the budget's ⇒ `422` on the amount's
  field, e.g. `message: "USD amounts have at most 2 decimals"`.
- assignments (`assigned`, `move`, `monthlyBudgets.upsertAssignment`/`batchUpsertAssignments`) only to a
  category the planning view shows as a row (`getMonthlyBudget`): not Income, Transfers or Uncategorized
  (credit card payment categories are rows). One exception: an amount already assigned to such a category can
  be set back to `0`. Else `422 field categoryId` (`from`/`to` for a move).
- the Transfers category only where the app's picker offers it: never on a plain transaction, a `PATCH`, a
  batch edit or a reassign; on a split line only when it transfers from an on-budget account to an off-budget
  one. A transfer between two on-budget accounts takes no `categoryId` (core sets Transfers); across the
  budget boundary only the on-budget leg may name one. The category of a leg of a transfer between two
  on-budget accounts cannot be changed (`422 field categoryId`).
- an id that does not exist ⇒ `message: "no transaction 9999"` (likewise account, category, …); one of
  another budget ⇒ `"… is in another budget"`.

- assigned: an increase above Ready to Assign ⇒ `422 field allowOverAssign` unless `allowOverAssign: true`;
  a decrease that would overspend a later month ⇒ `422 field allowOverspend` unless `allowOverspend: true`.
  The generic `POST /v1/ops/monthlyBudgets.upsertAssignment` applies the same checks with no override.
- move: `amount > 0` (else `field amount`), `from ≠ to` (else `field to`). From a category the amount must be
  at most its Available (else `422 field amount`); unlike the web app's move it is never clamped, so what
  the request names is what moves. The future-overspend check runs
  on the source (`allowOverspend`), and the op carries two absolute totals (source assigned − moved, target
  assigned + moved), one when `to` is `rta`. From `rta`: one entry (target + amount), over-assign checked
  (`allowOverAssign`). An id with no row in the month ⇒ `field from|to`.

### Idempotency and the 202 flow

The key names the request. The first request records it in the ledger (`ledger.json`), applies the ops on
the local DB, queues them in the outbox and waits up to 30 s for the server's verdict. A retry with the same
key, method, path and body never applies twice: it answers from the ledger, or waits on the ops still
queued. The same key with another body ⇒ `422 {"error":"key_reuse"}`. The path includes `?budgetId=` when the
request names one, so the same key sent for another budget (or once with and once without `budgetId`) is
`key_reuse` too.

`202` means applied locally and not yet acked: poll `GET /v1/mutations/{id}` for each of `mutationIds`, or
retry with the same key. A write is never lost once answered `202`: the ledger and the outbox survive a
crash, and the next start sends what is still queued.

Answer body (`WriteAnswer`, `src/writes/ledger-rules.ts`):
`{mutationIds: [opId], ops: [{id, state, version, result?, requery?, entry?}], results: [result of each acked op],
status?, reordered?, partial?, error?}`, e.g. `200 {"results":[{"id":8631}],"mutationIds":["hdl_…"],"ops":[…]}`.

### Op tiers

`POST /v1/ops/{op}` takes registry op names, sorted into three tiers (`GET /v1/ops` lists them):

- `allowed`: everyday edits (transactions, splits, assignments, categories, accounts, payees, recurring).
- `destructive`: deletes, batch edits, reassignments, rules; refused unless `allowDestructive: true` in
  `config.json` (default `false`).
- `closed`: everything else, including whole families by prefix (`history.`, `importHistory.`, `bankSync.`,
  `chat.`, `llmSettings.`), the reorder ops and the transfer edit/delete ops. Always refused.

### Answers and refusals

| Code | Body                                                                                         | When                                                                                              |
| ---- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 200  | answer, optional `reordered`/`partial`, `requery: true` on a create op of a reordered record | every op the server acked (or settled with some failed/skipped: `partial`)                        |
| 202  | answer + `status: pending\|blocked\|unknown`                                                 | not acked within 30 s, blocked in `outbox_blocked`, or outbox write unknown                       |
| 403  | `{"error":"read_only"}`                                                                      | `readOnly: true`                                                                                  |
| 403  | `{"error":"role"}`                                                                           | token role below `write`                                                                          |
| 403  | `{"error":"policy"}`                                                                         | a `closed` op, or a `destructive` op without `allowDestructive`                                   |
| 409  | answer + `error: dropped`                                                                    | an op was dropped by the admin                                                                    |
| 422  | `{"error":"schema","field","message"}`                                                       | bad key, body, args, foreign id, failed check; nothing recorded. `message` says why               |
| 422  | `{"error":"key_reuse"}`                                                                      | same key, different method, path or body                                                          |
| 422  | answer + `error: failed`, `reason?`                                                          | the first op failed in prepare or apply; `reason` is core's refusal message when it gave one      |
| 429  | `{"error":"rebuild_window"}`                                                                 | more than 5 exits 76 in 10 min                                                                    |
| 503  | `{"error":"pending\|quarantine_pending\|not_ready"}`                                         | write gate closed: not `live`, sync not settled, outbox not empty, or a blocking quarantine entry |
