# Headless client for a self-hosted server

## What it is

The headless client is a Node process that joins one space the way a browser does. It downloads the
encrypted snapshot, decrypts it with the space key, follows live changes over the sync WebSocket and
serves the result over a local REST API. The API is described in
[packages/headless/docs/api.md](../packages/headless/docs/api.md).

End-to-end encryption is unchanged. The server still sees only ciphertext. The space key stays on
the host that runs the client.

One client covers every budget of its space. `budgetId` in the configuration is the default budget;
`GET /v1/budgets` lists the others, and every read and write takes `?budgetId=` to use one of them.

Out of the box the client only reads: every write route answers 403. Writes are opt-in, see
[Enabling writes](#enabling-writes). Even then it never uploads a snapshot; the server receives its
changes the way it receives a browser's, one encrypted mutation at a time.

## Requirements

- A Budgero self-host server you run with Docker Compose (see the
  [self-hosting guide](user/self-hosting-guide.mdx)).
- A checkout of this repository at the **same release tag** as the server image. The client asks
  the server for its version at every start. A different version is not an error: the client logs
  `server version differs` once and shows both in `/v1/status` (`serverVersion`, `bundledVersion`).
  The sync protocol and the data format are checked on their own: a server that needs a newer
  client halts it with `protocol_426` or `format_too_new`. Keep the two on the same tag anyway: it
  is the pair that is tested together. A server on `budgero/budgero:latest` moves to a new version on
  the next pull, so pin the server image to a tag.
- Docker with Compose v2.

The examples below write the release tag as `<release>`. Replace it with the
release you run, everywhere it appears. It must be a release that ships `headless.Dockerfile`; older
tags do not contain the client.

Until such a release exists, build both images from a `master` checkout: the headless image as
below, and the server image with `docker build -f selfhost.Dockerfile -t budgero-selfhost .`, then
use `image: budgero-selfhost` for the `budgero` service. Both come from the same commit, so their
versions match.

## Build

Build the image from the checkout, at the server's tag:

```bash
git clone https://github.com/tombadilo-bombadilo/budgero.git
cd budgero
git checkout <release>
docker build -f headless.Dockerfile -t budgero-headless .
```

## Compose

Add the `headless` service and its volume to the compose file that runs your server:

```yaml
services:
  budgero:
    image: budgero/budgero:<release> # same tag as the checkout the headless image was built from
    ports:
      - "127.0.0.1:3001:3001"
    volumes:
      - budgero_data:/data
    restart: unless-stopped

  headless:
    image: budgero-headless
    depends_on:
      - budgero
    ports:
      - "127.0.0.1:8787:8787" # loopback only: never publish this port
    environment:
      - BUDGERO_ORIGIN=http://localhost:3001 # an origin the server's WebSocket accepts, see below
    volumes:
      - headless_data:/data
    restart: unless-stopped

volumes:
  budgero_data:
  headless_data:
```

The client reaches the server by its service name on the compose network, at
`http://budgero:3001/api/v1`. The URL must end in `/api/v1`.

The server accepts a WebSocket only from origins on its allow-list, and the client sends the origin
of its `url` (`http://budgero:3001`), which is not on that list unless you add it. `BUDGERO_ORIGIN` makes the client send
another origin instead. Set it to one the server allows: an entry of `WEBSOCKET_ALLOWED_ORIGINS`
if you set that variable on the server, otherwise your `APP_URL` exactly as you set it (the server compares the string, so a trailing slash or a path counts), otherwise `http://localhost:3001`
(the server's default list when neither is set). With a wrong value the client halts with
`ws_forbidden`.

Start it:

```bash
docker compose up -d
```

Until you run `init`, the client waits in state `not_configured`. Its `/data` must be writable by
uid 1001: a fresh named volume is. On a bind mount that uid 1001 can't write, the worker exits 1 with
`config:dir` instead (see Troubleshooting).

## init

You need four values:

- **Server URL**: `http://budgero:3001/api/v1` with the compose file above.
- **User**: the login name of an account that is a member of the space.
- **Space ID** and **budget ID**: in the app, open **Settings → Integrations → Push API** and
  generate a Push API token if you have none. The token card shows the **Space ID**. The
  **ID Reference** card lists your budgets with their IDs.
- **Space encryption key**: on the same page, under **Encryption Key**, click
  **Reveal Encryption Key** and copy the base64 value.

Run `init` in a one-off container. It asks for the account password and then the space key, without
echo:

```bash
docker compose run --rm -it headless init --url http://budgero:3001/api/v1 --user alice --space-id YOUR_SPACE_ID --budget-id 1
```

It prints one line on stdout: the `read` token. Keep it. It is not shown again (it stays readable in
the `tokens` file, see below). Then restart the service so the worker loads the configuration:

```bash
docker compose restart headless
```

`init` flags: `--url`, `--user`, `--space-id`, `--budget-id` (required), `--port`, `--config-dir`
and `--force`. It exits 0 on success, 2 on invalid input or a directory it cannot write, and 3 when
a configuration already exists. Pass `--force` to replace it. `--budget-id` names the default budget; the
client still reaches the space's other budgets with `?budgetId=` (see the
[API](../packages/headless/docs/api.md#budgets)).

Without a terminal, `init` reads the password and the key from the first two lines of stdin. Pass
`-T` instead of `-it`, since Compose refuses a TTY when stdin is a pipe:

```bash
read -rs BUDGERO_PASSWORD; echo   # type the password, no echo, not exported
read -rs BUDGERO_SPACE_KEY; echo  # then the space key
( # a subshell, so the umask stays out of your shell
  umask 077 # the two files below are readable only by you
  secrets=$(mktemp -d)
  # printf is a shell builtin: the values never appear in argv
  printf '%s\n' "$BUDGERO_PASSWORD" > "$secrets/password"
  printf '%s\n' "$BUDGERO_SPACE_KEY" > "$secrets/key"
  cat "$secrets/password" "$secrets/key" | docker compose run --rm -T headless init --url http://budgero:3001/api/v1 --user alice --space-id YOUR_SPACE_ID --budget-id 1
  shred -u "$secrets/password" "$secrets/key" 2>/dev/null || rm -P "$secrets/password" "$secrets/key" 2>/dev/null || rm -f "$secrets/password" "$secrets/key" # shred is missing on macOS
  rm -rf "$secrets"
)
unset BUDGERO_PASSWORD BUDGERO_SPACE_KEY
```

The client keeps its own copies in the volume, so the snippet deletes the host files once `init` has run.

## Configuration

Environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `HEADLESS_CONFIG_DIR` | `/data` | Configuration directory. A `--config-dir` flag overrides it. |
| `BUDGERO_ORIGIN` | origin of `url` | `Origin` header sent to the server; must be on the server's WebSocket allow-list (see Compose). |

The configuration directory holds:

| File | Content |
|---|---|
| `config.json` | `url`, `user`, `spaceId`, `budgetId`, and optionally `auth` (default `password`), `port` (default 8787), `readOnly` (default `true`) and `allowDestructive` (default `false`). Any other key is an error. |
| `password` | The account password (`auth: password`). |
| `access.key` | Instead of `password` with `auth: accessKey`: one line `bgk_…`. |
| `space.key` | The space key, base64 of 32 bytes. |
| `tokens` | API tokens, one per line. |

With `auth: accessKey` (written by the `budgero` CLI) `config.json` has no `user`: the access key is
the bearer on every request and on the WebSocket, with no login and no token refresh. A key the server
refuses (revoked or unknown) halts `auth_failed`.

`port: 0` binds `127.0.0.1` on a free port and writes it to `api-port` (mode `0600`) once listening.
`init` does not accept it: it is for a local supervisor, not the image.

`password` (or `access.key`), `space.key` and `tokens` must be regular files with mode `0600`, owned by
the uid the worker runs as (1001 in the image). `init` writes them that way. On a fresh named volume no `chown`
is needed. If any of them is missing, has another mode or another owner, the worker exits 1 with
`config:<file>`.

The worker also writes `halts.log`, `quarantine.json`, `failures.json`, `exit-info` and
`worker.lock` in the same directory, and with writes enabled `ledger.json` (every write request by
idempotency key; finished records older than 30 days are pruned at startup and once a day) and
`outbox.json` (writes applied locally and not yet acknowledged by the server). With `port: 0` it also
writes `api-port`.
Don't edit or delete them while the client runs; `outbox.json` holds writes the server has not seen.

Keep `port` at 8787 when you use the image: its health check calls `http://127.0.0.1:8787/healthz`.

## Tokens and roles

Each line of `tokens` is `name:role:token`. Names use letters, digits, `-` and `_` and must be
unique; a token is at least 16 such characters. `init` writes a `reader` with role `read` and an
`admin` with role `admin`.

- `read`: every read route and `GET /v1/status`.
- `write`: everything `read` can do, plus the write routes. `init` creates no `write` token; add one
  as described in [Enabling writes](#enabling-writes).
- `admin`: everything `write` can do, plus the routes under `/v1/admin/` (quarantine, and dropping
  a blocked write).

To print the tokens:

```bash
docker compose run --rm --entrypoint cat headless /data/tokens
```

The worker reads `tokens` at start: restart the service after you change it.

## Health, states and exit codes

States: `not_configured`, `bootstrapping`, `restoring`, `live`, `outbox_blocked`, `halted`,
`shutting_down`.

`GET /healthz` answers 200 in `not_configured`, `bootstrapping`, `restoring` and `live`, so the
container shows as healthy in all of them. Healthy means the process is up, not that it is in sync.
To check that, read `GET /v1/status` and look for `state: live`:

```bash
curl -s -H "Authorization: Bearer YOUR_READ_TOKEN" http://127.0.0.1:8787/v1/status
```

The status fields are listed in [packages/headless/docs/api.md](../packages/headless/docs/api.md#status).

`outbox_blocked` happens only with writes enabled: the server refused a queued write for good. The
process stays up, `/healthz` and the read routes answer 503 and nothing more is sent; see
[A blocked write](#a-blocked-write).

A **halt** is a condition that retrying cannot fix. The process stays up in state `halted`,
`/healthz` answers 503 (the container shows as unhealthy) and `/v1/status` gives the reason. The
container does not restart, so it does not loop. Fix the cause (see Troubleshooting), then
`docker compose restart headless`.

The worker exits with these codes. `restart: unless-stopped` starts it again after 75, 76, 77, 78 and 1; 143 is a stop:

| Code | Meaning |
|---|---|
| 75 | Writes only. A fresh start is needed after a write: a change from another device was ordered between this client's writes (`reordered`), the writes queued at the last start were sent (`drain_complete`, `drain_ended`), or an admin dropped a blocked write (`admin_drop`). Normal. |
| 76 | Writes only. A write failed while being applied to the local copy (`apply_throw`); the request got a 422, or a partial 200 if an earlier op already went through, and the local copy is rebuilt. After more than 5 of these in 10 minutes, writes answer 429 until the window has passed. |
| 77 | The local copy must be rebuilt from the server (a newer snapshot, a restore, a quarantined change). Normal. |
| 78 | The server could not be reached during bootstrap. It is retried; Docker spaces the restarts out. |
| 1 | Configuration error (`config:<file or key>`) or an unexpected error (`uncaught`). Docker restarts it as well, so it keeps failing until you fix the cause. |
| 143 | Stopped (`SIGTERM`). |

Logs are JSON lines on stdout: `docker compose logs headless`. The previous exit appears in
`/v1/status` as `last_exit`.

## Enabling writes

Writes are off until you turn them on in `config.json` and hand out a token with role `write`.
`init` does neither.

1. Set `readOnly` to `false`. Leave `allowDestructive` at `false` unless a client needs batch
   edits, rules, or deletes beyond a single transaction (the [op tiers](../packages/headless/docs/api.md#op-tiers) list which ops
   that unlocks):

   ```bash
   docker compose run --rm --entrypoint node headless -e '
     const fs = require("fs"), f = "/data/config.json";
     const c = JSON.parse(fs.readFileSync(f, "utf8"));
     c.readOnly = false;
     fs.writeFileSync(f, JSON.stringify(c, null, 2) + "\n");'
   ```

2. Add a `write` token. This generates one inside the container, appends it to `tokens` (which
   keeps its mode and owner) and prints it once:

   ```bash
   docker compose run --rm --entrypoint sh headless -c \
     'printf "writer:write:%s\n" "$(od -An -tx1 -N24 /dev/urandom | tr -d " \n")" >> /data/tokens && tail -n 1 /data/tokens | cut -d: -f3'
   ```

3. Restart, so the worker reads both files again:

   ```bash
   docker compose restart headless
   ```

A write goes to one of the routes in [packages/headless/docs/api.md](../packages/headless/docs/api.md#writes)
with the `write` token and an `Idempotency-Key` header, a fresh random value (16 to 128 letters,
digits, `-` or `_`) for each new request. Amounts are milliunits:

```bash
curl -s -X POST http://127.0.0.1:8787/v1/transactions \
  -H "Authorization: Bearer YOUR_WRITE_TOKEN" \
  -H "Idempotency-Key: $(od -An -tx1 -N16 /dev/urandom | tr -d ' \n')" \
  -H "Content-Type: application/json" \
  -d '{"accountId": 1, "date": "2026-12-07", "payee": "Coffee", "outflow": 3500}'
```

The client applies the write to its own copy, sends it to the server and waits up to 30 seconds for
the server to acknowledge it:

- `200`: acknowledged. Every other device sees it.
- `202`: applied locally, not acknowledged yet. It is not lost: the outbox survives a crash and a
  restart, and the client keeps sending it. To learn the outcome, repeat the request with the
  **same** key and body, or poll `GET /v1/mutations/{id}` for each id in `mutationIds`.
- `503` with `not_ready` or `pending`: the client is not ready to take a write (not `live`, still
  catching up, or an earlier write still queued). Retry shortly with the same key.

Repeating a request with the same key never applies it twice: the client answers from its ledger.
Keep the key until you have the final answer, and never reuse it for a different request (that
answers 422 `key_reuse`).

The full list of answers is in the [API reference](../packages/headless/docs/api.md#answers-and-refusals).
To turn writes off again, set `readOnly` back to `true` once `outbox_size` in `/v1/status` is 0 and
restart. A worker started read-only with writes still queued exits 1 with `outbox_in_readonly`.

`init --force` writes a fresh `config.json` and `tokens`: `readOnly` is back to `true` and the
`write` token is gone. With writes enabled, redo steps 1 and 2 after any `init --force`.

### A blocked write

If the server refuses a queued write for good (a blocking nack), the client cannot send anything
after it without reordering your changes. It stops in state `outbox_blocked` with reason
`nack_blocked`; `/v1/status` shows the refused write in `last_nack` and `outbox_divergent: true`,
because the local copy holds a write the server does not have. A restart comes back to the same
state.

Check what the write was with `GET /v1/mutations/{id}`, then drop it with the `admin` token:

```bash
curl -s -X POST -H "Authorization: Bearer YOUR_ADMIN_TOKEN" http://127.0.0.1:8787/v1/admin/outbox/MUTATION_ID/drop
```

The client drops every op of that request still queued, exits 75 and rebuilds its copy from the
server. A later request with the same idempotency key answers 409 `dropped`.

## Draining the Push API queue

The [Push API](user/push-api.mdx) queues transactions on the server for the web app to
apply the next time someone opens it. With writes enabled, the client applies them too, so a pushed
transaction reaches every reader without a browser. Every minute while `live` it reads the space's
queue, applies each item it can through the same write engine as a REST write, and marks it
processed. Items for any budget of the space are applied, not only the default budget. An item the write engine refuses (422) stays in the queue for the web app, which may
still apply it; the log names it once (`push drain: item left for the web app`, `why: refused`). Only
an item an admin dropped is marked failed. A read-only client leaves the queue alone.

The drain does not apply the REST op policy. Like the web app's own drain, it runs every op the
Push API queues, including `bankSync.addReviews` and `transactions.deleteTransfer` (closed on REST)
and `transactions.deleteByRef` (destructive), even with `allowDestructive: false`.

- Each item is sent under the web app's own mutation id, `pushq_<item id>`. If a browser drains the
  same item at the same time, the server keeps one copy. The browser that lost the race can show
  its own row until it reloads. In the rare case where the browser lands `pushq_<id>` while the
  client is executing it, the client may restart once (exit 75) to rebuild its copy; it never
  blocks.
- Continuous rules do not run on items the client drains, while the web app runs them on the items
  it drains. If your pushed transactions rely on rules, keep the client read-only and let the web
  app drain the queue.
- Items the client can't judge stay in the queue for the web app: an item that does not decrypt,
  written by a newer version, for an op it does not serve, or for a budget outside the space. The log says why
  (`push drain: item left for the web app`).

## Upgrade

The client and the server must run the same version. Upgrade them together:

```bash
git fetch --tags
git checkout <new release>
docker build -f headless.Dockerfile -t budgero-headless .
```

Then set the same tag on the `budgero` service in the compose file and run:

```bash
docker compose up -d
```

If only one side changes, the client keeps running and logs `server version differs`. It halts only
when the server needs a newer client (`protocol_426`, `format_too_new`). A halt does not clear by itself:
once both sides run the same version, run `docker compose restart headless`.

## Security

- The `headless_data` volume holds the account password, the space key and the API tokens in
  plain files. Anyone who can read the volume can decrypt the budget. Protect it as you protect
  the key.
- The client's copy of the budget is decrypted and not encrypted at rest (see
  [Hooks for non-browser clients](../packages/runtime/README.md#hooks-for-non-browser-clients)).
  This image keeps it in memory only and rebuilds it from the server at every start.
- The API serves your budget in clear text to anyone holding a token. Bind 8787 to `127.0.0.1` or
  to a private network, and never publish it on the internet.
- `GET /v1/debug/db` (role `admin`) returns the decrypted database, and exists only when the worker
  is started with `--bench`, a flag for the test bench. The image does not pass it; without it the
  route answers 404.

## Troubleshooting

Halts (`state: halted`, the reason in `/v1/status`):

| Reason | Cause | Fix |
|---|---|---|
| `version_mismatch` | The version check failed: `url` does not answer as a Budgero API (an error status, or no `build_version`). | Make `url` point at the server's `/api/v1`. |
| `auth_failed` | The server refused the user or password, or the access key (revoked or unknown). | Check `user`; run `init --force` with the right password. For a key, connect again with the CLI. |
| `protocol_426` | The server refused the sync protocol version. | Run the same version on both sides. |
| `space_reset` | The space was reset or no longer exists on the server. | Run `init --force` with the current space ID. |
| `ws_forbidden` | The server refused the WebSocket (403), usually the origin check. | Set `BUDGERO_ORIGIN` to an origin the server allows (see Compose). |
| `format_too_new` | The data was written by a newer version. | Upgrade the client. |
| `unknown_op` | A change uses an operation this version does not know. | Upgrade the client. |
| `key_changed` | The space key was rotated. | Run `init --force` with the new key. |
| `password_changed` | The account password changed. | Run `init --force` with the new password. |
| `bootstrap_failed:download` | The snapshot could not be downloaded or opened. | Check the server logs, then restart. |
| `bootstrap_failed:decrypt` | The snapshot does not decrypt with this key. | Run `init --force` with the space's key. |
| `bootstrap_failed:migrations` | The database schema could not be migrated. | Run the same version on both sides. |
| `bootstrap_failed:unbound_blob` | The snapshot does not say which change it includes. | Save from the web app to upload a new snapshot, then restart. |
| `bootstrap_failed:bad_response` | The server answered with something other than JSON. | Make `url` end in `/api/v1`. |
| `config:budget_not_found` | `budgetId` is not a budget of the space. | Run `init --force` with an ID from the ID Reference card. |
| `access_denied` | The user is not a member of the space, or was removed or blocked. | Check the space ID and the user's membership. |
| `restore_loop` | More than 50 in-process restores in 24 hours. | Check the server logs; restart once the cause is gone. |
| `restore_failed` | The server has no snapshot to restore from. | Save from the web app, then restart. |
| `durable_write_failed` | Writing `quarantine.json` or `failures.json` failed, or, with writes, saving `outbox.json` after an acknowledgement or a drop. | Check free space and permissions on the volume. |
| `outbox_write_failed` | Writes only. A write could not be saved to `outbox.json`; its request got a 202 with `status: unknown`. | Check free space and permissions on the volume, then restart. Repeat the request with the same key to learn its outcome. |
| `queue_cleared` | Writes only. The space was deleted on the server while writes were queued. `outbox.json` is kept. | Those writes can't be delivered. Move `outbox.json` and `ledger.json` aside, then run `init --force` for the space you use now. |

Blocked (`state: outbox_blocked`, reason `nack_blocked`): the server refused a queued write for good.
See [A blocked write](#a-blocked-write).

Exit 1 (the reason is in the logs and in the next `last_exit`, except `config:dir`: an unwritable directory
keeps the exit-info from being written, so only the logs show it):

| Reason | Cause | Fix |
|---|---|---|
| `config:config.json` | `config.json` is not valid JSON or not an object. | Run `init --force`. |
| `config:url`, `config:auth`, `config:user`, `config:spaceId`, `config:budgetId`, `config:port` | That key is missing or invalid (`config:user` also when `auth: accessKey` has a `user`). | Run `init --force`. |
| `config:<other key>` | `config.json` has a key the client does not know. | Remove the key. |
| `config:password`, `config:access.key`, `config:space.key`, `config:tokens` | The file is missing, empty, malformed, not mode `0600` or not owned by the worker's uid (1001 in the image). | Run `init --force`, or fix mode and owner. |
| `config:quarantine.json`, `config:failures.json` | The worker's state file is corrupt. | Move the file aside and restart. |
| `config:dir` | The configuration directory is not writable by uid 1001, often a bind mount owned by your host user. The log names the directory and the uid. | Use a named volume, or `chown 1001:1001` the host directory. |
| `config:locked` | Another worker holds `worker.lock` on the same volume. | Run one client per volume. |
| `outbox_in_readonly` | `readOnly` is `true` but `outbox.json` still holds writes. | Set `readOnly` to `false`, let `outbox_size` reach 0, then turn writes off. |
| `config:argv`, `config:crash-at` | An unknown command-line flag. | Remove the flag. |
| `uncaught` | An unexpected error. | Report it with the logs. |
