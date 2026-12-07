# Headless bench

End-to-end checks of the headless client against a real self-host server in Docker. They are
skipped unless `HEADLESS_BENCH=1` is set.

The client halts `version_mismatch` against any server version other than its own, so build the
server image from the same checkout first:

```bash
docker build -f selfhost.Dockerfile -t budgero-selfhost:bench .
HEADLESS_BENCH=1 pnpm --filter @budgero/headless exec vitest run test/bench.integration.test.ts test/bench.m1.test.ts test/bench.m2.test.ts test/bench.push-drain.test.ts
```

- `HEADLESS_BENCH_IMAGE` picks another server image (default `budgero-selfhost:bench`).
- `HEADLESS_BENCH_KILLS` (default 100) and `HEADLESS_BENCH_SEED` drive the random-kill scenario; the
  seed is printed so a run can be replayed.
- `HEADLESS_BENCH_ECHO=1` echoes every worker line.
- `HEADLESS_BENCH_JWT=1` also runs the M2 token-refresh scenario, which takes about an hour (the
  server's JWT lifetime is whole hours).
- The bundle is rebuilt once per run (`test/bench.global-setup.ts`).
- Leaked containers: `docker ps -q -f label=budgero-bench=1 | xargs -r docker stop`.

How it works:

- `bench/docker-server.ts` starts a throwaway server; `bench/create-space.ts` registers a user and
  creates a space with one budget.
- `bench/peer.ts` is a second client that writes, wired like the web app. One peer per process: the
  headless under test runs in its own process (`bench/run-headless.ts`), which relaunches it after
  exits 75 to 78 the way `restart: unless-stopped` does.
- `test/bench.m1.test.ts` covers reads, `test/bench.m2.test.ts` writes (including a kill at each of
  the five write crash points), `test/bench.push-drain.test.ts` the Push API queue drain.
- `bench/proxy.ts` sits between the headless and the server: it records every call, and can drop,
  hold, inject or answer frames and requests.
- The server rate-limits auth per client IP, so the proxies send a fresh `X-Forwarded-For` per request.
