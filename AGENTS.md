# Aglit

Keep shared context small. Use the relevant discoverable skill in `skills/`; read only the reference needed for the task. Aglit runtime `p1_*` instructions apply only when operating that runtime, not to ordinary Codex chat bookkeeping.

- Auth is deny by default; IDs and roles grant no access. Preserve explicit metadata-free public exceptions. Backend metadata/OpenAPI are authoritative; change schemas first and reject unknown inputs before side effects. Build shared web/mobile behavior first.
- Each coding owner creates an isolated checkout with `python3 scripts/dev/create-task-worktree.py <path> --branch codex/<task> --base <reviewed-ref> --include <source-path>` (repeat includes). Keep master for integration. Preserve others' work; never stash it, force-push or rebase published history. Read [workspace conventions](skills/aglit-workspace-conventions/SKILL.md) for checkout/integration details.
- Do not recreate or run automated tests, test runners or formatting tooling. Use bounded diagnosis, targeted syntax/compilation and actual product checks. No automatic commit-time typecheck gates, whole-repo/user-data/cache scans or lingering owned dev processes.
- Never use mobile simulators/emulators on employee devices or physical hosts. Use authorized physical phones or existing responsive web surfaces.
- Recover employee devices on their original physical hosts only. Preserve identity, data, accounts and active work; never move/clone/restore/run them on another host or change host bindings. Guest-local work is preferred; original-host access is allowed for authorized discovery/recovery/diagnosis. Milly: `milly.tailnet.ts.net`; Miki: `miki.tailnet.ts.net`. If in-place recovery fails, report the blocker. No new access grants are implied.
- Deploy/publish/promote/rollback/traffic changes require an explicit request in this conversation. State target and focused validation first. Keep custom-tool actions auditable with actual product proof. iPhone syslog collection must be task-specific, bounded and stopped before finishing.

Skills are canonical in `skills/`; `.agents/skills/` contains discovery links. After adding a skill run `node scripts/codex/sync-repo-skills.mjs`; preserve unrelated skills. Improve guidance from observed failures in an owned worktree; preserve task authorization and dispatch. Evaluation reports are not product delivery.
