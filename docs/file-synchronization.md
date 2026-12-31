# File synchronization

## Purpose

This document describes the current synchronization mechanism used by OrgNote across:

- `orgnote-client`
- `orgnote-api`
- `orgnote-backend`
- `orgnote-cli`

It documents the implementation as it exists today. The goal is to make the current behavior easy to understand, debug, and evolve.

## Scope
        
This document covers:

- sync triggers in the client and CLI
- shared sync planning in `orgnote-api`
- queueing and persistence on the client
- upload, download, delete, and conflict behavior
- backend sync endpoints, metadata, blob storage, and websocket invalidation
- local sync state and version tracking
- the current code map with file and line references

This document does **not** describe a proposed redesign.

---

## High-level architecture

OrgNote synchronization is built around four cooperating layers:

1. **Trigger layer**
   - The client or CLI decides when a sync should run.
2. **Planning layer**
   - `orgnote-api` compares local files, remote changes, and stored sync state.
   - It produces a sync plan with uploads, downloads, local deletes, and remote deletes.
3. **Execution layer**
   - The client enqueues operations into a tab-local queue.
   - The CLI executes the same operations directly.
4. **Server layer**
   - The backend stores file metadata, versions, tombstones, and content-addressed blobs.
   - It also emits websocket notifications after remote changes.

```mermaid
flowchart LR
  A[Client app / CLI] --> B[Shared sync planner<br/>orgnote-api/src/sync]
  B --> C{Sync plan}
  C -->|upload| D[Remote API]
  C -->|download| D
  C -->|delete remote| D
  C -->|delete local| E[Local filesystem]
  D --> F[Backend sync service]
  F --> G[Metadata repository]
  F --> H[Blob storage]
  F --> I[Websocket notification]
  I --> A
```

---

## Core concepts

### Sync plan

A sync run produces a plan with four operation groups:

- `toUpload`
- `toDownload`
- `toDeleteLocal`
- `toDeleteRemote`

The shared planner is implemented in:

- `orgnote-api/src/sync/create-sync-plan.ts`
- `orgnote-api/src/sync/plan.ts`

### Sync state

Both the client and CLI persist per-file sync metadata. That state is used to detect:

- local changes
- remote changes
- local deletions
- version conflicts
- prior errors
- conflict copies

### Version-based conflict detection

An upload without `expectedVersion` is create-only. Updating an existing path (including a tombstone) requires its matching positive version. DELETE requires a positive planned version. A version mismatch returns HTTP `409`.

### Content-addressed blobs

The backend stores file contents by content hash. Metadata points to blobs. This prevents re-uploading identical content when the hash is already known.

### Tombstones

Remote deletions are represented as soft-deleted metadata rows. This allows other clients to observe deletions through incremental change queries.

---

## End-to-end flow

### Standard client flow

```mermaid
sequenceDiagram
  participant U as User / App lifecycle
  participant C as orgnote-client
  participant P as orgnote-api planner
  participant Q as Client sync queue
  participant B as orgnote-backend
  participant S as Blob storage
  participant W as Websocket

  U->>C: Trigger sync
  C->>P: recoverState()
  C->>P: createSyncPlan()
  P->>B: GET /sync/changes
  B-->>P: incremental remote changes + serverTime
  P-->>C: SyncPlan
  C->>Q: enqueue operations
  Q->>B: upload/download/delete requests
  B->>S: store or load blobs
  B-->>Q: versions / file bytes / delete result
  B->>W: emit sync event
  W-->>C: invalidate / prompt sync
```

### Standard CLI flow

```mermaid
sequenceDiagram
  participant U as User
  participant CLI as orgnote-cli
  participant P as orgnote-api planner
  participant B as orgnote-backend
  participant S as Blob storage

  U->>CLI: orgnote sync
  CLI->>CLI: validate config
  CLI->>CLI: create local backup if enabled
  CLI->>P: recoverState()
  CLI->>P: createSyncPlan()
  P->>B: GET /sync/changes
  B-->>P: incremental changes + serverTime
  P-->>CLI: SyncPlan
  CLI->>B: execute upload/download/delete
  B->>S: store or load blobs
  B-->>CLI: operation result
  CLI-->>U: log summary and stats
```

---

## Detailed behavior by repository

### `orgnote-client`

#### What the client is responsible for

The client is responsible for:

- deciding when sync should run
- preventing sync when the environment is not valid
- building a sync plan through `orgnote-api`
- converting the plan into tab-local queue tasks
- executing queue items one at a time
- preserving queue state across restarts
- exposing sync controls in the UI

#### Main sync store

The main client entry point is `orgnote-client/src/stores/sync.ts`.

Current behavior:

1. `sync()` first checks whether synchronization is prohibited.
2. It recovers persisted sync state.
3. It calls `createSyncPlan()` from `orgnote-api`.
4. If the plan is not empty, it enqueues plan operations.

Key details:

- sync is blocked when the user is inactive
- sync is blocked when `config.synchronization.type === 'none'`
- sync is blocked after an HTTP `426 Upgrade Required` compatibility error
- content hash checking is enabled during planning

#### Client triggers

The client can start sync from several paths:

- manual command
- debounced buffer saves, filesystem actions, and recursive native or polling watcher events
- vault listing on resume and every ten minutes, with hourly full verification while the client is running
- app activation or resume
- post-activation flow
- remote config bootstrap

This means the system mixes:

- explicit user-triggered sync
- lifecycle-triggered sync
- file-change-triggered sync
- configuration bootstrap through the same remote sync API

#### Queue-based execution

The client does not execute the sync plan immediately inside the store. It converts the plan into tab-local queue tasks.

The queue runs one task at a time with `deduplicationStrategy: 'replace'` and `maxRetries: 0`. The client waits for the upload/download batch to succeed before enqueueing deletes. A stale observation can trigger one fresh planning pass, not a retry of the old task.

Tasks carry a plan ID, not file bodies. Execution requires a live binding to the same server, user, filesystem session, root, storage key and cache generation. Persisted tasks alone cannot authorize writes after restart or a vault switch. A profile mismatch requires review and a local cache reset. Reset rotates the generation and retains unresolved conflicts without reusing old versions as deletion evidence.

#### Queue ownership

The sync queue uses Better Queue's in-memory store. A second tab cannot take another tab's tasks or consume completion events intended for its waiters. The durable recovery inputs are the files, confirmed versions and attempted hashes, not the work list. Startup creates a new comparison; old Dexie sync tasks are not resumed. Other queues retain their persistent store.

#### Sync settings and exported profile

The client exposes sync settings through a dedicated UI container. It also supports exporting a local sync profile built from:

- app configuration
- the first API token
- current server-derived endpoints

This exported profile is intended for CLI/bootstrap usage.

#### Remote config bootstrap

The client uses the same sync API to fetch `config.toml` during bootstrap. That flow only applies the remote configuration when the local file still matches the default config content.

This is an important special case:

- it is sync-related
- it uses the sync transport
- but it synchronizes configuration instead of note content

---

### `orgnote-api`

#### What `orgnote-api` is responsible for

`orgnote-api` contains the shared synchronization engine used by both the client and CLI.

It is responsible for:

- scanning local files
- loading persisted sync state
- hashing local file contents
- detecting local deletions
- fetching remote changes
- producing a deterministic sync plan
- providing shared upload/download/delete/conflict operations
- exposing generated sync API bindings

#### Sync plan creation

The orchestration entry point is `orgnote-api/src/sync/create-sync-plan.ts`.

The current sequence is:

1. load stored sync state
2. list the vault or the ancestors of known edited files
3. fetch remote changes from the checkpoint or legacy time bound; expand a partial listing if remote files or reset review require it
4. hash local candidates, inferring missing tracked paths only from a complete listing
5. validate path identities, compare revisions and apply the deletion safeguards below

#### Decision engine

The core decision logic lives in `orgnote-api/src/sync/plan.ts`.

It compares three data sources:

- local files
- remote files
- stored sync state

From that comparison it decides:

- upload local file
- download remote file
- delete local file
- delete remote file
- do nothing

A missing entry in an incremental response is not a tombstone. A changed local file normally uploads against the stored version. A newer live remote revision downloads over an unchanged confirmed local file. Matching bytes can confirm a revision without rewriting the file. Divergent edits go through a conditional upload and [conflict handling](#conflict-handling). Paths marked `conflict` are skipped, even if the rest of the plan is empty.

#### Shared operation helpers

`orgnote-api/src/sync/operations/*` contains shared helpers for:

- upload
- download
- delete local
- delete remote
- synced-file state transitions
- conflict handling

These helpers update sync state during execution so the planner can make correct decisions on the next run.

#### Generated remote API

The generated API client in `orgnote-api/src/remote-api/api.ts` exposes the sync HTTP surface used by the client and CLI.

Important sync parameters include:

- `since`
- `limit`
- `cursor`
- `X-Content-Hash`
- `expectedVersion`

#### Shared models

`orgnote-api` also defines the shared sync contracts:

- sync state store contract
- queue store contract
- queue task contract
- sync profile schema
- command identifiers and i18n keys

#### Adjacent legacy utility path

There is also an older note-diff utility path in:

- `orgnote-api/src/models/sync.ts`
- `orgnote-api/src/utils/find-notes-files-diff.ts`

These files are sync-adjacent, but they are separate from the current `src/sync/*` planning pipeline. They should be treated as related historical utilities, not the primary active architecture.

---

### `orgnote-backend`

#### What the backend is responsible for

The backend is the source of truth for:

- remote file metadata
- file versions
- remote tombstones
- blob storage references
- incremental change feeds
- conflict detection
- storage quota enforcement
- websocket sync notifications

#### HTTP endpoints

The backend sync API currently exposes:

- `GET /sync/changes`
- `PUT /sync/files`
- `GET /sync/files`
- `DELETE /sync/files`

These endpoints are registered by the sync handler and wired from `main.go`.

#### Database deployment

The Compose stacks run one authenticated MongoDB member (`rs0`). The backend waits for a primary before migrations. See the [upgrade and rollback procedure](../orgnote-backend/mongo/README.md) before the first deployment. The legacy protocol is the default. Enabling the replica set alone does not enable history.

#### Enabling revision history

1. Verify `sh mongo/smoke.sh` in `orgnote-backend` on a Docker + Go host. It uses a temporary authenticated replica set, not the production database. Verify the backup, restore procedure and object-store capacity.
2. Stop **all** other writers, including old backend binaries. Set `SYNC_HISTORY_ENABLED=true` for one backend in the environment file (or the GitHub deployment environment variable). Before writing the activation marker, the backend decodes all existing rows and rejects missing identities, nonpositive versions or live files without hashes. Repair these from verified backups; never invent missing hashes. The single-instance migration verifies transaction support, adds indexes, assigns sequence zero to pre-existing paths, seeds only the current version or tombstone, and recomputes active storage usage. A failed migration resumes on restart. Never mix old and new backends.
3. After activation the database marker prevents this binary from restarting in legacy mode. Leave the flag on. Rollback requires a coordinated restore of the compatible database and object store, not a switch to an older writer. Validate dev before production.
4. Leave `SYNC_RESET_ENABLED` **off**. There is no guided rebind yet; existing devices stop after a reset, and re-adding files can conflict with retained tombstones. The single transaction can also time out on large accounts. History does not require reset.
5. Before production activation, require a released generation-aware client via `MIN_CLIENT_VERSION` (`SYNC_MIN_CLIENT_VERSION` in the GitHub deployment environment) and retire legacy CLI installations separately. Version middleware alone does not reject missing headers. Do not enable reset based on version numbers alone.

A write stages the hash-verified blob before publication. The transaction locks the owner's `sync_heads` row, validates generation, version and quota, retains immutable `sync_revisions` records and updates `file_metadata`, `usedSpace` and the owner's sequence together. No notification or external upload runs in the retryable transaction. Quota counts live file bytes and current-generation conflict packets, not retained file revisions. The legacy hourly quota rewrite is disabled in this mode.

Authenticated history endpoints under `/sync`:

- `GET /history?path=...&before=...&limit=...` lists metadata newest first (`before` exclusive; default 100, maximum 500).
- `GET /history/download?path=...&version=...` reads verified bytes for the authenticated owner only. A tombstone has no downloadable content.
- `POST /history/restore?path=...&version=...&expectedVersion=...` requires `X-Sync-Generation`. It publishes a new version only when the current version matches, even when restoring over a tombstone.

#### Remote reset

When enabled, send `X-Sync-Generation` to `POST /sync/reset/preview`. Review the live-file count. After explicit approval send the returned token as the JSON `token` field to `POST /sync/reset/confirm` within five minutes. An intervening write, another preview, generation change or replay invalidates the token. A single transaction retains revisions, tombstones live paths, clears the active quota counter and rotates the generation. Large resets can exceed transaction limits and abort. This is not a permanent purge.

After reset the server rejects legacy change requests and mutations without the current generation. Previously bound devices must stop on HTTP 409; do not retry using a new generation. Preserve the previous vault, review differences, clear the old sync binding and connect an empty vault. Copy back only reviewed changes. A nonempty vault without a generation cannot bind automatically after a reset.

#### Incremental remote changes

Clients request `GET /sync/changes` with `X-Sync-Protocol: 2`. With history enabled, `X-Sync-Checkpoint` resumes a completed range; `cursor` continues pages within one fixed upper sequence and generation. New clients bootstrap without a timestamp. Results are latest metadata per path, not an event log. A row updated past the current upper bound appears in the next round. Page and checkpoint tokens are owner-scoped; authorization still comes from the authenticated request. There is no time-based expiry while tombstones are retained.

Preview never commits a checkpoint. Execution pins the generation before writes, sends it on PUT and DELETE, and commits the checkpoint on success. After an incomplete round, the state may instead store a replay position together with unresolved remote metadata. The next scan merges that metadata with the newer delta. Missing, mismatched or downgraded generations require review. A legacy server does not advertise a checkpoint; unbound clients fall back to the old timestamp request.

The legacy backend uses:

- `updatedAt`
- `_id`
- pagination cursor

The legacy feed orders by timestamp and ID. The backend takes `serverTime` before reading. Consumers keep the first page’s checkpoint and reject repeated cursors. The next poll includes the boundary millisecond; the planner reconciles duplicate revisions. This is not commit ordering: a delayed write with an older timestamp can still be missed.

#### Upload behavior

Legacy upload flow on the server:

1. normalize file path
2. enforce maximum file size
3. compute content hash
4. verify the client-provided hash if present
5. enforce user storage quota
6. upload blob only if the hash is not already referenced
7. upsert metadata with optimistic version checking
8. emit a websocket sync notification

#### Download behavior

Download flow on the server:

1. normalize file path
2. resolve metadata by path
3. reject deleted entries
4. load the blob by content hash
5. return bytes with metadata-derived version information

#### Delete behavior

Delete flow on the server:

1. normalize file path
2. require a positive `expectedVersion`
3. soft-delete only the matching metadata revision
4. emit a websocket sync notification

Deletes are represented as tombstones rather than immediate hard deletes.

#### Metadata repository

The metadata repository is the most important backend sync component.

It is responsible for:

- querying changes incrementally
- tracking `version`
- enforcing optimistic locking
- soft deletion
- tombstone retention cleanup
- referenced-hash lookup for garbage collection
- total usage calculation for quota checks

#### Blob storage

Blob storage is content-hash keyed.

Current shape:

- interface defined in `infrastructure/storage.go`
- implementation in `infrastructure/s3_storage.go`
- path format is `<user>/<contentHash>`

This means metadata and blob storage are intentionally separated.

#### Websocket invalidation

The backend emits a `sync` event after upload and delete operations. The websocket handler fans this event out to connected clients and can exclude the originating socket.

This is not a full state replication channel.

It is an **invalidation signal** that tells clients they should refresh or re-run sync logic.

```mermaid
flowchart TD
  A[Upload or delete request] --> B[SyncService]
  B --> C[Update metadata repository]
  C --> D[NotifySync]
  D --> E[Websocket handler]
  E --> F[Connected clients]
  F --> G[Run or schedule sync]
```

---

### `orgnote-cli`

#### What the CLI is responsible for

The CLI provides a non-UI synchronization flow for local folders.

It is responsible for:

- reading published sync configuration
- validating required config values
- making a local backup before sync when enabled
- constructing a local filesystem adapter
- constructing persistent sync state
- creating a shared sync plan through `orgnote-api`
- executing the plan directly
- reporting operation and summary logs

#### Command flow

The CLI entry point exposes `sync` and `validate-config`.

The `sync` command path:

1. validates configuration
2. creates a backup if enabled
3. initializes the API, filesystem, sync state and merge base store
4. recovers interrupted state and builds a plan
5. runs transfers before deletes, withholding deletes after transfer errors
6. rebuilds the plan and retries once if every execution failure was a `SyncReplanError`
7. reports stored conflicts and blocked paths as unresolved errors, even with no operations. Interactive terminals list the paths; logs report the count. Only an error-free final plan advances timestamps for unchanged paths.

#### Persistent sync state

The CLI keys state and merge bases by a digest of the server URL, profile name, token, canonical root, device and inode. Changing roots or rotating the token starts fresh rather than inheriting deletion evidence. This is not a stable server-issued account identity. `--force` is disabled; it cannot clear unresolved work or approve deletions.

During transfers the CLI writes a versioned `journal: 1` marker in its JSON snapshot and appends one flushed record to the adjacent `.journal` per file update or removal. The next batch write (including a checkpoint) or restart folds those records into an atomically replaced snapshot **before** removing the journal. On POSIX the CLI flushes the parent directory after replacing the snapshot, before appending records or removing the journal. A failed flush stops further writes. Windows lacks directory fsync through Node, so power-loss durability there is weaker. An unmarked snapshot ignores leftover records. Only newline-terminated records are committed; a missing required journal, invalid complete record or append error stops sync. Keep both files together when backing up state. Do not downgrade a CLI with an active journal; let the current version compact it first.

#### SDK wrapper

The CLI SDK wraps the generated sync API for:

- multipart upload
- remote download
- remote delete
- bearer-token authentication

#### Backup strategy

With a backup directory and positive `backupCount`, the CLI finishes the new ZIP before pruning older archives matching its naming pattern for that root. Unrelated ZIPs are left alone. A missing backup directory setting or zero count disables backups. The client does not make a full pre-sync archive.

---

## Planning algorithm in detail

The planner is the center of the current architecture.

```mermaid
flowchart TD
  A[Load persisted sync state] --> B[Scan local files]
  B --> C[Fetch remote changes]
  C --> D[Expand listing if needed]
  D --> E[Hash local candidates]
  E --> F[Check for deletions only on complete listings]
  F --> G[Compare local vs remote vs stored state]
  G --> H[Build SyncPlan]
  H --> I[toUpload]
  H --> J[toDownload]
  H --> K[toDeleteLocal]
  H --> L[toDeleteRemote]
```

### Inputs

The planner needs:

- local filesystem snapshot
- stored sync state
- remote change list
- server time

### Local file change detection

New, recreated and pending files are candidates for upload. Otherwise the planner compares hashes, falling back to size and modification time if hashes are unavailable. An error alone is not evidence of an edit.

The client coalesces changed paths, including both sides of a rename. For confirmed live files it lists only their ancestor directories, checks sibling names for aliases and always hashes the named files, even with unchanged metadata. A partial listing never proves a deletion. Unknown, missing or ambiguous entries, pending replay, remote file changes, reset review and full verification require a complete listing. The CLI has no watcher and always lists the whole vault.

The planner lists up to eight directories and hashes up to four files concurrently. It yields during long listings. Electron shares a budget of 16 entry reads across directory listings and watcher scans. IndexedDB scans matching keys and loads direct children in batches of 64 instead of reading every note for each directory. A root listing can still enumerate all keys.

With `reuseVerifiedHashes`, the planner skips reading a file whose size and mtime equal its confirmed synced entry, and reuses that entry's hash. A file is always reread if it was modified in the last five seconds, if it has a pending upload attempt, or if the adapter reports no mtime.

If a watcher misses an external edit, saving a different file may not discover it. On resume and every ten minutes while running, the client lists the vault and reuses verified hashes for unchanged files. This catches missed edits with changed size or mtime. An edit that keeps both can still evade that shortcut. A full verification therefore rehashes everything at startup, after a reset or account change, on the retry after a stale observation (`SyncReplanError`), and when the last successful full pass is an hour old (`FULL_VERIFICATION_INTERVAL_MS`). A missing, non-finite or future time (clock rollback) also forces one. Only a full pass that both planned and executed without error resets that clock. The client keeps the time in memory, and every interval it requests a full pass and starts a sync, even when idle. The request stays pending until a full pass succeeds; the CLI stores `verifiedAt` in its state file, so each run follows the same rule but nothing runs between invocations.

Recovering a lost upload reply confirms remote bytes without writing them, so it records mtime 0 and the next plan rereads the file. A normal download records the mtime only if stat, read and stat agree and the bytes match; an edit landing in between records mtime 0, and an edit after it changes the mtime, so either way the next plan rereads.

`bun scripts/benchmark-sync-scan.ts` in `orgnote-api` compares full and incremental planning on synthetic in-memory vaults.

### Remote file change detection

The planner keeps the highest revision per path. Invalid versions, regressions against stored versions and contradictory metadata for the same revision put the affected path in `plan.blocked`. It is held for review without preventing unrelated paths from syncing.

### Deletion safeguards

- A missing, non-ignored local file can trigger DELETE only from confirmed live state without an outstanding upload attempt. Execution rechecks absence and sends the planned version. A `409` requires fresh comparison, not a delete against the newer version.
- A new remote tombstone removes a local file only if its hash still matches the confirmed base. If both sides deleted the file, sync records the tombstone without deleting more bytes. A local recreation can upload against a known tombstone.
- An edit opposite a deletion is a conflict, not permission to restore or discard the edit. A failed fetch or generic `404` is not deletion evidence.
- Scan failures and broken links stop planning. Ambiguous case or Unicode paths are isolated for review. A scan with no local files, or a plan that would delete at least 10 files across both sides, holds destructive operations but allows unrelated transfers. Recording an already absent local file does not count.
- **Creating and deleting in the same sync:** a possible rename with different content or multiple matching paths holds the deletion for review, even if the two actions were unrelated. The new file still transfers. A unique byte-identical move is checked against the acknowledged destination before the old path is removed.
- **Renaming an open note in the client** (the rename command or `title-file-sync`) saves pending edits and, when it saved something, waits up to 10 seconds for a sync of the old path before moving the file. This is best effort: it only improves the odds that the move is a unique byte-identical match. A sync that resolves can still have uploaded nothing, and another device may never see the intermediate version. Anything the planner cannot pair, such as offline renames or edits typed during the move, falls back to the deletion review above.
- Before executing transfers, the client and CLI persist holds only on the specific deletions that require review. An unrelated download cannot authorize a deletion on the next scan. Review the proposed local and remote removals using **Review held sync deletions** or `orgnote-cli sync --review-deletions` in an interactive terminal. Approval is scoped to that plan. Each deletion still checks its preconditions; it cannot bypass quarantine or authorize a retry.

### New remote files

Remote files that are not in the local snapshot and are not tracked as deleted locally are downloaded.

---

## Writer coordination

Emacs runs one CLI process per account. Each sync and conflict command passes the selected configuration file through `ORGNOTE_CONFIG_PATH`. Saves and socket events during a run request one further comparison instead of killing the process. Delayed and queued saves use the absolute config path captured when the request was made. Its WebSocket ID reaches the CLI through `ORGNOTE_SOCKET_ID` and is sent as `X-Socket-ID`. Echo suppression reduces redundant work; it is not a lock.

Before backup, the CLI takes an immediate SQLite transaction in the user configuration directory, keyed by the vault device and inode. Profiles targeting the same vault compete for the same lock. A competing process reports busy; exiting releases ownership. The lock does not cover other OS users, external editors or the app.

Client triggers share completion through the pending comparison. Where Web Locks are available, tabs take the same origin-wide writer lock and refresh persisted state before planning. Without Web Locks, coordination is limited to one JS instance. Socket opens and app resume request catch-up. Selected network and transient HTTP failures restart comparison after 500 ms and 1500 ms, not a replay of the old write. Permanent failures such as insufficient storage require corrective action.

## Execution model

### Client execution model

The client transforms the plan into queue tasks. That queue runs serially in the owning tab.

Benefits of the current approach:

- fewer overlapping sync writes
- rejection of tasks detached from their active plan
- fresh comparison after stale observations
- better UI-level observability of progress and failures

Tradeoffs:

- more moving parts than direct execution
- a restart needs a new comparison
- stale queued items can delay fresh work if not managed carefully

### CLI execution model

The CLI executes the same shared operations directly in process.

Benefits:

- simpler runtime model
- easier debugging from logs
- fewer infrastructure dependencies than the app queue

Tradeoffs:

- no durable task queue
- long sync runs live entirely in the command process

---

## Snapshot and mutation safety (phase 0)

Uploads read a snapshot at execution, check it against the planned hash and send those same bytes. Sync records `attemptedHash` separately from the confirmed base. An acknowledgement confirms the sent bytes and returned version, not a later disk read. A subsequent local edit requires another comparison. If saving the merge base fails, sync removes the unusable base and reports the error.

After a lost reply, a newer remote revision matching the attempted hash can confirm that upload without overwriting newer local edits. Recovery marks interrupted legacy transfers pending rather than trusting them as deletion evidence.

Downloads verify the response hash against the bytes and check the planned hash and version when available. Without a version header, a planned hash is required for a versioned download. Before mutation, sync rechecks the local hash or expected absence. The client also defers for unsaved, loading or saving buffers. Identical content is not rewritten.

Cooperating sync writers serialize local mutations per path. The client stages replacements and keeps `.sync-prior-*` files; the CLI uses staging and recovery entries under `.sync-state`. These checks are **not** atomic compare-and-swap against external editors. When a deletion and a new path occur in the same direction in one plan, sync pairs them only for a unique matching hash on each side. It records the destination before transfers, then checks its acknowledgement and disk bytes before deleting the original. An interrupted move without that destination, a rename with edits, or multiple matches needs deletion review. This can also hold an unrelated deletion when a new file appears. A move is still two operations, not an atomic server rename. Changes observed in separate plans cannot reliably be linked.

## Conflict handling

On an upload `409`, identical remote bytes can confirm the revision. For eligible files with a verified common base, sync tries a three-way merge and conditionally uploads a clean result. Ambiguous insertions and replacement boundaries are not safe automatic merges. A second version race requires replanning.

The merge base must match the path, confirmed version, hash and generation. A pre-upgrade cache entry without a generation may still be used if its version and bytes match confirmed state. If the cache is missing, only a known base in the pinned generation can be fetched from `GET /sync/history/download`. A missing revision is not permission to guess a base. Sync excludes binary, invalid UTF-8, BOM, armored OpenPGP and oversized inputs on all three sides. The general text merger is still `diff-match-patch`: in a comparison on synthetic notes, `node-diff3` 4.0.0 treated independent changes to two adjacent Org headings as a conflict. TOML still uses the config merger.

For `.org` files with reordered IDs, sync can combine a pure reorder on one side with edits on the other. It uses parser offsets to copy exact source ranges, not regenerated Org syntax. Only inputs up to 32 KiB each with flat, uniquely identified headings, a stable preamble, unchanged ID set and final newlines qualify. Duplicate IDs, competing moves, ambiguous ownership, a missing parser or invalid ranges require manual review. The CLI loads the existing parser on an Org upload conflict. Adding IDs or headings on one side while retaining the original order can still merge with an independent edit. A plain heading capture can also merge with an independent body edit. When both sides add different plain headings, even in different sections, sync asks for review. Competing changes to the same heading line or uncertain heading moves also go to review.

For merge-eligible files (Org, Markdown and OrgNote config up to 512 KiB), sync detects ordered Git conflict blocks (`<<<<<<<`, `=======`, `>>>>>>>` at the start of lines, with matching widths). It warns on ordinary uploads without changing the bytes or preventing the transfer. A block in any merge input or result prevents automatic merging. This is a conservative text check, not Org syntax: examples in documentation can trigger it too.

### Local conflict recovery

An ambiguous edit leaves the live path untouched. Sync pins the raw bytes of each surviving alternative and a manifest before marking the file conflicted. A deletion, an unknown remote lineage and a zero-byte file are distinct. The manifest includes the confirmed base reference when known, not a decrypted copy. If persistence fails, the operation fails. Recovery rebuilds missing conflict flags before planning. It can quarantine a known path with damaged bytes; if a broken manifest has no matching state entry and the path is unknowable, the CLI stops rather than guessing which note is safe to change.

- CLI: interactive `Review:` lines point to `~/.config/orgnote/conflicts/<binding>/<id>/`. Inspect `manifest.json` and the available `local.bin` and `remote.bin` in an external editor. Do not edit snapshots in place. Keep the configuration directory outside the vault. Changing the token or root changes the binding.
- Client: alternatives stay in the current profile’s IndexedDB records until resolved. Selecting a conflict notification opens **Review sync conflicts**. Clearing browser or app storage removes unresolved alternatives.
- Existing `.sync-conflict-*` files remain untouched and excluded from sync. Legacy conflict paths remain visible in state. They do not prove ancestry.

### Cross-device conflict recovery

With history enabled, the first page of each v2 feed advertises `conflicts`, an array of current-generation `{ id, path }` references. An empty array enables replication; a missing field means local recovery only. Preview never transfers snapshots. Execution compares the list with private storage after ordinary transfers, including when a transfer has just detected a conflict. Legacy entries without a generation are not uploaded.

**Privacy:** This sends both original on-disk alternatives to the same authenticated server as ordinary sync, including edits that never became a server revision. Use HTTPS. Encrypted bytes stay encrypted; plaintext files and paths are not encrypted by this feature. No device binding or decrypted merge base is sent. CLI ignore rules also apply to replication. The client uses the same built-in exclusions as its note planner.

`PUT /sync/conflicts` sends a UTF-8 JSON header, a newline, then raw local and remote bytes. The header carries the local byte count. The server checks the generation and both side hashes, stages the content-addressed blob, then atomically pins the reference and charges quota once. A new pin invalidates any reset preview. `GET /sync/conflicts?id=…` requires the same owner and active generation. The receiver verifies the manifest ID and hashes before pinning under its own binding. Receiving a replica never changes the live note, freezes that path, or republishes it. Explicit resolution is allowed only when the working file matches the server and no local conflict owns that path. Independent edits still follow normal conflict checks. Use CLI `Snapshot:` locations or the client review.

Replication failures warn and retry on the next sync without changing the success of ordinary file transfers. Local conflicts still require review. The entire packet must fit `MAX_FILE_SIZE` and the remaining quota. The server retains at most 256 records per owner, including prior generations. If a limit is reached, resolve conflicts or keep the CLI copies before clearing device storage.

### Reviewing and resolving conflicts

- Client: run **Review sync conflicts**, or select a conflict notification. Any text file (valid UTF-8, no NUL, BOM or armored OpenPGP, up to 512 KiB) opens in one column: the server version is shown removed, the local version is the editable result. Each block offers **Use local** or **Use server**; the result can also be edited directly, then **Save merged result** publishes it as a manual draft. With a verified common base, **Apply changes that do not overlap** keeps one-sided local edits and takes one-sided server edits; blocks touching both sides stay for review. Whole-file choices are always available, as is keeping both independent Org appends when a verified base permits it. Non-text and deleted sides show only their size or deletion and whole-file choices. On a replica, “local” is the reporting device's alternative. Refresh after a stale review; an edited result survives refresh, not closing the dialog.
- CLI: run `orgnote-cli conflicts list`, then `orgnote-cli conflicts inspect <id>`. The JSON includes private base64 bytes, not safe log output. Use the **returned** ID and token with `orgnote-cli conflicts resolve <id> --token <token> --choice remote`. Choices are `local`, `remote`, `both` when offered and `manual --draft <path>` for text. Omitted sides are absent, not empty files. Offline inspection cannot authorize writes. Failed and stale requests exit nonzero; only an acknowledged result reports `synced`.
- Emacs: `M-x orgnote-review-conflict` opens native Ediff merge. A and B are snapshots; C is a private draft. Choose hunks with `a` or `b`, or edit C. Quit Ediff with `q`, then use `C-c C-c` and choose `manual` to confirm the merged draft. Unresolved Ediff delimiters prevent publishing a draft. Kill the draft to cancel. Save dirty visiting buffers first. Use the CLI or client for deletions and binary files.

Inspection verifies the profile, conflict ID and generation, reads the working file and current server version, and binds them to a review token. Applying rechecks the token, editor state and working bytes. For history-enabled profiles `POST /sync/conflicts/resolve` conditionally commits the outcome, releases any pin and its quota, and records an owner/generation/ID receipt in one transaction. A pin is not required. `GET /sync/conflicts/decision` lets another device check the winner after a race or lost reply. A later local edit gets a fresh review. Legacy profiles use conditional file writes without distributed receipts.

Only after acknowledgement and local verification does the device close the record. Listing local storage removes closed snapshots older than 30 days; open snapshots never expire. Server receipts are not pruned. Unpinned blob collection remains dry-run only with history enabled.

---

## Real-time behavior

OrgNote currently combines:

- **poll-based incremental sync planning** via `GET /sync/changes`
- **push-based invalidation** via websocket `sync` events

This means websocket messages do not carry the full file state. They act as a trigger to refresh sync logic.

This is a good separation of concerns:

- polling remains the source of ordered change data
- websocket remains a lightweight nudge channel

---

## Local persistence and recovery

Both client and CLI persist sync state.

### Client persistence

The client persists:

- sync state in the sync store
- attempted hashes for interrupted uploads

### CLI persistence

The CLI persists:

- binding-specific sync state and merge bases in the local config directory
- backups in the configured backup location

### Recovery usage

Recovery matters because planning depends on historical knowledge:

- last known versions
- last known modification times or hashes
- previously synced files
- prior errors and conflicts
- deleted entries

Without recovery, the planner would lose the historical context needed to make safe decisions.

---

## Special cases and edge behavior

### Version incompatibility gate in the client

If the client receives HTTP `426 Upgrade Required`, it marks the sync environment as version-incompatible and stops future sync attempts.

### Sync disabled by configuration

If `config.synchronization.type === 'none'`, the client refuses to start sync.

### Hash verification

The backend verifies `X-Content-Hash` when the client sends it. The server also computes its own content hash.

### Quota and file size limits

The backend rejects uploads when:

- the file is larger than the configured maximum
- the user has no storage quota
- the upload would exceed the storage quota

### Tombstone cleanup and blob garbage collection

The legacy collector can remove old tombstones and unreferenced blobs. With history enabled, collection is dry-run only. It counts orphan candidates older than 24 hours after checking current files, retained revisions and pinned conflict packets. No history, tombstones or candidate blobs are deleted. This preserves conflict alternatives but means physical storage can grow beyond live quota. Monitor storage and keep destructive cleanup disabled until a retention and concurrent-write policy is verified.

---

## Current strengths of the implementation

The current design has several strong properties:

- shared planning logic between app and CLI
- deterministic plan assembly from local, remote, and stored state
- optimistic version protection for concurrent writes
- content-addressed blob storage
- tombstone-based deletion propagation
- tab-local queue execution in the client
- websocket invalidation without overloading the transport
- pre-sync backup protection in the CLI

---

## Current caveats

### Remote config sync is a separate concern

The bootstrap of `config.toml` uses the same sync API but is conceptually different from note synchronization. It should be treated as a sync-adjacent configuration bootstrap flow.

### Legacy diff utilities exist

There is an older sync-adjacent note diff utility path in `orgnote-api`. It is relevant historically, but it is not the main current planner pipeline.

## Documentation gaps

### Backend docs tree needs canonical ownership

The backend contains generated sync endpoint docs in `app/docs/docs.go`, and there appears to be a sibling docs tree with matching endpoint definitions. This document should point to a single canonical source once ownership is confirmed.

---

## Release verification

- In `orgnote-cli`, run `bun run build && bun run smoke:sync` after building the shared API. This launches the Node bundle against temporary vaults and an in-memory HTTP server. Both legacy and v2 runs drop the acknowledgement after storing the second save. Recovery must preserve the inode and mtime, upload the next edit with the right version, accept a remote edit and hold deletion when the vault becomes empty.
- In `orgnote-client`, `bunx vitest run src/infrastructure/sync/save-recovery.spec.ts` checks the same lost acknowledgement through the client executor, serialized state, planner and IndexedDB filesystem using fake IndexedDB.
- In `orgnote-backend`, `sh mongo/smoke.sh` requires Docker and Go. The disposable replica-set tests include updating an unread file between pages: the first checkpoint must stay fixed and the next poll must return the update.
- In the separate `orgnote.el` checkout, run `emacs -Q --batch -l orgnote-test.el -f ert-run-tests-batch-and-exit`. For the manual check use a disposable test account: save a note, keep typing during sync, then save again. Expect no overwrite prompt and verify both edits on another device.

## Troubleshooting checklist

When synchronization behaves incorrectly, inspect in this order:

1. **Trigger path**
   - Was sync actually triggered by the client or CLI?
2. **Client gatekeeping**
   - Is sync disabled by config, auth inactivity, or version incompatibility?
3. **Recovered state**
   - Is stored sync state corrupted, stale, or missing?
4. **Plan generation**
   - Did `createSyncPlan()` produce the expected uploads/downloads/deletes?
5. **Queue state**
   - For the client, were tasks enqueued in the owning tab?
6. **Backend version conflicts**
   - Did the server reject a write with `409`?
7. **Blob storage**
   - Was content stored or loaded successfully by content hash?
8. **Websocket invalidation**
   - Were sync events emitted after remote changes?

---

## Code map: all synchronization-related references

This appendix is the implementation index for the current sync mechanism.

### `orgnote-client`

#### Main store and orchestration

- `orgnote-client/src/stores/sync.ts:1-111`
- `orgnote-client/src/composables/use-auto-sync.ts:1-45`
- `orgnote-client/src/composables/post-activation-sync.ts:1-8`
- `orgnote-client/src/composables/bootstrap-remote-config.ts:1-135`
- `orgnote-client/src/boot/auth.ts:1-27`
- `orgnote-client/src/boot/fs-sync-bridge.ts:1-41`
- `orgnote-client/src/boot/default-queues.ts:1-78`
- `orgnote-client/src/boot/repositories.ts:1-23`
- `orgnote-client/src/boot/api.ts:88-116`

#### Sync infrastructure

- `orgnote-client/src/infrastructure/sync/index.ts:1-8`
- `orgnote-client/src/infrastructure/sync/sync-executor.ts:1-61`
- `orgnote-client/src/infrastructure/sync/sync-processor.ts:1-50`
- `orgnote-client/src/infrastructure/sync/sync-task-factory.ts:1-51`

#### Queue infrastructure

- `orgnote-client/src/stores/queue.ts:1-336`
- `orgnote-client/src/infrastructure/repositories/queue-repository.ts:1-165`
- `orgnote-client/src/infrastructure/stores/queue-store.ts:1-159`

#### Commands and UI

- `orgnote-client/src/commands/global-commands.ts:268-288`
- `orgnote-client/src/commands/settings-commands.ts:239-266`
- `orgnote-client/src/commands/developer-commands.ts:1-123`
- `orgnote-client/src/commands/settings-commands.spec.ts:156-190`
- `orgnote-client/src/containers/SynchronisationSettings.vue:1-68`

#### Config and helpers

- `orgnote-client/src/utils/sync-state.ts:1-26`
- `orgnote-client/src/utils/server-endpoints.ts:1-51`
- `orgnote-client/src/utils/server-endpoints.spec.ts:11-35`
- `orgnote-client/src/utils/local-sync-profile-config.ts:1-37`
- `orgnote-client/src/constants/config.ts:16-45`

---

### `orgnote-api`

#### Core sync planner

- `orgnote-api/src/sync/create-sync-plan.ts:1-57`
- `orgnote-api/src/sync/plan.ts:1-191`
- `orgnote-api/src/sync/scan.ts:1-71`
- `orgnote-api/src/sync/fetch.ts:1-63`
- `orgnote-api/src/sync/types.ts:1-113`
- `orgnote-api/src/sync/utils/oldest-synced-at.ts:1-12`
- `orgnote-api/src/sync/utils/content-hash.ts:1-7`

#### Sync operations

- `orgnote-api/src/sync/operations/upload.ts:1-52`
- `orgnote-api/src/sync/operations/download.ts:1-88`
- `orgnote-api/src/sync/operations/delete-local.ts:1-18`
- `orgnote-api/src/sync/operations/delete-remote.ts:1-29`
- `orgnote-api/src/sync/operations/conflict.ts:1-98`
- `orgnote-api/src/sync/operations/synced-file.ts:1-25`

#### Shared models and command surface

- `orgnote-api/src/models/sync-store.ts:1-14`
- `orgnote-api/src/models/queue-store.ts:1-61`
- `orgnote-api/src/models/queue-task.ts:1-19`
- `orgnote-api/src/models/sync-profile-config.ts:1-31`
- `orgnote-api/src/models/default-commands.ts:79-81`
- `orgnote-api/src/models/default-commands.ts:134-139`
- `orgnote-api/src/constants/i18n-keys.ts:22-28`
- `orgnote-api/src/constants/i18n-keys.ts:47-48`

#### Generated API bindings

- `orgnote-api/src/remote-api/api.ts:31-79`
- `orgnote-api/src/remote-api/api.ts:525-553`
- `orgnote-api/src/remote-api/api.ts:1340-1699`

#### Tests

- `orgnote-api/src/sync/__tests__/*`

#### Adjacent legacy utilities

- `orgnote-api/src/models/sync.ts:1-36`
- `orgnote-api/src/utils/find-notes-files-diff.ts:1-189`
- `orgnote-api/src/utils/__tests__/find-files-diff.spec.ts:1-176`
- `orgnote-api/src/utils/__tests__/read-org-files-recursively.spec.ts:1-61`
- `orgnote-api/src/utils/__tests__/find-note-files-diff.spec.ts:1-209`

---

### `orgnote-backend`

#### HTTP handlers and routing

- `orgnote-backend/app/handlers/sync_handler.go:1-352`
- `orgnote-backend/app/main.go:123-155`

#### Services

- `orgnote-backend/app/services/sync_service.go:1-285`
- `orgnote-backend/app/services/notification_service.go:1-37`
- `orgnote-backend/app/services/errors.go:1-23`

#### Repositories and models

- `orgnote-backend/app/repositories/file_metadata_repository.go:1-505`
- `orgnote-backend/app/models/file_metadata.go:1-65`

#### Storage and path utilities

- `orgnote-backend/app/infrastructure/storage.go:1-37`
- `orgnote-backend/app/infrastructure/s3_storage.go:1-197`
- `orgnote-backend/app/tools/normalize_path.go:1-7`
- `orgnote-backend/app/tools/normalize_path_test.go:1-31`

#### Websocket invalidation

- `orgnote-backend/app/handlers/websocket_handler.go:1-182`

#### Generated docs

- `orgnote-backend/app/docs/docs.go:355-603`
- `orgnote-backend/app/docs/docs.go:784-902`

#### Backend tests

- `orgnote-backend/app/*/*_test.go`

---

### `orgnote-cli`

#### Entry points and command wiring

- `orgnote-cli/src/cli.ts:1-40`
- `orgnote-cli/src/index.ts:1-93`
- `orgnote-cli/src/commands/command-handlers.ts:1-55`
- `orgnote-cli/src/commands/sync.ts:1-348`

#### Local state and filesystem

- `orgnote-cli/src/adapters/sync-state.ts:1-40`
- `orgnote-cli/src/adapters/node-file-system.ts:1-114`
- `orgnote-cli/src/store/store.ts:1-73`

#### Config and API wrapper

- `orgnote-cli/src/config.ts:1-193`
- `orgnote-cli/src/commands/sdk.ts:1-163`

#### Backup and tests

- `orgnote-cli/src/backup.ts:1-74`
- `orgnote-cli/src/config.spec.ts:1-72`

---

## Recommended next documentation additions

If this sync system will continue evolving, the next useful documents would be:

1. `docs/file-synchronization-troubleshooting.md`
2. `docs/file-synchronization-conflicts.md`
3. `docs/file-synchronization-api.md`
4. `docs/file-synchronization-state-model.md`

These can be generated directly from the code map above.
