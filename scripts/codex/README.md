# Owned Codex memory harness

The owned Windows/macOS build extends the existing native `memories.search`
and `memories.read` tools. It uses native substring, normalization and line-window
matching, queries enrolled account devices concurrently, and preserves a local
result when peers are unavailable. Device-prefixed results route subsequent reads
and narrowed searches to their original device. A truncated result can include an
offline peer. This does not replicate SQLite databases, WAL files or job leases.

The product's original native profile starts the private IPC backend during its
normal lifecycle. No model-facing Aglit memory search tool or additional daemon is
registered. The current Aglit memory settings editor remains until native parity
and cross-device acceptance are demonstrated on desktop and mobile.

## Build and validate

Use the assigned native runner and the existing heavy-build lease/disk guard.
Author source in canonical Agle; use a frozen source projection on the runner.

```text
python3 scripts/codex/build-native-memory-harness.py --upstream <owned-cache> --output <new-artifacts> --runtime-archive <pinned-platform-npm.tgz> --jobs 1
```

This fork follows the Rust revision in `packages/runtime-api/provider/codex-release.json`. Preserve its archive receipts across upgrades of the separate Desktop and proxy npm dependency. The runtime archive must match the official platform npm archive SHA and size in `scripts/codex/native-memory-{macos,windows}-provenance.json`. The package retains the upstream bin/, codex-resources/ and codex-path/ layout, including the native Code Mode host, ripgrep and Windows sandbox helpers. Every file is hashed in a closed runtime manifest. A missing sidecar cannot qualify as a complete harness.

The receipt identifies the canonical source, pinned upstream revision, platform,
immutable generation and executable hashes. It starts with
`verifiedRetrieval: false`; no ordinary Aglit invocation adopts that draft.

A completed unadopted build with unchanged native inputs can be repackaged without recompiling Core or changing the old artifact:

```text
python3 scripts/codex/package-native-memory-runtime.py --from-artifacts <genuine-draft> --runtime-archive <pinned-platform-npm.tgz> --output <new-complete-artifacts>
```

Repack preserves the compiled source identity and starts a new unverified generation. The default Code Mode path must execute the native tools successfully; disabling Code Mode solely for QA does not qualify the default package.

Run the candidate's actual `aglit-codex` launcher (`aglit-codex.cmd` on Windows) while the original Aglit
profile is signed in:

```text
aglit-codex memories share
aglit-codex memories validate <owned-artifact-directory>
```

Sharing binds the original global `~/.codex` memory home to that account and
account-server origin. It never reads OpenAI auth files or reassigns an existing
binding after login/account changes. Other Aglit native homes retain their
existing admission/custody checks.

Validation grants only that profile/account/session a ten-minute, hash-bound
native reader lease. It does not enable normal harness adoption. Use the real
native tools to create a unique task note on one original device, search/read it
from another, exercise a narrowed device path and offline-peer fallback, and
verify that another account, an unenrolled viewer and expired validation cannot
retrieve it. Preserve unrelated memory and remove only the exact task note.

Where multiple profiles run, select the original profile for the candidate
process with `AGLIT_CODEX_MEMORY_DESCRIPTOR=<profile>/native-memory-backend.json`.
This selects a private capability file; never print or copy its contents.
Installed owned generations infer their own profile without that override.

## Adopt an accepted internal Dev generation

Only after actual native retrieval acceptance, record its source/device evidence
and set `verifiedRetrieval: true` in that exact artifact receipt. Activate it
without modifying a signed bundle, shared dependency cache or stock Codex:

```text
python3 scripts/codex/activate-native-memory-harness.py --artifacts <accepted-artifacts> --profile <original-profile>
```

The command prints the standalone `aglit-codex` path. New Aglit-managed Codex
invocations select the accepted profile generation; existing invocations keep
their original executable. The ordinary global `codex` command is unchanged.
Launch the owned `aglit-codex` entry (`aglit-codex.cmd` on Windows) for standalone federation. The launcher enables the four upstream memory settings for this process and supplies its installed profile descriptor. It starts its
own patched harness rather than attaching to a pre-existing stock daemon.

Each CLI process retains the Aglit account/session selected at launch. Restart
the owned CLI after signing out or changing accounts. Global-home sharing never
automatically rebinds to the new account. Internal Dev slots are not a production
publication; release artifacts retain the normal native packaging/signing path.

## Mobile native sharing

Memory sharing defaults to enabled for a verified signed-in account. The first
admitted native home is bound to its original Aglit owner, account-server origin
and native client key; guest homes need their verified original-owner claim.
A stored disabled preference is respected. Account changes never replace an
existing home binding. The native settings toggle changes this preference for
the currently admitted home; model tools cannot reassign ownership.
Unavailable memory roots remain pending and are never published as an empty
snapshot.

While that native namespace and account remain active, the publisher retries
every minute and on foreground. It reads a complete bounded Markdown snapshot
through the genuine native backend and sends an immutable generation to the
owner's Personal computers using the existing enrolled encrypted channel.
SQLite, authentication and configuration files are excluded. Hidden caches
retain original client/owner evidence; revoked sessions, changed keys and account
switches fail closed. An unchanged snapshot is republished once per restored
transport epoch so the cache retains current authorization evidence.

Native search starts every admitted peer concurrently (maximum 64) within one
shared deadline. Offline or unavailable peers mark the response partial; they
cannot block a later online computer from being attempted. Publication similarly
queries all bounded Personal peers, captures once, then publishes concurrently.
Incomplete captures and stale generation conflicts retain the previous complete
snapshot and retry with a fresh capture.

## Native learning workflow

Accepted managed invocations enable upstream memories after the legacy adapter's
disabled default. Stock and running invocations retain their configuration.
The owned fork recognizes Aglit's persistent desktop/mobile interactive roots;
ephemeral setup/title sessions, native exec-only rollouts and subagents retain
upstream exclusions. Normal upstream eligibility remains: six idle hours, at
most two rollouts per startup, quota gating and original local job leases.
A QA process may use supported timing overrides on genuine QA rollouts; never
edit SQLite records, job leases, timestamps or fabricate history to force it.

The genuine upstream phase-1/phase-2 generator remains responsible for learning
and consolidation. Only the reserved native MemoryConsolidation session source
AND thread source can receive Core's unforgeable workspace scope. That worker
gets five native memory_workspace file tools, rooted to the admitted native
memory version, and no shell, general filesystem, app or hosted tools.
Markdown writes/removals require the exact complete prior text, validate
canonical paths and every ancestor, and reject symlinks, Windows reparse points,
ADS and DOS device aliases. The host/C ABI remains readonly.

Normal adoption requires nativeMemoryWorkflow:2 as well as verified retrieval.
Earlier readonly build checkpoints can receive a temporary reader-validation
lease but cannot become the default managed harness.

Managed desktop chats retain separate native history homes. Workflow 2 adds the
local administrator `memory/generateIdle` operation for their genuine completed
root after the normal six-hour idle threshold. The owner-bound product scheduler
must hold the original history-home maintenance lease, supply a private ten-minute
permit and cancel/await maintenance before a new turn. Native code reads the real
thread and complete rollout without resuming it, retains the existing SQL leases,
source/age/opt-out/quota filters, and runs Codex's original extraction and
consolidation pipeline. Ordinary startup still excludes the active root. This is
not a model tool, mobile bridge operation or peer API. A claimed job is not proof
that a memory was generated; adoption still requires real native retrieval and
workflow verification. QA may use the existing per-invocation idle-time override;
the product default remains six hours.
## Qualifying a Dev artifact

`qualify-native-memory-harness.py --check-only` checks the closed runtime image
against real same-source default native four-tool execution, settled genuine
learning, exact generated-document hashes, and native cross-device retrieval
proofs. Its required proof arguments identify private QA records, not memory
contents. After review, `--output` creates a new qualified image with proof hashes;
the original unqualified image and all native homes remain unchanged. Installation
still uses the normal profile-owned activator and current signed-in account.
