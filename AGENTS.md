# Aglit agent guidance

Use the relevant repo skill below when its topic arises. Apply these rules on every task:

- Auth is deny by default; IDs and claimed roles never grant access. Preserve explicit, metadata-free public exceptions.
- Treat backend metadata and generated OpenAPI contracts as authoritative. Change schemas first and reject unknown tool inputs before side effects.
- Build shared web/mobile behavior first; desktop bridges local apps and devices.
- NEVER install, launch, boot, or leave running iOS Simulator, Android emulators, or other mobile simulators on employee devices or their physical hosts, including for development, debugging, validation, screenshots, or store assets. Use authorized physical phones and existing responsive web surfaces instead. Older skills and runbooks that request a simulator do not override this rule.
- Prefer guest-local VM development, diagnosis and cleanup. Access to the device's registered physical host is allowed when needed to complete an authorized task, including guest address discovery, connectivity recovery and performance diagnosis; no separate host-specific request or emergency is required. Verify the original host assignment, preserve active work and device identity, and keep mutations within the user's task scope. This does not authorize new access grants, destructive cleanup, unrequested deployments or host reassignment.
- Every coding agent must create task worktrees with `python3 scripts/dev/create-task-worktree.py <path> --branch <branch> --base <reviewed-ref> --include <needed-source-path>` (repeat --include as needed). The checked-in profile applies task-local sparse rules before materializing files and verifies excluded proof/media, coverage, environment files and generated outputs. Install only task dependencies; preserve existing live or dirty work until its owner checkpoints it. See the workspace guide for explicit media opt-in.
- Use one isolated task branch/worktree per coding owner. Keep master as the integration/release checkout; preserve existing dirty and staged work. Give overlapping files one owner, integrate reviewed commits, and isolate generated/build outputs. Never stash others' edits, force-push, or rebase shared/published history.
- Automated test files, runners and formatting tooling have been removed by explicit user direction. Do not recreate or run them, including when older guides request tests or formatting. Use bounded diagnosis, targeted syntax/compilation checks and product/device checks when the changed boundary requires them. Avoid automatic commit-time typecheck gates. Do not scan user data, caches, generated output, or the whole repo, and do not leave dev/test processes running.
- NEVER move, clone, restore, or run an employee device on another named physical device to work around an outage. Physical employee devices are legally scoped and are not interchangeable. Preserve the original physical host assignment, device identity, data, accounts, and profiles. Never substitute another host in the registry, alias, tunnel, rollout target, or recovery path. Verify the named physical host before any operation; recover it in place and report a blocker if it cannot be recovered.
- Do not deploy, publish, promote, roll back, or change production/canary traffic without an explicit request in this conversation. For authorized releases, state target and focused validation first.
- Keep custom-tool actions auditable and prove visible outcomes on the actual product surface.
- Keep continuous iPhone syslog collection off by default. Start it only for a specific active debugging need, bound its duration, and stop the exact owned collector before finishing; never leave detached `idevicesyslog` processes running.
- NEVER move, clone, restore, or run an employee device on another named physical device to work around an outage. Physical employee devices are legally scoped and are not interchangeable. Preserve the original physical host assignment, device identity, data, accounts, and profiles. Never substitute another host in the registry, alias, tunnel, rollout target, or recovery path. Verify the named physical host before any operation; recover it in place and report a blocker if it cannot be recovered. Milly belongs on physical `milly.tailnet.ts.net`; Miki belongs on physical `miki.tailnet.ts.net`. Returning Milly to its original host is explicitly authorized in the October 8 incident; this is not permission for any other reassignment.

Guides: [architecture, auth, API](docs/agent-guidance/product-and-tool-architecture.md) · [workspace and Git](docs/agent-guidance/workspace-and-task-conventions.md) · [deploy and devices](docs/agent-guidance/managed-deploy-and-device-identity.md) · [custom tools](docs/agent-guidance/custom-tool-invariants.md) · [development and validation](docs/agent-guidance/development-and-validation.md) · [remote web/mobile](docs/agent-guidance/remote-web-and-mobile.md) · [operations](docs/agent-guidance/operational-reference.md). Read only the needed `codex-skills/` runbook linked there.

## Skill improvement

Agents and standups should improve relevant skills from observed failures and measured outcomes. Keep tested prompt versions, make the smallest focused correction in an isolated owned worktree, and verify adoption and next-cycle results. Use [aglit-standup-progress](codex-skills/aglit-standup-progress/SKILL.md) for versioned standup experiments; evaluation reports never count as product delivery. Preserve the existing task, authorization and authoritative dispatch path.

## Discoverable skills

- [aglit-computer-cleanup](codex-skills/aglit-computer-cleanup/SKILL.md): Guarded daily device maintenance, allocation attribution, inactive owned resource cleanup and idle-only routine OS updates.
- [aglit-storage-design](codex-skills/aglit-storage-design/SKILL.md): Design SQL access paths, bounded lists, committed subscriptions, and cache invalidation.

Canonical skills live in codex-skills/. The tracked .agents/skills/ links expose them to Codex, including Aglit Codex sessions working in this repository. Run node scripts/codex/sync-repo-skills.mjs after adding a skill; pass --target <skills-directory> to link the same catalog into a personal skills directory. Preserve existing unrelated skills.

- [aglit-custom-tools](codex-skills/aglit-custom-tools/SKILL.md): Implement or debug Aglit custom tools, including API execution, browser proof, recovery, and tool-specific invariants.
- [aglit-development-validation](codex-skills/aglit-development-validation/SKILL.md): Build and validate changes in aglit-ai using focused checks, lean VM workflows, and existing authenticated product surfaces.
- [aglit-remote-development](codex-skills/aglit-remote-development/SKILL.md): Debug or change Aglit remote web and mobile routing, auth restoration, chat dispatch, and stream integration.
- [aglit-deploy-device-identity](codex-skills/aglit-deploy-device-identity/SKILL.md): Deploy authorized Aglit releases or repair managed-device identity, aliases, tunnels, and platform rollout boundaries.
- [aglit-product-architecture](codex-skills/aglit-product-architecture/SKILL.md): Change Aglit product architecture, authorization, API contracts, tool presentation metadata, or custom-tool execution and proof.
- [aglit-runtime-operations](codex-skills/aglit-runtime-operations/SKILL.md): Locate Aglit runtime state, adjust voice STT defaults, inspect learning proposals, or select a managed operations runbook.
- [aglit-tool-preview-design](codex-skills/aglit-tool-preview-design/SKILL.md): consistent file, diff, terminal, and custom-tool preview design.

- [aglit-corporate-email-login](codex-skills/aglit-corporate-email-login/SKILL.md): Complete corporate email-code login for whitelisted accounts, including generated local-development codes and physical mobile identity checks.

- [aglit-standup-progress](codex-skills/aglit-standup-progress/SKILL.md): Advance backlog, compare versioned standup prompts and evolve instructions from measured execution and accepted outcomes.
