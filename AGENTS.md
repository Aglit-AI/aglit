# Aglit agent guidance

Read the relevant guide below when its topic arises. Apply these rules on every task:

- Auth is deny by default; IDs and claimed roles never grant access. Preserve explicit, metadata-free public exceptions.
- Treat backend metadata and generated OpenAPI contracts as authoritative. Change schemas first and reject unknown tool inputs before side effects.
- Build shared web/mobile behavior first; desktop bridges local apps and devices.
- Work on shared `master`; preserve others' edits. No new branch/worktree, stash, force-push, or rebase of shared history. Coordinate overlap.
- Use bounded diagnosis and the smallest serial, focused validation on the VM. Do not scan user data, caches, generated output, or the whole repo, and do not leave dev/test processes running.
- Do not deploy, publish, promote, roll back, or change production/canary traffic without an explicit request in this conversation. For authorized releases, state target and focused validation first.
- Keep custom-tool actions auditable and prove visible outcomes on the actual product surface.

Guides: [architecture, auth, API](docs/agent-guidance/product-and-tool-architecture.md) · [workspace and Git](docs/agent-guidance/workspace-and-task-conventions.md) · [deploy and devices](docs/agent-guidance/managed-deploy-and-device-identity.md) · [custom tools](docs/agent-guidance/custom-tool-invariants.md) · [development and validation](docs/agent-guidance/development-and-validation.md) · [remote web/mobile](docs/agent-guidance/remote-web-and-mobile.md) · [operations](docs/agent-guidance/operational-reference.md). Read only the needed `codex-skills/` runbook linked there.
