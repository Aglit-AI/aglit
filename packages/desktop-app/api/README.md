# Desktop API

This directory belongs to `@aglit-ai/desktop-app`; it is not a standalone package.
It owns Desktop service composition, authenticated local/remote routes, device
integration, persisted chat/task state, and the Desktop bridge to the shared runtime.

- `src/bootstrap.ts` composes source-development services; `src/server.ts` mounts routes.
- `src/routers/` owns HTTP handlers; `src/services/` owns Desktop services and tools.
- `src/runtime/` supplies Desktop capabilities to shared runtime code.
- `src/index.ts` exposes the Desktop API boundary consumed by Electron.

Shared provider execution belongs to [runtime-api](../../runtime-api/README.md).
Shared React views belong to [runtime-ui](../../runtime-ui/README.md).
Cross-process native contracts belong to [desktop shared code](../shared/README.md).
Keep those package READMEs authoritative rather than duplicating their changing
implementation or release state here.

Use the existing [Desktop development loop](../../../docs/agent-guidance/development-and-validation.md#fast-desktop-iteration)
and its owned profile, ports and reload path. Source development and signed packaged
guests have different reload capabilities; a build or healthy endpoint does not
establish behavioral acceptance. Follow [workspace guidance](../../../skills/aglit-workspace-conventions/SKILL.md)
for shared edits and artifact placement. Keep captures and execution logs with their
owning chat/session instead of adding ticket-specific verification archives here.
