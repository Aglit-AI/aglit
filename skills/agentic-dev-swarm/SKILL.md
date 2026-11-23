---
name: agentic-dev-swarm
description: Set up development on one device or multiple authorized devices over a company private network or Tailscale, verify hot reload, and publish one dev-swarm branch with code-linked before/after image or video proof in a rolling PR. Use for Agentic Dev Swarm setup and ongoing development in that setup.
---

# Agentic Dev Swarm Setup

Deliver an inspectable edit-to-screen loop: one shared integration branch, one rolling PR to the project's base branch, and real visual/E2E proof in that PR. This skill supplies instructions, not a network, credentials or runtime.

## Refresh instructions on resumption

At task start/resumption, and when explicitly told instructions changed, re-read the authoritative repository's current development rules, this skill and its proof template. Discover the current open rolling PR. Do not assume an already-running chat automatically received a file update, or that an old prompt/PR still defines delivery. Use the current repository delegation and resource rules for scoped cross-chat coordination.

## Choose how to run Aglit

- **Aglit Hosted (easiest).** Use the default [Aglit Console](https://console.aglit.ai/) endpoint and enroll your devices.
- **Enterprise self-hosted.** An enterprise license is required. Run the [`@aglit-ai/server` package](https://www.npmjs.com/package/@aglit-ai/server?activeTab=readme). If you can easily create a CNAME in AWS, GCP, Cloudflare, or Azure, point it at your server or load balancer's hostname. Your devices need DNS resolution and HTTPS access through your VPN or VPC. If DNS or private networking is hard to arrange, **Tailscale is the next-easiest option after Hosted**. Follow the [private network and HMR guide](references/private-network-hmr.md). For enterprise self-hosted sales, email [sales@aglit.ai](mailto:sales@aglit.ai).

## Explain the setup before startup

Inspect repository instructions, existing dev commands, devices, live services and authorized access. Tell the user which checkout/device owns source; which devices run the UI/API/mobile clients; what services, private URLs/listeners or projections will start or be reused; and what remains running for review. Explain which edits HMR, which need a controlled restart, and which native/dependency changes need an authorized build/sign/install. Do not promise every edit can hot reload.

Explain that coherent commits will be pushed to `dev-swarm` and visual proof published in one rolling PR. Default-branch merging and production deployment are separate actions. This explanation is not a new confirmation gate for already-authorized reversible work. Obtain missing authorization before enrolling a device, altering network access policy, exposing a public service or performing a protected account/OS action.

For an already signed-in enrolled controller, use `aglit console` (`aglit-dev console` for source Dev or `aglit-staging console` for staging) to open Console with account and device verification completed. The CLI environment selects the profile. A company account server saved in that profile takes precedence over its built-in endpoint. Use Console WebRTC for authorized visual control, or `aglit ssh list` then `aglit ssh DEVICE_ID --command COMMAND` on supported Macs. SSH resolves enrolled device trust automatically; DEVICE_ID is not an employee ID or hostname. Over an existing authorized SSH connection, use the installed SDK and actual employee identity for the same canonical actions as MCP. Preserve passkeys, native approvals and E2E. See [Connect devices](../aglit-connect-devices/SKILL.md) for requirements.

## Establish private hot reload

Verify each original host, account, repository and selected device. Use the repository's verified registered project copies and current authoring rules. For Aglit enrollment/access only, use [Connect devices](https://github.com/Aglit-AI/aglit-plugin/blob/main/skills/aglit-connect-devices/SKILL.md) when needed; inspect installed tools rather than invent CLI operations. Network reachability does not grant application authorization.

For a project served across devices, verify reachability over the approved network. Reuse listeners, profiles, ports, identities and accounts. Use one registered shared project; authorized devices may author in its verified synchronized copies. Confirm project identity, catch-up and an owned reversible edit round trip before claiming shared edits. Avoid unrelated clones and additional sync engines. Keep secrets, private state, dependencies and build outputs outside shared source. Managed folder sync includes Git metadata, so serialize all Git mutations through the same authoritative integration owner and mutex rather than assuming synchronization provides atomic transactions. Build-only projections consume a selected revision or explicitly scoped reviewed changes.

Start the narrow existing dev entrypoint. Verify client URL, API/auth origin and live-update transport from every claimed device: remote localhost is the client device, not the source host. Preserve host/origin allowlists, certificates, authentication and WebSocket routing. Use the installed framework/version, without disabling security checks to make HMR connect.

Observe an owned reversible edit or the requested change through watcher rebuild, actual client update and visible behavior. Preserve login, mounted state, selections, saved work and approvals. Processes, HTTP health and source sync alone do not prove HMR. Verify each claimed platform separately; native changes use the repository's authorized update path.

Builds and deploys should finish in under 10 minutes. At 10 minutes, identify the slow phase, check worker progress and cache reuse, and diagnose or safely retry the operation. Preserve existing release checks and receipts.

When a Pipeline candidate fails and a newer revision has merged on the watched branch, use the latest merged revision for the next candidate. Confirm closure through the original run’s record, let the normal Pipeline pick up the new source, and verify the new run’s revision and approval status.

## One branch and one review surface

Read the committed `.aglit/dev-swarm.json` from the registered checkout's `HEAD` before choosing refs. For example, `{"integrationBranch":"team/integration","baseBranch":"main"}`. Both keys are optional: the integration branch defaults to `dev-swarm`; the base is `master` if it exists on origin, otherwise the GitHub default branch. Branches must be distinct, literal Git branch names, not refs or revision expressions. Resolve and report both exact names and tips before making changes. In the examples below, use the resolved names wherever `dev-swarm` or the default/base branch is mentioned; do not rename existing branches as part of a task.

Reuse the existing synchronized checkout without switching, resetting or stashing under another writer. Preserve staged, dirty, untracked and unpublished work. All authors work on the configured integration branch. Make coherent owned commits as work lands. Review pending changes at least every 15 minutes during active editing, and before long validation, a blocker/dependency wait, request-input handoff, reassignment, context handoff, or ending a turn. If source changed, checkpoint and push reviewed work to the integration branch before waiting; do not let missing UI proof, a build, sign-in, or another task's blocker make recoverable source disappear. A checkpoint is not feature acceptance: record actual checks, known failures and remaining acceptance in the task/PR. If committing or pushing itself is blocked, retain the exact paths, blocker and next command in the owning task and retry on resumption.

Use Conventional Commits (`fix(scope): ...`, `feat(scope): ...`, `docs(scope): ...`, or `refactor(scope): ...`) with a concrete description of the change. Group each independent concern into its own reviewable commit; keep required imports, generated contracts and dependent files together so each commit can stand on its own when merged into the default branch. Avoid mixed catch-all snapshots, `WIP`/`checkpoint` subjects and repeated formatting-only churn. Put partial validation and remaining work in the body rather than implying an unverified fix passed. Preserve published history and other owners' commits; do not amend, squash, rebase or merge merely to tidy a checkpoint. Follow the separate reconciliation and merge rules below.

For coding work add a todo to checkpoint the owned changes on `dev-swarm` and
verify the commit in the rolling PR. Include a `Guide: stable-key | Feature or fix`
line in the commit body, after the subject's blank line. Follow it with a short
review overview and `* repo/relative/path` entries with two-space-indented
summaries. Keep lines within the commitlint limits. Reuse the exact key and title
on follow-up commits in the same chapter; repeat only summaries that changed.
Write the guide before submitting the PR so Code can read it from git without
running another model. Keep proof and chat links in the standard PR proof comment.

After the commit appears in the open rolling PR, call `p1_system` from the
originating chat with `action: record_dev_swarm_publication`, the executing
`employee_id`, the registered checkout `path`, the PR `pull_request`, and the
published `commit_sha`. Include `team_id` for a team-scoped project. The device
verifies the commit trailer against the current chat before recording it. This
enables line feedback on that project's publishing computer; a PR proof link
alone does not authorize delivery to a chat.

The integration owner reviews the complete canonical shared working tree, including staged, unstaged and non-ignored untracked work from earlier sessions, and checkpoints it in coherent groups. Preserve active owners' staged content using scoped or isolated indexes. Inspect temporary probes, generated artifacts, credentials and local files before staging; keep them outside source commits. Do not silently omit unfinished source: checkpoint reviewed coherent portions, and retain ownership, exact remaining paths and blockers in the task. Review and push through the rolling PR workflow so pending source is accounted for at the next merge.

Use one shared atomic repository/device-scoped Git mutex for complete short commit/push windows. Preserve other owners' staged work with scoped or isolated-index commits. Separate devices need the same authoritative mutex, not independent locks. Do not hold it across builds, E2E or approval waits.

Never require other writers to stop editing, a globally clean working tree, or user confirmation of an exclusive checkout window to make Conventional Commits. The mutex serializes Git metadata changes, not source edits. Commit one reviewed concern at a time: capture its paths or hunks against an exact `HEAD`, build and inspect that immutable candidate in an isolated index, and verify the paths and content in the resulting commit. For a whole-file scoped commit, first verify that the selected working-tree versions still match what was reviewed and that the commit will not consume another owner's staged changes. If a selected file changes during review, commit only the reviewed hunks from the snapshot or refresh that group; leave newer edits and unrelated staged, dirty and untracked content intact. If `HEAD` or the index moves, re-read the affected state and retry the scoped operation under the short mutex. Continue independent groups instead of asking everyone to pause. Never blanket-stage the shared checkout or publish a candidate that differs from its reviewed contents.

Record the owning chat on every new dev-swarm commit with a Git message trailer. For a Codex commit, use `Codex-Thread-Id: <id>` with the exact `CODEX_THREAD_ID` from the originating Codex shell or the verified native thread ID. Carry that ID into remote Git commands when needed. For other chat hosts, use `Chat-Session-Id: <id>` with the verified native chat session ID. If an existing commit is replayed or merged, retain its original message and trailer. Check new trailers before pushing and verify they survive on the default branch after the merge. Use a verified chat ID for checkpoints, integration commits, and reverts too. Obtain the ID from the originating host before publishing an agent-authored commit.

Before publishing a whole-working-tree checkpoint, use a temporary Git index and compare the candidate tree with both fetched branch tips. Review its complete path list and diff, including deletions and newly tracked files. For a modified path that appears to undo an existing fix, compare its blob with prior versions of that path. Check whether the reversal was intended and exercise the affected behavior before integrating the snapshot. Flag unresolved reversals and local artifacts in the snapshot review. Resolve unexplained reversals before pushing. Confirm the final merge candidate includes the expected unchanged fixes as well as the requested edits.

Never move the checked-out branch of a shared checkout without its files. A commit built in an isolated index is published by pushing it to the remote branch; the local branch is not touched. Moving the checked-out branch with `update-ref`, `reset --soft` or `branch -f` leaves every file the move changed at its old content, so the checkout and everything running from it silently revert the new commits while Git reports them as someone's local edits. The integration owner advances the canonical checkout with a two-tree update that replaces untouched files, three-way merges files carrying active edits, refuses on conflicts and moves the branch last. In Aglit's repository that is `scripts/dev/advance-shared-checkout.cjs` (with `--merge <ref>` for reconciliation), publication is `scripts/dev/commit-owned-paths.cjs`, and a `reference-transaction` guard installed by `scripts/dev/install-git-guards.sh` refuses a branch move that would leave changed files stale. See [shared checkout concurrency](../../docs/agent-guidance/shared-checkout-concurrency.md). When a modified file appears to undo a recent fix, compare it with the previous commit before committing or restoring it: it is usually a stale checkout, not anyone's work.

Maintain one rolling `dev-swarm` to default-branch PR. Its head must be the actual, complete `dev-swarm` branch verbatim, including every committed change on that branch. Never cherry-pick, copy selected patches, or assemble a filtered branch to represent the PR. Verify that the PR head SHA equals the current remote `dev-swarm` SHA before review and delivery; inspect the full PR diff against its actual base. A task's proof comment may describe its own change, but does not narrow the PR's contents or merge acceptance to that subset. Keep the description short: the batch purpose, current acceptance limits, and optional bullet links to proof comments. Do not require a shared overview table or repeatedly rewrite the description as authors push changes.

Default to one self-contained proof comment per coherent change or screen. Each owner updates their own comment with actual before/after captures, playable recordings, code/source/device labels and concise E2E results. A reviewable proof comment fully satisfies evidence placement; duplicating its media into the overview is optional. Keep each proof comment concise (normally 100-200 words of explanation, excluding media and essential source/device labels). Put the owning canonical task ID and its real task/chat link in the header; if no ticket exists, use the native chat ID. Use only a URL supplied by the actual workflow/tool/UI; never invent a ticket or share URL. If no accessible link exists, state that beside the exact ID. Use a small two-column Before/After table for images, with one Markdown line per row. Put recordings and brief results outside the table; avoid paragraphs, nested lists, raw pipes or multiline HTML inside cells. This is a per-comment table, not a shared overview table. Preserve other owners' comments and evidence.

Before posting proof and after each push, discover the current OPEN PR for that exact head/base; never reuse a stored PR number without checking its state. If the prior PR merged/closed and pending changes exist, open the next rolling PR automatically within the authorized dev workflow. No per-feature review branches/PRs or cherry-pick queues. Keep UI and supporting backend changes together. If updating the description, read its latest body and preserve other sections; use the shared short mutation window when available.

Delegate independent work or device QA within the user's authorized task when it improves completion time or avoids overloading a host. Reuse matching tasks/chats before creating a bounded execution. Handoffs carry scope, source revision, acceptance checks, nonoverlapping file/input ownership, device/resource allocation and this convention. All authors use verified copies of the same registered synchronized project, the shared dev-swarm branch and PR. Cross-employee follow-ups, blocker resolution and evidence return are allowed within that scope; keep them actionable and avoid status polling or acknowledgement loops. Check device reservations and physical-host CPU, memory, disk, browser tabs and live streams before assigning work. Reuse tabs and close only task-owned temporary tabs/captures no longer needed. Preserve authentication, approvals, standing assignments and serialized physical-device input. The original owner reviews returned evidence and finishes the task; dispatch alone is not integrated acceptance.

## Actual visual proof, directly in the PR

Use the bundled [PR template](assets/pull-request-template.md) for the rolling PR and each coherent change's evidence comment. Replace the example fields with accessible embedded media and actual results before marking the entry ready. A list of changed files or promises to capture evidence is not visual acceptance.

Put each UI change entry in its owner's proof comment using the bundled template. The overview may link to it with a simple bullet; no table or media duplication is required. Each entry contains:

- Owning task/chat ID and actual accessible task/chat link, screen and changed behavior, with exact file/diff and commit links.
- Actual before/after screenshots of the same screen, viewport/device and comparable state, identifying baseline and updated source/build. Embed usable previews through supported attachments, not just filesystem paths or a plan. Do not use mockups or fabricate a missing baseline; label gaps honestly.
- Short comparable recordings for slowness, animation or multistep behavior. Use the same action, workload and device; label cold/warm state, observed elapsed times and limitations. Still images do not establish improved speed.
- Steps to try it, expected/observed results, tested source/build/device and real E2E gaps. Exercise relevant saves, persistence, restart/reconnect and failure behavior.

Use supported attachments or existing evidence storage with appropriate access. Keep credentials/private account state out of PRs, media, source and logs. Redact sensitive portions without obscuring the tested behavior. Do not add acceptance/status/ownership/proof-plan files to docs just to show activity. Genuine product/developer documentation may change when needed. Report already-merged implementation's validation in the existing PR instead of manufacturing code changes. Nonvisual work needs appropriate behavioral evidence; documentation-only work needs no invented UI proof.

Continue fixing and exercising the actual product until changes are pushed and the PR has reviewable real E2E proof. Open the published proof comment (or overview, if used) and verify its images render, videos play and source/device/result labels are present. A successful upload or API edit receipt alone does not verify presentation. Syntax, mocks, builds and health checks alone are insufficient. For a genuine external dependency/auth/approval blocker, preserve work, identify the exact blocker and partial result in the PR, and continue independent authorized work. If remaining progress requires a concrete user answer or user-only action, use the current harness's native request-input tool and keep the question pending; a final prose blocked or question does not create Needs input. Resource waits use supported recovery/waiting without inventing user questions. Preserve native approvals. Read owner-authorized private credential instructions before requesting PINs/passwords; use only the exact original device/service credential through the permitted transport. Never guess or bypass handoffs. Do not wait for user review after delivering a tested result.

## Completion requires published evidence

Todo proof is captured automatically: marking a todo done attaches the newest successful check you ran (a browser/desktop/device screenshot first, otherwise the command or file output), and `mark_done` fails if no check ran since the todo was created. Reuse those saved captures in the PR proof comment; you have the browser, desktop and GitHub tools to upload them yourself, so publishing proof is part of the work, not a reason to wait.

Before claiming completion, check the requested outcomes against actual product runs, then open the current PR and inspect the owner's published evidence. Required images must be embedded and accessible, required interaction videos playable, and the changed behavior/source/device identified. Local paths, text-only assertions, build logs, prior-revision media and promises to upload do not satisfy that check. Reuse existing proof when it still applies; do not manufacture extra changes, duplicate comments or require a video for nonvisual instruction-only work.

The final delivery reply links directly to the owner's proof comment and states what actually passed plus any remaining limits. If required acceptance or media is missing, keep the work unfinished; do not use completed/ready/verified language or close the task merely because the code was pushed. Continue independent authorized recovery. Use native request-input for a concrete missing user answer or user-only action, preserving original approvals. Resource/dependency waits use the supported waiting state and retain unfinished work; do not invent a question to make them appear user-blocked. If an unavoidable yield is necessary, explicitly report partial delivery and the exact missing acceptance rather than imply completion.

## Merge the rolling PR

Before asking for merge approval, verify the exact open PR's base and head refs, that the requested commit is already in the published head, and whether the PR is a draft, conflicted, or waiting on checks or reviews. Fetch both exact tips and run the read-only conflict preview in the [branch reconciliation guide](references/safe-replay.md). Do not start a merge on the shared checkout or treat a clean preview as passing GitHub's gates. If blocked, hand off the two SHAs, conflict paths and affected owners to one integration task rather than starting parallel resolutions.

Merge the user-approved batch with GitHub’s **Create a merge commit** method. Pass the reviewed head SHA as the expected head. If it moves, inspect the additional changes and confirm the batch is still covered by the approval. Preserve the original commits and their authors, messages and chat trailers.

After merging, fetch both branch tips and verify that the approved head is an ancestor of the default branch. When the published `dev-swarm` tip is an ancestor of the default tip, fast-forward `dev-swarm` to that tip. When the default tip is already an ancestor of `dev-swarm`, keep the newer work. If both branches advanced, merge the default branch into `dev-swarm`, review any conflicts and publish the result with an ordinary push. Use the shared Git mutex for mutations and preserve concurrent local edits. Build the reconciliation as a pushed commit, then bring each shared checkout to it together with its files; never move a checked-out branch on its own. The [branch reconciliation guide](references/safe-replay.md) includes the ancestry checks.

Open the next rolling PR when `dev-swarm` has pending changes. Keep the production release gate separate.

Return private dev entrypoints, the rolling PR, observed edit-to-screen behavior per device and remaining limits. Keep intended review services running; release task-owned input/locks and stop only unneeded task-owned helpers. Skill publication, HMR setup, feature acceptance, merge and deployment are distinct results.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
