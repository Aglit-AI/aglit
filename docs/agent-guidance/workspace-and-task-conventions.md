## Conventions

- All employees work directly on master in their existing shared checkout. Do not create task/feature branches or worktrees. Fetch origin master frequently and fast-forward when safe; commit reviewed changes and push master. Preserve concurrent dirty files, coordinate overlaps, and never force-push or rebase shared/published history.
- After an interrupted provider run, device restart, explicit task resumption, or roughly 15 minutes idle, re-read the canonical task and recent manager/employee updates before consequential work. Check owner, status, todos, blockers, merged commits, deployment, and remaining proof; skip work already completed elsewhere. For code, fetch and compare upstream with the dirty shared checkout, then coordinate safe integration. Keep checks bounded and avoid repeating them in rapid retries with no state change.

- Never use Git worktrees for agent or subagent work. All agents must work in the shared repository workspace, preserve concurrent edits, and coordinate with disjoint file ownership.
- Never `git stash` (including `stash push`, `stash -u`, or `stash --keep-index`) to hide in-progress or other agents' working-tree files before a deploy, commit, rebase, or type-check. Leave concurrent edits in place. Commit or deploy only the files you own. If a dirty tree blocks a command, stop and coordinate; do not sweep the tree into `wip-unrelated-*` stashes.
- When the user explicitly directs an agent to commit the shared dirty worktree blindly, treat every tracked and untracked change currently present as intended shared work: stage and commit all of it together without filtering by ownership or reverting another agent's edits. This explicit instruction overrides the normal file-ownership restriction for that commit only; report the included paths and still resolve rebase conflicts without discarding either side.
- User-shared UUIDs are chat session IDs. Resolve from `agents/<agentId>/sessions/<sessionId>/` under userData.
- `packages/enterprise-workspace/src/workspaces/<workspace>/` is the source of truth for each enterprise workspace, including assets and branding. `scripts/export-defaults.ts` exports from that source tree into `packages/enterprise-workspace/dist/defaults/...`.
- Enterprise workspace imports must use only the individual exported workspace packages under `packages/enterprise-workspace/dist/defaults/workspaces/<workspace-slug>`.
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
- Use Tasks for research, debugging, investigation, workspace-visible feature work, follow-up engineering work, scheduled/reusable automation, multi-agent delegation, or anything the user should expect to see on the Tasks page. Keep chats as chats only for super-simple requests such as greetings, time checks, and capability descriptions. Create them with `p1_task`; todos are not a substitute for task records.
- Use Todos only as the current agent's local execution checklist for simple ordered steps that one agent can finish in the active session. Todos do not complete themselves, do not create Tasks page entries, and must be marked done by the agent with proof as work finishes.
- Validate changes with the smallest relevant focused tests, type checks, lint checks, or targeted smoke checks that fit available machine resources. Run heavier product-path validation only when the user explicitly requests it or the change cannot be assessed safely with focused checks.
- Never use `request_clarification` as task-state bookkeeping: not to keep work open, avoid cancellation, report incomplete proof, or hand unfinished work back to the user. Continue the task instead. A clarification request is valid only when a concrete user answer or unavailable external action is actually required to proceed.
- A task may be marked completed when its acceptance criteria and todos are satisfied with proportionate evidence from the focused checks appropriate to the change.
- Feature tasks must update relevant durable documentation for new behavior or changed architecture, including sequence diagrams or flow diagrams when interactions, ownership, auth boundaries, or multi-step state transitions materially change. Documentation evidence is part of completion when applicable.
- Never deploy, publish, promote, roll back, or change production/canary traffic unless the user explicitly asks for that deployment action in the current conversation. A request to fix, test, validate, finish, or make a feature work authorizes local implementation and validation only; it does not imply deployment authority. Before any authorized deployment, state the exact target and report the focused validation that has passed.

## Repository Workflow

- Summarize repository changes before committing.
- Commit feature and fix work with Conventional Commits.
- Split unrelated work into multiple focused commits.
- Push completed commits to the active branch after validation unless the user explicitly asks not to.
