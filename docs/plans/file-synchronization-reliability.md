# Reliable file synchronization and conflict resolution

**Status: COMPLETED** · See [current behavior](../file-synchronization.md) for delivered features.

**Goal:** A user can edit ordinary files in OrgNote, Emacs or an unmodified text editor, work offline and reconnect without losing an edit or resolving a conflict caused by their own sync process.

**First release:** ship the safety fixes and the Emacs save-loop fix without waiting for server history, a new merge library or a new editor UI. Do not make automatic merging more aggressive until both inputs are recoverable.

## Decisions and scope

Keep plain files, the shared TypeScript planner, per-path optimistic versions and content-addressed blobs. No CRDT, editor-specific document format, server-side plaintext merge or markers in live notes. A revision is an acknowledged server version of one path. The **base** is the exact revision from which a local edit is known to descend, not simply the newest available content.

| Approach | Benefit | Failure mode | Fit |
|---|---|---|---|
| A. Always preserve two files on divergence | Smallest safe recovery mechanism; works with binary files | Users manually compare entire notes; copies may duplicate Org IDs or remain undiscovered | Good fallback |
| B. Line-based three-way merge with durable alternatives | Works without editor integration; users resolve only ambiguous regions | Cannot infer intent from a stale editor or guarantee semantic correctness | **Recommended default for eligible text** |
| C. Merge Org trees by stable identity before comparing text | Can distinguish a moved heading from a deletion and insertion | Missing or repeated IDs, formatting changes and parser differences can produce unsafe matches | Later, narrowly scoped |

Start with [current synchronization](../file-synchronization.md). Earlier local notes in `docs/plans/` (`sync-analyze.md`, `sync.org`, `diff-match-patch.md` and `crdt.md`) may not exist in a fresh checkout. This plan replaces the earlier merge proposals as a direction, not as a record of past work.

**Documentation drift:** the overview describes a conflict copy followed by a download. `operations/upload.ts` already attempts a merge and treats config specially. CLI backups are optional. Queue replacement is configured, but sync tasks normally receive random IDs. The settings screen and command handlers also disagree about deletion. Verify actual behavior before changing it; update the overview as each phase ships.

## Rules every implementation must preserve

1. **Acknowledge only transferred bytes.** A version, hash and base must describe the same bytes. An in-flight attempt must not replace the last confirmed base. Never infer success from a current disk read.
2. **A plan is not permission to overwrite.** Recheck the target, editor and active account/root immediately before a local mutation. Recheck the expected version on the server. Stale work is replanned, not replayed blindly.
3. **Absence is not deletion by itself.** A missing file is deletion evidence only after a complete scan of its previously bound root or a verified delete event. Missing state, access errors, exclusions, an unavailable mount and a reset are not deletes.
4. **Conflicts are durable outcomes.** Keep the working file usable. Preserve alternatives before replacing anything. An unresolved path must not retry indefinitely, hide an error, or block unrelated files.
5. **A notification means “check for changes”.** Losing, duplicating or reordering notifications must not change the eventual result. A checkpoint represents work already applied or durably recorded for later handling.

### Decision table for one path

Compare content hashes, not clocks. Resolve a missing delta entry against tracked state; it does **not** mean the server deleted the file. A tombstone is a versioned server deletion record. Validate version and root identity before using this table.

| Local observation | Remote observation | Action |
|---|---|---|
| Same bytes as remote, including first sync or lost acknowledgement | Live | Adopt version and base without writing the file or issuing a PUT |
| Only local changed | Known unchanged live version | Upload the captured bytes with that version |
| Only remote changed | New live revision | Fetch, validate and conditionally replace the unchanged local file |
| Both changed differently | Live, trusted common base | Attempt eligible three-way merge; otherwise preserve alternatives |
| Both present, different | No trusted common base | Conflict, never infer ancestry from timestamps |
| Untracked local only or remote only | Other side confirmed absent, no deletion history | Create conditionally or download into an absent target |
| Verified local deletion | Remote unchanged | Conditional DELETE against the planned version |
| Verified local deletion | Remote edited | Preserve remote content and local delete intent; ask which to keep |
| Unchanged local | Newer tombstone | Recoverably remove local file; remember acknowledged deletion |
| Local edit or unknown ancestry | Newer tombstone | Keep local file; offer restore versus accept deletion |
| Both deleted | Tombstone | Acknowledge once, no second DELETE or repeated full scan |
| Explicit recreation after acknowledged deletion | Same tombstone | Conditional create against tombstone version; never unconditional resurrection |
| Unknown, unreadable, stale or ambiguous identity | Any | Defer affected scope; no destructive operation |

## Code ownership and readability

A maintainer should be able to answer **why this action?** in one pure decision function and **what could it overwrite?** in the shared operation that applies it. No separate policy in Vue, Go, the CLI or Emacs.

| Existing module | Responsibility after the change |
|---|---|
| `orgnote-api/src/sync/{scan,fetch,create-sync-plan}.ts` | Gather validated observations. Keep I/O and checkpoint commits out of the decision table. |
| `orgnote-api/src/sync/plan.ts` | Decide the action for a path. Build the plan in one pass; expose the reason where callers need to distinguish defer, conflict or adoption. |
| `orgnote-api/src/sync/{types,operations/*,recovery}.ts` | Apply preconditions, reconcile interrupted attempts, update confirmed state and report outcomes. |
| `orgnote-api/src/sync/merge/` | Pure merge of three inputs. Return clean content or structured unresolved regions. No filesystem, transport or UI imports. |
| `orgnote-client/src/stores/sync.ts`, `src/infrastructure/sync/`, `src/boot/default-queues.ts` | Schedule and persist work, provide filesystem and editor capabilities, surface results. Keep `withCoalescing` and queue completion tracking. |
| `orgnote-cli/src/commands/sync.ts`, `src/adapters/`, `src/store/store.ts` | Bind root, lock execution, adapt bytes and persist state. Keep command handling separate from reconciliation. |
| `orgnote-backend/app/{handlers/sync_handler,services/sync_service,repositories/file_metadata_repository}.go` | Validate requests, enforce conditional mutations, commit revisions and expose a resumable change feed. |
| `orgnote.el/orgnote.el` | Schedule CLI runs and expose resolution in Emacs. Separate repository and release; no duplicate merge implementation. |

### SOLID as review criteria, not extra layers

- **Single responsibility:** separate observation, decision and application. Keep the operation's read, guard, write and acknowledgement visible together. Do not split a readable sequence into a chain of pass-through helpers.
- **Open/closed:** retain `mergeFile` as the single format dispatcher. Add an Org rule there only when tests justify it. No plugin registry or base class for two functions.
- **Substitution:** run identical contract tests against memory, CLI and client implementations of `SyncState` and `BaseContentStore`. Fetch must not write; a missing file is distinct from a failed read. Report unsupported safety capabilities instead of silently weakening them.
- **Interface segregation:** separate byte transport from local mutation. Extend `SyncExecutor` and the task payloads at their actual callers. A merge needs bytes, not `SyncContext`; a conflict viewer needs snapshots, not queue internals.
- **Dependency inversion:** pass existing filesystem, transport and storage interfaces into the shared engine. Wire implementations in CLI initialization and client boot. Use `api.core.useSync()` for features; avoid concrete storage imports in UI code.
- Prefer named discriminated outcomes over combinations of flags. Keep `synced`, pending work and unresolved conflicts distinguishable. Do not create a framework, duplicate the planner or replace the queue. Use strict types, `to(...)` and explicit error handling. Aim for 20 lines per function (30 maximum), one level of nesting, at most three parameters and roughly 200 lines per file. Document only non-obvious safety constraints.

## Delivery plan

Each numbered item is independently reviewable. Add the failing behavior test with its fix. Keep a contract change and both adapters in the same logical change. Ship phase 0 and phase 1 as soon as their gates pass; work on 1.1 can start in parallel with 0.1.

### Phase 0 — Stop silent loss and accidental deletion

**0.1 Capture one upload snapshot.** Depends on: none. Start in `operations/upload.ts`, `sync-executor.ts` and CLI `commands/sync.ts`.

- Read once at execution, verify the planned identity, hash those bytes and send that same snapshot through both adapters. Do not enqueue file bodies. On success persist the sent base and returned version, not a second read. If disk changed, schedule a fresh comparison.
- Keep confirmed state separate from interrupted work. In `recovery.ts` and `plan.ts`, reconcile a crash or lost reply against remote hash and version before retrying. An error is not evidence of a local edit. If the base cannot be persisted, mark it unavailable, never pair stale bytes with a newer version.
- **Pass:** hold PUT for B, save C, acknowledge B. State records B; C is still pending and reaches the server. Restart immediately before and after acknowledgement; no spurious revision or conflict.

**0.2 Guard every local mutation.** Depends on: 0.1 snapshot contract. Touch `operations/{download,delete-local,conflict,remote-content}.ts`, `download-response.ts`, both executors and client `stores/buffer.ts`.

- Fetch without side effects. Check the response bytes against the response hash **and** planned identity. If a path-only GET returns a newer version, replan. Never restore a stale local snapshot after a failed non-mutating fetch.
- Carry observed hash or explicit absence in planned writes and deletes. Recheck disk plus unsaved **or** saving buffers, not just `isSaving`. Serialize cooperating writers per path. Stage and verify before replacement; use atomic replacement where supported. Preserve a recoverable prior version where external writers cannot be excluded; defer when safety cannot be established. Rename alone is not compare-and-swap.
- **Pass:** edit while GET is pending, recreate before DELETE, switch vault while queued, or fail a merge fetch. The newer local bytes survive. An identical download changes neither bytes nor mtime.

**0.3 Bind identity and reconcile deletion.** Depends on: 0.2. Touch `scan.ts`, `plan.ts`, `operations/delete-remote.ts`, CLI `tools/paths.ts`, `command-runner.ts`, client storage binding and backend conditional writes.

- Bind state, bases and work to server, account, vault and canonical local root. Validate containment, symlink targets and platform case/Unicode collisions. A changed profile binding, suspicious empty scan or bulk deletion requires explicit review. Never reuse a different root's delete evidence.
- Carry the **planned** expected version through DELETE. Reject unknown/zero versions for destructive sync writes; a mismatch requires fresh metadata. Distinguish tombstone, genuinely absent path and transport failure. No destructive action on a generic 404 or message substring. Preserve both sides on edit/delete, even after a 409. Until phase 3, retain recoverable local copies and explicitly report unresolved paths.
- Do not run a rename's source deletion in parallel with its destination upload. Without reliable move identity, defer potentially related deletes after a failed upload and replan from a complete scan.
- **Pass:** `--rootFolder` pointing at a different empty folder sends zero deletes. A failed rename upload preserves the remote source. Both-delete settles on a second run. Recreating a known deleted name survives. A broken link or unreadable directory never becomes a remote delete.

**0.4 Make resets explicit and safe.** Depends on: 0.3. Trace `SystemSettings.vue`, `settings-commands.ts`, `auth-commands.ts`, `stores/file-system.ts` and CLI `--force`. The current `DELETE_ALL_DATA` reference, `RESET_SYSTEM` handler and confirmation-only `DELETE_ALL_NOTES` are not interchangeable.

| User intention | Required effect |
|---|---|
| Clear sync cache | Preserve files and unresolved work. Reconcile with no assumed deletion evidence. |
| Disconnect / logout | Stop sync, revoke access as appropriate, do not delete notes. |
| Remove local copies | Confirm scope and unsent edits, detach sync first, preserve server data. Never erase an external vault implicitly. |
| Restore from server | Preview differences and protect unsent work before replacing local content. |
| Replace server / delete everywhere | Separate destructive intentions; disable until generation checks in 2.3 exist. Never infer either from an empty folder. |

- Persist a reset barrier before stopping triggers. Drain or invalidate queued and in-flight work, change the local binding generation, then perform the chosen action. Recover interrupted resets before enabling sync. Do not silently map an ambiguous command to a destructive one.
- **Pass:** logout, cache clear, crash halfway through reset and reconnect cause no unintended remote mutation. Confirmation text names affected devices and files. Test the registered command, not just the dialog.

**0.5 Close immediate safety gaps.** Depends on: none. Ship as small independent fixes.

- Remove token/header logging in client `boot/infrastructure.ts` and CLI `commands/sdk.ts`; mask identifiers and paths in diagnostics. Restrict `backup.ts` retention to owned archives, honor `backupCount` and complete the new archive before pruning.
- Until phase 3, reject ambiguous same-position insertions and replacement-boundary cases in `merge/text-merge.ts`. Surface existing conflict copies in CLI results and notifications. Do not count them as successful uploads.
- **Pass:** no credentials in captured logs, unrelated ZIPs survive, and base `X`, local `a`, remote `bX` never silently becomes `aXbX` in either input order.

### Phase 1 — Make a single editor behave like one writer

**1.1 Serialize Emacs and CLI runs.** Depends on: none for scheduling; 0.1–0.2 for end-to-end acceptance.

- In `orgnote.el` replace cancellation on save or WebSocket echo with one active process and one pending rerun per profile. Coalesce events, handle failures without spinning, and clear ownership only in the matching process sentinel. Pass the socket ID to the CLI for `X-Socket-ID`; treat suppression as an optimization, not a lock.
- Lock CLI access before backup, `--force` or state mutation. Cover overlapping profiles targeting the same root and concurrent use of the same state. Use crash-safe ownership; report busy rather than killing a writer. A CLI lock does not exclude Notepad or the desktop client.
- **Pass:** batch Emacs with a temporary vault and delayed acknowledgements: save B, inject own notification, type and save C. One process at a time, one pending rerun, unchanged visited mtime after echo, no overwrite prompt, no conflict, final remote C. Also test a competing CLI and a failed first run.

**1.2 Make client retries safe.** Depends on: 0.1–0.4. Extend `sync-task-factory.ts`, `sync-processor.ts`, `stores/sync.ts` and existing queue tests.

- Revalidate restored tasks before execution. Coalesce requests to **replan** a bound path, not arbitrary opposing operations. Preserve completion notifications for every waiter. Coordinate ownership across tabs. Trigger catch-up on socket reconnect and resume. Retry transient failures with bounded backoff; surface permanent failures and wait for corrective action.
- **Pass:** restart with queued work, duplicate notifications, two tabs, quota failure and a disconnected socket. No stale write, stranded waiter or retry loop; unaffected files converge.

### Phase 2 — Recoverable revisions and reliable incremental sync

**2.1 Preserve history.** Depends on: 0.3. Extend backend metadata persistence, migrations and storage accounting before enabling cleanup.

- Retain immutable owner/path/generation/version records pointing to existing hashes or tombstones. Seed only provable current versions. Support authorized retrieval of a specific revision; restoring creates a new conditional revision. Never assume a fresh device knows its ancestor.
- Stage blobs before publishing references. Prove the deployment supports the chosen atomic metadata/history update; do not assume MongoDB transactions on standalone installations. If necessary, keep the feature gated until a supported atomic design is demonstrated. Reconcile interrupted quota reservations and orphan uploads. Include retained revisions and open conflicts in garbage-collection reachability, recheck before deletion and start with a dry run.
- **Pass:** failed or concurrent writes never expose a missing blob or double-charge quota. A retained revision survives cleanup; restoring it does not rewrite history. Cross-account reads fail.

**2.2 Replace wall-clock checkpoints.** Depends on: 2.1 commit guarantees. Change backend `GetChanges`, shared `fetch.ts`, `create-sync-plan.ts` and both state adapters.

- Until migration, take the legacy time bound before reading and overlap/deduplicate pages. This reduces risk but cannot guarantee commit ordering. Add a versioned opaque cursor scoped to owner and generation, ordered by committed visibility. Allocating sequence numbers before writes finish is insufficient.
- Separate page continuation from the next durable checkpoint. Advance only after each item is applied or durably captured for replay, including unresolved conflicts. Never checkpoint merely by previewing a plan. Handle repeated cursors, duplicate paths, delayed commits, expiration and stale generations. Expiration starts non-destructive full reconciliation, not deletion by absence.
- **Pass:** paginate concurrent writes with equal timestamps and reversed commit order. Crash between processing and checkpointing. Every committed change eventually appears; replay is harmless and one failure does not force endless full scans.

**2.3 Gate destructive remote operations.** Depends on: 0.4, 2.2. Require server generation and explicit preview/confirmation for any approved remote reset. Reject stale clients before mutation, including legacy writers that cannot supply a generation. Do not enable this feature while they can bypass the check.

- **Pass:** a device offline across reset cannot republish obsolete files or erase new ones. It must review local differences before rebinding. A deletion older than retention forces reconciliation, not implicit revival.

### Phase 3 — Conservative merging with accessible recovery

**3.1 Persist conflicts before exposing new merge behavior.** Depends on: 0.2–0.3; 2.1–2.2 for cross-device recovery.

- Record a stable conflict ID, binding, path, reason, known base, immutable local and remote snapshot references, observed versions and open/resolved state. Deletion is a distinct alternative, not an empty file. A retry must reuse the record. Pin snapshots before acknowledging the conflict; if persistence fails, keep the original and report failure.
- Make alternatives available to external editors, e.g. a reserved `.orgnote/conflicts/<id>/` directory with a manifest and snapshots. Explicitly exclude it from ordinary scan, watchers, search, agenda and Org-roam indexing **before** writing there. External indexers may ignore app exclusions: prefer non-Org snapshot suffixes or storage outside the indexed root. Never overwrite an existing user directory. Support app-private storage plus explicit export on platforms without a visible filesystem.
- Replicate records separately from note sync; server history alone cannot contain an unsent local alternative. Preserve encryption at rest and in transit. Never write a decrypted base into an unprotected sidecar. Keep legacy `.sync-conflict-*` copies discoverable without guessing their ancestry or deleting them.
- **Pass:** offline conflict, restart, reconnect, second device and repeated sync yield one visible unresolved record with intact alternatives. No duplicate agenda entry, recursive upload or blocked unrelated path.

**3.2 Evaluate and integrate line diff3.** Depends on: 3.1 for rollout. The evaluation can run earlier.

- Compare `node-diff3` with existing behavior on fake Org/Markdown fixtures. Check license, maintenance, deterministic structured results, browser/worker, SSR and CLI support, bundle cost, memory and worst-case latency. No dependency decision until the corpus passes. Replace the custom text algorithm rather than maintaining two defaults.
- Validate the base's path, generation, version and hash. Fetch a missing **known** revision from history; if ancestry is unknown and contents differ, preserve both. Keep `mergeToml` for config and test generated-default bootstrap separately. Ambiguous user config must not silently replace the other side. Keep binary, ciphertext, invalid text and oversized inputs out of text merging. Bound all three inputs, not only local size.
- Preserve line endings, final newline and unaffected formatting. Test independent edits, identical edits, repeated lines, Unicode, property drawers, adjacent replacements, deletes and two EOF captures. Offer **Keep both** for competing appends; no automatic concatenation. A clean result is still a conditional write. Replan on a second 409; never overwrite the live note to prepare a retry.
- **Pass:** clean merges preserve both independent edits, ambiguous merges never publish guessed content, and swapping local/remote cannot silently produce two different clean results.

### Phase 4 — Resolve changes, not files

**4.1 Offer one resolution workflow.** Depends on: 3.1–3.2. Extend `orgnote-api/src/models/sync-store.ts`, `orgnote-client/src/boot/api.ts`, registered commands and CLI command handlers. Use the same list, inspect and resolve behavior from all front ends.

- Render alternatives with CodeMirror decorations, not document text. Use existing UI wrappers, translated actions and mobile-safe controls. Offer local, remote, manual edit and safe keep-both choices. Provide CLI list/inspect/resolve and Emacs Ediff using immutable snapshots; cancel leaves the original untouched.
- Before accepting, check the local working hash, current editor state, conflict ID, remote version and generation. If either side advanced, preserve the draft and refresh the comparison. Close only after durable acknowledgement; garbage-collect snapshots under retention rules. Distinguish synced, pending, offline, failed and needs-review in the UI and CLI results.
- **Pass:** resolve with two devices racing, edit during review, cancel, retry after crash and reopen offline. No live conflict markers, premature cleanup or unreviewed overwrite.

**4.2 Resolve individual edits in Emacs and detect external conflict markers.** Depends on: 4.1.

- Use native `ediff-merge-buffers` with read-only snapshots A/B and a private editable result C. Publish that exact draft through the existing review token after explicit confirmation. Never publish unresolved Ediff delimiters. Preserve line endings and retain failed drafts. No markers in live notes generated by sync.
- Detect complete Git-style conflicts in shared sync code. Warn in the client and CLI on affected uploads without blocking ordinary transfers. Refuse automatic merges involving those blocks. Do not change the Rust AST, generate `smerge-mode` drafts, or add a new wire format. Revisit ancestor-aware Ediff when a verified base is exposed to the editor.
- **Pass:** choose different sides for two hunks in real Ediff, cancel without writing, reject an unfinished draft, preserve CRLF and verify warning-only uploads versus automatic merge refusal.

### Phases 5–6 — Optimize only after correctness

**5.1 Reduce unnecessary work.** Depends on: 1.2, 2.2. Use `stores/file-watcher.ts`, `boot/fs-sync-bridge.ts` and existing `runWithConcurrency` to collect changed paths and limit I/O. Retain periodic full verification for missed events, coarse mtimes and external editors. Move expensive client work to `api.core.useWorkers()` or yield in chunks. Avoid repeatedly copying plan arrays and rewriting the entire CLI state per file without sacrificing crash durability.

- **Pass:** instrument fake 1k/10k-file vaults. Record reads, peak concurrent reads, bytes, elapsed time and UI responsiveness before/after. Saving one known file does not hash the entire vault; a dropped event is repaired by reconciliation.
- **Implemented:** `uskvovzk` added verified hash reuse and hourly reconciliation. `qkqnllvz` adds watched-path scans, bounded adapter reads, yielding during traversal, linear queue completion tracking and flushed per-file CLI journal records. Missing or ambiguous paths and incoming file changes expand to full listings. Only a complete listing can establish absence.
- **Measured:** `bun scripts/benchmark-sync-scan.ts` in `orgnote-api`, synthetic 1 KiB files, 50 per directory, one edit preserving size and mtime, no remote changes. Peak combines directory and file reads. Elapsed time and worst event-loop gap are one local run, not device latency guarantees.

| Files | Planner | File reads | Bytes | Directory reads | Peak | Elapsed | Worst gap |
|---:|---|---:|---:|---:|---:|---:|---:|
| 1,000 | Full | 1,000 | 1,024,000 | 21 | 8 | 10 ms | 2 ms |
| 1,000 | Watched | 1 | 1,024 | 2 | 1 | 1 ms | 1 ms |
| 10,000 | Full | 10,000 | 10,240,000 | 201 | 8 | 134 ms | 12 ms |
| 10,000 | Watched | 1 | 1,024 | 2 | 1 | 5 ms | 3 ms |

Both full and watched plans found the edit. The same-stat edit with a dropped event was invisible to hash reuse until full verification. Live native Electron delivery still needs validation on a host with a working recursive watcher.

**5.2 Missed events and CLI durability.** Reuse the unscoped resume sync and list the vault every ten minutes, retaining hourly full verification for edits with unchanged metadata. Flush the snapshot directory on POSIX before appending to or removing the journal. Stop writes on failure. Node on Windows does not support directory fsync.

**6.1 Optional Org and rename rules.** Depends on: 3.2, 4.1 and measured unresolved cases. Reuse the parser and `walkTree` only for unambiguous unique IDs. Apply narrow source-range edits, not whole-document reserialization. Keep rename-plus-edit, duplicate IDs, contradictory TODO states and uncertain heading ownership manual until proved safe. Evaluate explicit move identity separately from text merging.

- **Pass:** preserve formatting and identity; ambiguous cases fall back to review. A failed destination upload never deletes the only recoverable source.

- **Implemented:** Two synthetic reorder-plus-edit cases previously returned ambiguous; competing reorder and TODO fixtures could be merged incorrectly. A pure reorder now reuses unchanged top-level ID ranges from the edited input. Other ID-order changes go to review. File moves use a separate same-plan hash match, persistent source protection and acknowledgement checks; no atomic move protocol or inferred cross-run identity.

## Release and verification

- Use fake vaults, a controllable transport and deterministic pause points around scan, upload acknowledgement, local replacement, state persistence and checkpointing. Test public behavior with flat Vitest `test(...)` cases. Add real MongoDB/blob integration runs for conditional races, retention and pagination; mocks alone cannot prove commit ordering.
- Run the affected workspace checks from `AGENTS.md`. Build `orgnote-api` with `bun run build` before testing consumers. Exercise CLI and client against the same fixture matrix, then smoke-test Emacs, desktop, PWA, Android, iOS and SSR for affected flows. Keep personal paths, tokens and note contents out of logs and fixtures.
- Migrate additively: backend capability first, regenerate the shared remote contract, then upgrade clients. Version persisted tasks and state. Replan old tasks lacking guards. Preserve old state and conflict copies until migration is verified. Test new/old client-server pairs; fall back to safe legacy reads, not unconditional writes.
- Roll back by disabling new auto-merge and destructive actions first. Keep revision and conflict data readable. Reconcile if a checkpoint is incompatible. Never roll back by clearing a vault, dropping retained history or silently reenabling stale writers.

**Decisions before enabling later phases:** agree on revision retention and quota policy, supported MongoDB topology, conflict export location for encrypted vaults, CLI exit-code compatibility and the exact scope of remote reset. None blocks the first local safety fixes.

**Residual limit:** if Notepad saves an old buffer after a download, disk snapshots alone cannot distinguish that from an intentional revert. Preserve history and offer recovery. Do not guess from timing or promise prevention for uncooperative external writers.
