## Conventions

- Orphan cancellation must release the exact durable queue row before task history reports cancellation. A cancelled history record with a paused queue row can block every subsequent standup launch. Persistent-chat launch may repair that legacy mismatch only from the exact cancelled run, after confirming no live provider or unexpired owner lease; preserve live runs, genuine pauses, other tasks and the canonical chat. Complete each bounded standup report occurrence separately from its employees' unfinished tasks.

- Runtime follow-up and todo-tracking instructions live in `packages/desktop-app/api/src/services/chat/user-followup-guidance.ts`. The shared system prompt and both tool-result barge-in variants consume that source. Direct native user turns rely on the same system instructions; preserve their original user message rather than inserting instructions into user-authored history. Multi-step work requires actual `p1_todo` items, not only a prose checklist; related new work extends those todos without duplicating existing asks.

- Acknowledge human barge-ins with `p1_system action="speak"` first. Route unrelated actionable asks into a matching separate task and its original chat, or create a separate task/chat and start or queue it through supported task tools. Continue the original task in the current chat afterward. Related corrections, clarifications and follow-ups remain in the existing task; todos alone do not separate unrelated work. Honor explicit stops, pauses and priority changes, and never treat teammate coordination as new user authorization.

- Use one task branch and isolated Git worktree per coding owner. Keep master as the integration/release checkout and preserve all existing dirty, staged and untracked work. Record the base commit, branch, worktree path and owned files with the existing task. Fetch before starting and before integration; review upstream ancestry and overlapping changes rather than blindly pulling. Never force-push or rebase shared/published history.
- After an interrupted provider run, device restart, explicit task resumption, or roughly 15 minutes idle, re-read the canonical task and recent manager/employee updates before consequential work. Check owner, status, todos, blockers, merged commits, deployment, and remaining proof; skip work already completed elsewhere. For code, fetch and compare upstream with the dirty shared checkout, then coordinate safe integration. Keep checks bounded and avoid repeating them in rapid retries with no state change.

- Create worktrees from an explicit current base with a unique task branch. Every coding agent must create with --no-checkout and set task-local sparse checkout before materializing files. Include only the source/test directories needed for the task; excluding just screenshots from an otherwise full tree is insufficient. Expand sparse paths explicitly when a task needs additional source or release inputs. Do not copy production credentials or device identities. Isolate task ports, generated sources, dist output, incremental type caches and mutable dependencies: shared symlinked workspace node_modules can still overwrite generated packages. Only a read-only package store may be reused.
- Give overlapping files and schema generation one owner. Review each coherent task commit before integration through one integration owner; resolve conflicts with both diffs visible and preserve both intended behaviors. Existing live work need not move until its owner checkpoints it. In a dirty integration checkout, inspect staged paths and use a path-limited commit for owned files: ordinary git commit includes other owners' staged changes even after scoped git add.
- Independent builds may run concurrently in isolated source, dependency and output directories. Preserve ownership checks for shared mutable files, destructive maintenance and device activation; do not introduce a machine-wide build queue. Remove only an exact task-owned worktree after commits and required artifacts are integrated or preserved; never remove an active owner or deploy-source checkout.
- Never `git stash` (including `stash push`, `stash -u`, or `stash --keep-index`) to hide in-progress or other agents' working-tree files before a deploy, commit, rebase, or type-check. Leave concurrent edits in place. Commit or deploy only the files you own. If a dirty tree blocks a command, stop and coordinate; do not sweep the tree into `wip-unrelated-*` stashes.
- When the user explicitly directs an agent to commit the shared dirty worktree blindly, treat every tracked and untracked change currently present as intended shared work: stage and commit all of it together without filtering by ownership or reverting another agent's edits. This explicit instruction overrides the normal file-ownership restriction for that commit only; report the included paths and still resolve rebase conflicts without discarding either side.
- User-shared UUIDs are chat session IDs. Resolve from `agents/<agentId>/sessions/<sessionId>/` under userData.
- `packages/pipeline-app/workspaces/enterprise/src/workspaces/<workspace>/` is the source of truth for each enterprise workspace, including assets and branding. `scripts/export-defaults.ts` exports from that source tree into `packages/pipeline-app/workspaces/enterprise/dist/defaults/...`.
- Enterprise workspace imports must use only the individual exported workspace packages under `packages/pipeline-app/workspaces/enterprise/dist/defaults/workspaces/<workspace-slug>`.
- Never import the umbrella `enterprise-workspaces` package into runtime state; if it exists, remove it and re-import the specific workspace packages instead.
- Do not point runtime package references at standalone company workspace repos/packages; `enterprise-workspace` is the single runtime source of truth.
- Workspace references are code based by default. Bundled/exported workspace resources are the source of truth for workspace ids, agents, tasks, icons, descriptions, and counts; stored/server workspace records may carry operational metadata such as enablement, access rules, and sync timestamps, but must not override code resource contents when the code workspace exists.
- Handshake naming:
  - UI/package brand may remain `Joinhandshake` when requested.
  - Public company name: `Handshake`.
  - Legal name (legal contexts only): `Stryder Corp. d/b/a Handshake`.
- Handshake RL tasks must start with verbs and clear outcomes (for example: `Create RL Environment PRD`, `Implement RL Environment`).
- Handshake PRD flows must use Google Docs.
- Delivered RL environments must include a local launch path and a dedicated local-launch task.
- If no repo/codebase is provided for Handshake implementation, default to a standalone project at `~/.aglit-ai/<project-slug>`, initialize git, publish to GitHub, deploy to Vercel.
- For root-agent system-prompt validation, keep prompts minimal and objective-only; do not add tactical tool-order hints unless requested.
- For local desktop tool execution, seeding, and smoke checks, use the typed SDK over localhost HTTP. The stable supervisor endpoint is preferred; use the token from `<userData>/ipc/sdk-ipc.json` only as the localhost HTTP authorization credential, not as a reason to select IPC transport.
- In desktop dev, `/agents/:agentId/tools/execute` is localhost-HTTP-first. IPC is a compatibility fallback only when explicitly requested with `AGLIT_SDK_TRANSPORT=ipc`; do not silently fall back to IPC after an HTTP failure.
- When the user asks to launch, run, or smoke-test an existing task, use the direct task execution path first (`p1_task` with `action="run"` or the equivalent existing launcher). Do not build one-off scripts, alternate wrappers, or deeper runtime probes unless the direct launcher fails or the user explicitly asks for deeper debugging.
- Use one independently executable task per outcome and owner. Encourage delegation to authorized teammates with clear scope: implementation, PR review and sprint planning are separate tasks; unrelated features, investigations and operational fixes get separate tasks too. Keep ordinary steps and corrections in their owning task, and reuse matching tasks rather than duplicating work. Acknowledge requests and preserve required speaking, focused validation and inspected proof. Implementation delivers the scoped change and PR artifact with its evidence; review returns a verdict; planning prioritizes and assigns work. Manager notification, a receiving task, evidence transfer or administrative acceptance is not a prerequisite for independent task execution. Record only genuine technical prerequisites. Routine conversation and status replies remain chats.
- Generally allocate execution to ICs; managers prioritize, delegate, unblock, and review. Pure delegation, status checks, and routine coordination do not initialize a manager chat as a Task: use createTask=false. If you actually perform substantive review, analysis, testing, investigation, or implementation in this chat, track that work as a Task using p1_system set_chat_title with createTask=true and name it for the actual work, for example Review chat ownership changes or Investigate delegation failure. Preserve an existing linked task, run, and session; reuse it without creating a duplicate wrapper Task. Employee follow-ups remain in their existing tasks.
- Manager hourly standup reviews progression, stale task status, and concrete blockers using original session evidence. Take a useful authorized action and verify its result. Recover unexpected failures on the existing task; open intermediate steps alone do not justify relaunching. Preserve user pauses, ownership, approvals, and deployment boundaries.
- Load the [manager device recovery runbook](../managed-manager-recovery.md) when diagnosing an observed runtime problem; it is not injected into every manager prompt. Use existing identity-verified access and preserve authorization boundaries.
- Keep manager computers available for user follow-ups and emergency employee-device recovery. Delegate expensive development, builds, broad tests, browser batches and captures to healthy employees; managers must not leave local dev servers or watchers running. Use bounded local diagnostics and focused serial checks. Any necessary temporary manager validation must stop after proof is saved, preserving production, the model proxy, signer, supervisor, tunnels and active user work.
- Todos record meaningful intermediate steps for auditing. Mark finished steps with a concrete completion summary and attach relevant original evidence when available. Evidence is optional at the step level; open steps preserve history and do not block replies.
- Validate changes with the smallest relevant focused tests, type checks, lint checks, or targeted smoke checks that fit available machine resources. Run heavier product-path validation only when the user explicitly requests it or the change cannot be assessed safely with focused checks.
- Never use `request_clarification` as task-state bookkeeping: not to keep work open, avoid cancellation, report incomplete proof, or hand unfinished work back to the user. Continue the task instead. A clarification request is valid only when a concrete user answer or unavailable external action is actually required to proceed.
- Managers reconcile task completion against the requested acceptance criteria and proportionate evidence. Replies and clean provider exits preserve task status; explicit completion records a claim for audit. See [agent task auditing](../architecture/agent-task-auditing.md).
- Feature tasks must update relevant durable documentation for new behavior or changed architecture, including sequence diagrams or flow diagrams when interactions, ownership, auth boundaries, or multi-step state transitions materially change. Documentation evidence is part of completion when applicable.
- Never deploy, publish, promote, roll back, or change production/canary traffic unless the user explicitly asks for that deployment action in the current conversation. A request to fix, test, validate, finish, or make a feature work authorizes local implementation and validation only; it does not imply deployment authority. Before any authorized deployment, state the exact target and report the focused validation that has passed.

## Sparse worktree defaults

Create new coding checkouts through the repository helper:

```sh
python3 scripts/dev/create-task-worktree.py /private/tmp/aglit-my-task \
  --branch fix/my-task --base origin/master \
  --include packages/desktop-app/api/src/services/chat \
  --include packages/types/src
```

`--base` is required and resolved to a commit once. Fetch and review it before creation.
`--include` accepts literal repo-relative source/test files or directories. The versioned
`scripts/dev/task-worktree-profile.json` adds root configuration, the helper, agent guidance
and the development runbook. It excludes proof/media archives, coverage, tracked
`node_modules`, dist/cache outputs and environment files, even when a selected parent
directory contains them. A task that explicitly needs archived media can add
`--with-proof-media`; secret/dependency/generated-output exclusions remain in force.

The helper refuses an existing destination, checks disk headroom, creates with
`--no-checkout`, writes per-worktree rules, materializes the resolved commit, and verifies
excluded tracked files are absent. Before materialization, it pins `core.autocrlf=false`
and `core.eol=lf` in the new worktree configuration so Windows user defaults cannot
convert frozen source bytes. Fresh standalone release/bootstrap checkouts use the
same checkout-local settings. Existing checkouts are not rewritten or repaired; raw-byte
preflight guards still reject mismatches for their owner to resolve. It never changes
another worktree's sparse selection.
If setup fails after creation it retains that exact new checkout for inspection rather
than deleting data. Plain Git commands can bypass this helper: the mandatory agent rule
is the repo convention, not a Git-wide interception hook. Do not rely on
`core.sparseCheckout=true` alone; shared config can report true without a path file.

Keep the initial checkout dependency-free. Do not copy an existing `node_modules` tree or
repoint one checkout at another's writable dependencies. Prefer dependency-free checks
when sufficient. When installation is required, select only the needed package and its
workspace dependency closure, materialize its manifests/source explicitly, and use the
package manager's supported filtered install in this checkout. Inspect the resulting
scope and disk use; a filter does not guarantee root development dependencies disappear.
Sparse Git rules do not constrain untracked installs. Only an immutable package store
may be reused; generated sources, native outputs and caches remain task-local.

For source work needing only existing external tools and local workspace imports, add
`--workspace-package packages/<selected-package>` to the same creation command (repeatable).
Explicitly include each selected package and its declared workspace dependency closure,
including their `package.json` files and needed source. The helper links declared
`workspace:*`, `workspace:^` and `workspace:~` dependencies in each package's own
`node_modules`, including transitive workspace dependencies. Missing local manifests,
unsupported workspace aliases, existing dependency entries and shared/symlinked dependency
directories fail before linking. The initial checkout remains dependency-free by default.
This option installs no external packages and never links a whole shared `node_modules`;
use a deliberate filtered install with an immutable store when external dependencies are
needed. Node/TypeScript resolve task-local workspace packages before any root dependency
fallback, so building enterprise/aglit workspaces cannot silently import another checkout's
types/root/demo workspace copies. Builds and generated outputs remain separate steps.

For example, a workspace-only preparation can use:

```sh
python3 scripts/dev/create-task-worktree.py /private/tmp/task-workspace-build \
  --branch fix/task-workspace-build --base <reviewed-commit> \
  --include packages/types --include packages/root-workspace \
  --include packages/demo-workspace --include packages/pipeline-app/workspaces/aglit \
  --include packages/pipeline-app/workspaces/enterprise \
  --workspace-package packages/pipeline-app/workspaces/aglit \
  --workspace-package packages/pipeline-app/workspaces/enterprise
```

If an older parent checkout lacks the helper, read the helper and its sibling profile
from the reviewed base with `git show` into one unique task-owned temporary directory.
Invoke that copy with an explicit `--repo`, `--base` and `--branch`. Do not reset or switch
the parent checkout or substitute a full checkout. Record the helper's actual exclusion
verification, rather than just the presence of sparse configuration.

## Capture and generated-output storage

Keep reusable executable helpers under the appropriate `scripts/` directory. Root
files are reserved for repository configuration, manifests and required entrypoints.
Use `bash scripts/dev/start-root.sh` or `scripts/dev/start-dev.bat` for the relocated
development launchers; both resolve this checkout instead of a fixed device path.
Historical one-off device scripts were removed during artifact cleanup and remain
in Git history. Keep reusable agent helpers under the appropriate `scripts/` directory; use current managed-device
runbooks for supported operations. Never use broad process-name kills during dev startup.

Keep screenshots, recordings, DOM snapshots and execution-result dumps in the owning
task/session workspace or external artifact storage. Do not commit copies under
`docs/remote-access/screenshots`, `.agents/proofs`, `proof` or ticket-named folders.
Preserve authored documentation and link its original session evidence. QA scripts
default to temporary artifact storage; set their output directory to the owning session
when the evidence must persist. Generated development bundles and native `.build`
caches, `.swift-cache`, coverage reports and temporary QA browser profiles are local
outputs, not source files. Do not copy them between task checkouts.
The pre-commit artifact check rejects staged captures and caches even when force-added;
functional application assets and authored Markdown remain allowed. Run
`node scripts/git/check-no-generated-artifacts.js` for the same focused staged-file check.

Historical proof artifacts removed by AGLI-2721 remain in Git history. Existing authored
documentation can link the exact historical commit when a session artifact link is
unavailable. Deleting these entries reduces new checkout size; it does not shrink old
Git object packs or erase captures already materialized in other active worktrees.

Pipeline runner snapshots are retireable build tooling, not durable task repositories. Create task worktrees from the durable repository. Tooling retention must preserve any snapshot with linked Git worktree administration, including stale or unknown registrations; clean files and merged commits do not release that ownership.

## Repository Workflow

- Summarize repository changes before committing.
- Commit feature and fix work with Conventional Commits.
- Split unrelated work into multiple focused commits.
- Push completed commits to the active branch after validation unless the user explicitly asks not to.

## Agent approval feature flag

`AGLIT_AGENT_PEER_APPROVALS_ENABLED` controls approval decisions made through the existing signed `p1_employee` / `p1_task` boundary. Unset or `1` enables approvals by a different authorized teammate, including terminal deployments. `0` (or an invalid value) restores the existing assigned-manager policy for reversible file actions. The flag is backend configuration, not an agent tool argument.

The configured team, signed source device, persisted task/run/session bindings and original requester remain mandatory. Same-device/self approval, manual user input, stopped or held tasks, missing risk classification and stale approval ownership remain denied. Approval does not create task scope or authorize an unrequested release. Decisions retain the existing exact-approval audit record; its legacy `manager_employee_id` field records the verified source approver, without granting a manager role.

Flow: authenticated teammate -> existing signed employee boundary -> task/run/session authorization -> backend flag policy -> exact pending approval revalidation -> audited decision -> original paused execution resumes. Disabling the flag restores the manager relationship and routine-file/risk limits; it never removes authentication or task access checks.

## Repository layout

- `packages/` contains product and shared package source.
- `scripts/` contains reusable operations, development and diagnostic helpers;
  synthetic model image inputs live in `scripts/qa/fixtures/model-images/`.
- `skills/` is the canonical agent skill catalog. `.agents/skills/` contains only
  relative discovery links maintained by `scripts/codex/sync-repo-skills.mjs`.
- `docs/chrome-extension/` contains Chrome extension publishing and verification notes.
- `docs/archive/evidence/` preserves historical authored acceptance notes; these
  records are historical context, not evidence of current product validation.

Keep new evidence, generated wrappers, temporary helpers and build locks in the owning
session or ignored local output. Do not recreate the retired top-level `agents/`,
`manual/`, `evidence/` or `.generated/` source directories. The generated Safari wrapper
was unreferenced; it remains recoverable from Git history. Runtime `.build-locks/`
remains local ignored state. ESLint tooling and the obsolete completion-artifact test
configs were removed in accordance with the repository's no-test/no-formatting policy.
