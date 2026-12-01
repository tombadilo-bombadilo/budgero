# @budgero/cursor-bridge

Node service that runs a local Cursor agent for Budgero’s optional AI assistant.

The browser keeps the budget database and tool implementations. This process holds the user’s Cursor API key in memory for the request, validates the Budgero self-host JWT (`SELF_HOST_JWT_SECRET`), and proxies tool calls back to the browser over SSE.

## Endpoints

All routes are under `/cursor-bridge`:

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/health` | Liveness |
| POST | `/models` | List models for the supplied Cursor key |
| POST | `/chat` | SSE chat turn with browser-backed tools |
| POST | `/tool-result` | Complete a pending tool call |
| POST | `/oneshot` | Categorize / receipt extraction |
| POST | `/end` | Drop a conversation agent + temp dir |

Auth: `Authorization: Bearer <budgero-jwt>` and (except `/tool-result` / `/end`) `X-Cursor-Api-Key: <cursor-key>`.

## Local dev

```bash
# requires SELF_HOST_JWT_SECRET matching packages/server
export SELF_HOST_JWT_SECRET=...
pnpm --dir packages/cursor-bridge dev
```

Vite proxies `/cursor-bridge` to `http://localhost:3100` (override with `VITE_CURSOR_BRIDGE_URL`).

## Production

BNAB compose runs this as the `cursor-bridge` sidecar; Caddy routes `/cursor-bridge*` to it.
