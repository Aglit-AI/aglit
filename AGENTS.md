# Aglit agent guidance

Apply these rules on every task. Consult the linked topic guide only when its subject is relevant; do not read all guides before routine work.

## Always

- Treat authentication and authorization as P0. Scoped routes and UI must use the consolidated deny-by-default boundary. IDs are routing context, never proof of access. Keep unauthenticated exceptions explicit and metadata-free.
- Use backend metadata and generated OpenAPI contracts as sources of truth. Change the schema first, regenerate clients, then update callers. Reject unknown first-party tool parameters before side effects.
- Build shared user-facing behavior for web and mobile first. Use the desktop app as the bridge for local and managed-device capabilities.
- Work in the shared checkout on `master`; preserve concurrent edits. Do not create branches or worktrees, stash others' work, force-push, or rebase shared history. Coordinate overlapping files.
- Run only the smallest relevant validation. On the shared VM, use serial focused tests and bounded builds; do not start broad suites or leave test/dev processes running.
- Do not deploy, publish, promote, roll back, or change production/canary traffic without an explicit request in the current conversation. For an authorized deploy, state the target and focused validation first.
- Keep diagnostics bounded. Do not recursively scan managed-device user data, caches, generated output, or the repository root. Use typed task/session APIs and targeted source searches.
- Preserve user-visible proof and auditability for custom-tool actions. Use reliable execution mechanisms and show the resulting state in the relevant existing browser, desktop, or session surface.

## Read when relevant

| Work | Guide |
| --- | --- |
| Product architecture, auth, API contracts, tool presentation | [Product and tool architecture](docs/agent-guidance/product-and-tool-architecture.md) |
| Shared Git workflow, task records, enterprise workspaces, Handshake | [Workspace and task conventions](docs/agent-guidance/workspace-and-task-conventions.md) |
| Managed deployments, VM images, device identity, tunnels | [Managed deploy and device identity](docs/agent-guidance/managed-deploy-and-device-identity.md) |
| Custom web/app tools and their specific contracts | [Custom tool invariants](docs/agent-guidance/custom-tool-invariants.md) |
| Dev commands, VM resource safety, validation, type checks | [Development and validation](docs/agent-guidance/development-and-validation.md) |
| Remote web/mobile, auth, streams, browser and simulator QA | [Remote web and mobile](docs/agent-guidance/remote-web-and-mobile.md) |
| Skill runbooks, voice/STT, data paths, learning proposals | [Operational reference](docs/agent-guidance/operational-reference.md) |

For operational procedures, use the versioned `codex-skills/` runbooks linked in the relevant guide. Read only the runbook needed for the task.
