# Headless REST API (v1, read-only)

`node:http` on `[::]:<config.port>` (default 8787, dual-stack). JSON out, `content-type: application/json`.
Setup and operations: [self-hosting the headless client](../../../docs/selfhost-headless.md).

## Auth

`Authorization: Bearer <token>` (scheme case-insensitive) from the `tokens` file, compared in constant time
against every token. Missing/unknown ⇒ `401 {"error":"unauthorized"}`; role too low ⇒ `403 {"error":"role"}`.
Roles: `read` (every `GET` below except `/v1/debug/db`), `admin` (+ `/v1/admin/*` and `/v1/debug/db`).
`write` is accepted in the file and grants the same as `read`. `GET /healthz` never needs a token;
`GET /v1/status` needs none in `not_configured`.

The client never writes to the budget: there are no write routes. Any other method or path, including a
`POST`/`PUT`/`PATCH`/`DELETE` under `/v1/`, answers `404 {"error":"not_found"}`, whatever the token.

## States

`not_configured`, `bootstrapping`, `restoring`, `live`, `halted`, `shutting_down`.

| Route | not_configured | bootstrapping | restoring | live | halted | shutting_down |
|---|---|---|---|---|---|---|
| `GET /healthz` | 200 | 200 | 200 | 200 | 503 | 503 |
| `GET /v1/status` | 200 | 200 | 200 | 200 | 200 | 200 |
| reads | 503 | 503 (200 stale once the activation report was accepted) | 503 | 200 | 503 | 503 |
| `POST /v1/admin/quarantine/{key}/ack` | 404 | 200 | 200 | 200 | 200 | 503 |
| `POST /v1/admin/quarantine/{key}/retry` | 404 | 409 | 409 | 200 | 409 | 503 |
| `GET /v1/debug/db` (`--bench` only, else 404) | 404 | 200 / 503 | 200 / 503 | 200 | 200 / 503 | 503 |

`GET /v1/debug/db` answers 200 once a database is open, `503 {"error":"not_ready"}` before.
Reads outside the open states answer `503 {"error":"not_ready"}`; admin routes in `shutting_down` answer
`503 {"error":"shutting_down"}`, in a state they do not run in `409 {"error":"state"}`.

## Field names

Read routes return core's objects **verbatim** (core's own names: PascalCase rows such as `ID`, `Name`,
`BudgetID`, `OutflowConverted`; camelCase objects such as recurring templates and the RTA breakdown),
inside an envelope `{"data": ..., "stale": bool}`. Amounts are integer milliunits. Every read is scoped
to `config.budgetId`. Status and admin bodies are snake_case.

| Route | `data` |
|---|---|
| `GET /v1/accounts` | `accounts.listAccounts(budgetId)` |
| `GET /v1/category-groups` | `categories.getAllCategoryGroups(budgetId)` |
| `GET /v1/categories` | `categories.getAllCategories(budgetId)` |
| `GET /v1/payees` | `payees.getPayeesWithUsage(budgetId)` |
| `GET /v1/transactions` | `transactions.getAllTransactionsDetailed(budgetId)` rows, projected rows excluded, filtered |
| `GET /v1/transactions/{id}` | one such row; `404` if not in the budget |
| `GET /v1/months/{YYYY-MM}` | `{month, categories: getMonthlyBudget(month), readyToAssign: getReadyToAssignBreakdown(month)}` (process TZ); `400` on a bad month |
| `GET /v1/recurring` | `recurring.listRecurringTransactions(budgetId)` (active templates) |

A split row (`Category: "Split"`) carries its lines under `splits`:
`[{categoryId, category, transferAccountId, outflow, inflow, memo, payee}]`.

`/v1/transactions` query: `account`, `category` (ids), `payee` (exact), `since`/`until` (`YYYY-MM-DD`,
inclusive), `cleared` (`true|false`; reconciled counts as cleared), `limit` (default 100, clamped to 1000,
≥ 1), `offset` (≥ 0). A malformed value ⇒ `400 {"error":"schema","field":...}`.

## Status

`GET /healthz` ⇒ `{state, reason}`.

`GET /v1/status` ⇒

```json
{
  "state": "live",
  "reason": "catch_up_settled",
  "stale": false,
  "cursor": 42,
  "live_since": "2026-12-01T10:00:00.000Z",
  "last_exit": { "code": 77, "reason": "blob_newer", "at": "2026-12-01T09:59:58.000Z" },
  "rules_in_budget": 0,
  "restores_inproc_24h": 0,
  "quarantined": [
    { "key": "k1", "version": 7, "op": "transactions.add", "error": { "name": "E", "message": "m" }, "acked": false, "covered": false }
  ],
  "versions": { "server": "1.23.1", "bundled": "1.23.1" }
}
```

- `stale`: `state` is not `live`.
- `cursor`: the last applied server mutation version, `null` before the coordinator exists.
- `live_since`: when the worker last entered `live`, `null` outside it.
- `last_exit`: the previous run's exit (`code` 1, 77, 78 or 143), `null` on a first start.
- `rules_in_budget`: enabled continuous rules of the budget.
- `restores_inproc_24h`: `restore_inproc` lines of `halts.log` in the last 24 h.
- `quarantined`: remote mutations that failed to apply and are skipped; `covered` once a snapshot at or
  past `version` includes them.
- `versions.server`: `null` until the version check answered.

## Admin (role `admin`)

- `POST /v1/admin/quarantine/{key}/ack` ⇒ `{key, acked: true}`; `404` unknown key.
- `POST /v1/admin/quarantine/{key}/retry` (only in `live`) ⇒ `{key, removed: true}`: entry removed, state
  `restoring`, exit 77 scheduled at once so the next start applies the mutation again.
- `GET /v1/debug/db` ⇒ the live database bytes (`application/octet-stream`), only when started with
  `--bench`; `404` otherwise.
