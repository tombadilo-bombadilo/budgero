# Headless client for a self-hosted server

## What it is

The headless client is a Node process that joins one space the way a browser does. It downloads the
encrypted snapshot, decrypts it with the space key, follows live changes over the sync WebSocket and
serves the result over a local, read-only REST API. The API is described in
[packages/headless/docs/api.md](../packages/headless/docs/api.md).

End-to-end encryption is unchanged. The server still sees only ciphertext. The space key stays on
the host that runs the client.

The client reads only. It never sends a change or uploads a snapshot.

## Requirements

- A Budgero self-host server you run with Docker Compose (see the
  [self-hosting guide](user/self-hosting-guide.mdx)).
- A checkout of this repository at the **same release tag** as the server image. The client asks
  the server for its version at every start and halts with `version_mismatch` if the two differ.
  A server on `budgero/budgero:latest` moves to a new version on the next pull, so pin the server
  image to a tag.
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
a configuration already exists. Pass `--force` to replace it.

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
| `config.json` | `url`, `user`, `spaceId`, `budgetId`, and optionally `port` (default 8787). Any other key is an error. |
| `password` | The account password. |
| `space.key` | The space key, base64 of 32 bytes. |
| `tokens` | API tokens, one per line. |

`password`, `space.key` and `tokens` must be regular files with mode `0600`, owned by the uid the
worker runs as (1001 in the image). `init` writes them that way. On a fresh named volume no `chown`
is needed. If any of them is missing, has another mode or another owner, the worker exits 1 with
`config:<file>`.

The worker also writes `halts.log`, `quarantine.json`, `failures.json`, `exit-info` and
`worker.lock` in the same directory.

Keep `port` at 8787 when you use the image: its health check calls `http://127.0.0.1:8787/healthz`.

## Tokens and roles

Each line of `tokens` is `name:role:token`. Names use letters, digits, `-` and `_` and must be
unique; a token is at least 16 such characters. `init` writes a `reader` with role `read` and an
`admin` with role `admin`.

- `read`: every read route and `GET /v1/status`.
- `admin`: everything `read` can do, plus the quarantine routes under `/v1/admin/`.
- `write`: accepted in the file. It currently grants only read access; writes come in a later
  release.

To print the tokens:

```bash
docker compose run --rm --entrypoint cat headless /data/tokens
```

The worker reads `tokens` at start: restart the service after you change it.

## Health, states and exit codes

States: `not_configured`, `bootstrapping`, `restoring`, `live`, `halted`, `shutting_down`.

`GET /healthz` answers 200 in `not_configured`, `bootstrapping`, `restoring` and `live`, so the
container shows as healthy in all of them. Healthy means the process is up, not that it is in sync.
To check that, read `GET /v1/status` and look for `state: live`:

```bash
curl -s -H "Authorization: Bearer YOUR_READ_TOKEN" http://127.0.0.1:8787/v1/status
```

The status fields are listed in [packages/headless/docs/api.md](../packages/headless/docs/api.md#status).

A **halt** is a condition that retrying cannot fix. The process stays up in state `halted`,
`/healthz` answers 503 (the container shows as unhealthy) and `/v1/status` gives the reason. The
container does not restart, so it does not loop. Fix the cause (see Troubleshooting), then
`docker compose restart headless`.

The worker exits with these codes. `restart: unless-stopped` starts it again after 77, 78 and 1; 143 is a stop:

| Code | Meaning |
|---|---|
| 77 | The local copy must be rebuilt from the server (a newer snapshot, a restore, a quarantined change). Normal. |
| 78 | The server could not be reached during bootstrap. It is retried; Docker spaces the restarts out. |
| 1 | Configuration error (`config:<file or key>`) or an unexpected error (`uncaught`). Docker restarts it as well, so it keeps failing until you fix the cause. |
| 143 | Stopped (`SIGTERM`). |

Logs are JSON lines on stdout: `docker compose logs headless`. The previous exit appears in
`/v1/status` as `last_exit`.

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

If only one side changes, the client halts with `version_mismatch`. A halt does not clear by itself: once
both sides run the same version, run `docker compose restart headless`.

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
| `version_mismatch` | The client and the server run different versions, or the version check failed. | Build the client and pin the server at the same tag. |
| `auth_failed` | The server refused the user or password. | Check `user`; run `init --force` with the right password. |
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
| `durable_write_failed` | Writing `quarantine.json` or `failures.json` failed. | Check free space and permissions on the volume. |

Exit 1 (the reason is in the logs and in the next `last_exit`, except `config:dir`: an unwritable directory
keeps the exit-info from being written, so only the logs show it):

| Reason | Cause | Fix |
|---|---|---|
| `config:config.json` | `config.json` is not valid JSON or not an object. | Run `init --force`. |
| `config:url`, `config:user`, `config:spaceId`, `config:budgetId`, `config:port` | That key is missing or invalid. | Run `init --force`. |
| `config:<other key>` | `config.json` has a key the client does not know. | Remove the key. |
| `config:password`, `config:space.key`, `config:tokens` | The file is missing, empty, malformed, not mode `0600` or not owned by uid 1001. | Run `init --force`, or fix mode and owner. |
| `config:quarantine.json`, `config:failures.json` | The worker's state file is corrupt. | Move the file aside and restart. |
| `config:dir` | The configuration directory is not writable by uid 1001, often a bind mount owned by your host user. The log names the directory and the uid. | Use a named volume, or `chown 1001:1001` the host directory. |
| `config:locked` | Another worker holds `worker.lock` on the same volume. | Run one client per volume. |
| `config:argv`, `config:crash-at` | An unknown command-line flag. | Remove the flag. |
| `uncaught` | An unexpected error. | Report it with the logs. |
