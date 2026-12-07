# @budgero/headless

Node client for a self-hosted Budgero space: reads, and writes once enabled. Setup and operations:
[docs/selfhost-headless.md](../../docs/selfhost-headless.md). REST API: [docs/api.md](docs/api.md).

## Layout

- `src/` worker entry (`main.ts`), startup, config, `init`, state machine, exit codes.
- `src/api/` REST server and routes (status, read, write, admin).
- `src/runtime/` coordinator wiring and restore/quarantine rules.
- `src/writes/` write engine, ledger rules, request schemas, server verdicts, Push API queue drain.
- `src/platform/` Node stand-ins for browser pieces: sql.js database, HTTP, WebSocket, storage, files.
- `test/` unit and integration tests; `test/bench.*` the end-to-end bench.
- `bench/` bench harness: Docker server, writing peer, proxy, worker runner.
- `docs/` REST API reference.

The image is built from `headless.Dockerfile` at the repository root.

## Commands

```bash
pnpm --filter @budgero/headless build       # dist/headless.mjs
pnpm --filter @budgero/headless test
pnpm --filter @budgero/headless type-check
pnpm --filter @budgero/headless lint
```

The bundle checks the server's version against the root `package.json` version at start.

## Bench

End-to-end checks against a self-host server in Docker, skipped unless `HEADLESS_BENCH=1`. How to
build the server image and run them: [bench/README.md](bench/README.md).
