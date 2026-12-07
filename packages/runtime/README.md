# `@budgero/runtime`

Local-first runtime for Budgero. Owns everything between the UI and the wire: space
lifecycle, mutation execution (with undo/redo and history), the WebSocket sync transport,
offline queueing, snapshot upload/download, and client-side encryption.

> Part of the Budgero monorepo. **Open source** under [AGPL-3.0](../../LICENSE).

## Architecture

```
src/
├── coordinator/       # RuntimeCoordinator: space activation, lifecycle, dispatch
├── mutation-executor/ # Executes ops, records undo/history, invalidates queries
├── sync-transport/    # WebSocket transport: catch-up, reconnect, format gating
├── database-sync/     # Encrypted snapshot upload/download
├── offline-queue/     # Mutations queued while offline
├── crypto/            # AES-GCM mutation/blob encryption
└── sync-format.ts     # Wire-format versioning (see docs/data-format-versioning.md)
```

The app consumes this package through `AppRuntime`, a thin wrapper that adds app-level
services. All side effects (op execution, query invalidation, history) are injected as
callbacks, so the runtime has no dependency on React or the op registry.

## Develop

```bash
pnpm --filter @budgero/runtime build   # tsc -> dist/
pnpm --filter @budgero/runtime dev     # tsc --watch
pnpm --filter @budgero/runtime test    # vitest run
```

## Hooks for non-browser clients

A client without a UI, such as a headless sync client, can join a space the same way the
web app does. These `RuntimeCoordinatorDeps` fields are optional: when one is absent the
runtime behaves as before.

- `spaceKeySource` — raw key for one space. The key vault serves only that key (no master
  password, no key generation, wrapping or upload) and only that space is activated. The
  local database is written without encryption at rest in this mode, so protect the storage
  it lives on; the key itself is never persisted, uploaded or logged.
- `skipMutationKeys()` — remote mutation keys (`id` or `version:<n>`) to skip before
  decoding; the cursor moves past them.
- `onRemoteApplyFailed(mutation, error, path, precedingVersion, willQuarantine)` — awaited
  when a remote mutation fails to apply, before the cursor moves. If it throws, the current
  catch-up page is abandoned and the cursor does not move past the failure; the caller is
  expected to call `halt()`.
- `onQuarantined(mutation, error)` — a remote mutation was quarantined.
- `onRemoteApplySucceeded(key)` — a remote mutation applied.
- `seedCatchUpFailures()` — read on each activation to seed the apply-failure map.
- `beforeRestore({ reason })` — awaited after a snapshot is downloaded, before it replaces
  the local database.
- `onRestoreCompleted()` — the snapshot recovery after an unsafe catch-up finished.
- `allowUpload()` — checked before every snapshot capture; `false` skips the upload.
  Default: always upload.
- `onMutationAck(id, version)` — awaited when the server acknowledges one of our mutations,
  before the offline queue drops it; the queue still drops it afterwards. If it throws, the
  entry is not dropped and is sent again, so the hook must be idempotent. Default: the queue
  drops the entry directly.
- `onMutationNacked(id, code)` — the server refused a mutation; `code` is normalised
  (unknown codes become `other`). A throw is ignored. Default: none; the entry stays queued
  as today.

`getSyncDiagnostics()` reports `receiveIdle`: `true` when no cursor-moving message is being
handled or buffered behind a running catch-up.

Two coordinator methods serve the same clients and are never called by the web app:

- `halt(reason)` — stops sync for the coordinator's lifetime (no reconnect, uploads or
  restores); the database stays open for reads.
- `settledAfterRestore()` — resolves when catch-up completes on the connection opened after
  the latest restore.

`ExternalKeyMismatchError`, `NoWorkspaceToActivateError` and `WorkspacesOfflineError` are
exported so callers can tell these failures apart from other errors.
