# Aglit guidance

This guide now lives in the [aglit-development-validation skill](../../codex-skills/aglit-development-validation/SKILL.md). Its [maintained reference](../../codex-skills/aglit-development-validation/references/guidance.md) preserves the detailed guidance.

### Explicit lean desktop preset

Use `pnpm run dev:lean` (or `node scripts/dev/dev.js --preset=lean`) when the
physical host also runs employee work. It keeps the desktop runtime API, renderer
and Electron, and explicitly disables public API/proxy, hosted web, Metro,
simulators, optional workspace/interface/public-chat watchers and native helper
builds and automatic VM/process cleanup, even when the shell inherited opt-ins. Windows also omits the optional
hosted web and public API services. This preserves desktop authentication and
does not change packaged managed runtime or browser ownership. Missing Electron
artifacts fail with an explicit bootstrap instruction instead of an implicit rebuild.
The tmux desktop child uses desktop `dev:lean` so its package script cannot
re-enable a duplicate public API stack. Hosted remote
web/mobile flows need the corresponding explicit full preset; lean is not proof
that those routes work.

On macOS/Linux, lean startup reuses the existing tmux owner. Without that owner,
occupied desktop ports cause a refusal, never automatic process or port cleanup.
Ask the original owner to release a stale stack through its supported lifecycle;
do not launch a second stack or stop unrelated services. Inspect the selection
without starting anything with
`node scripts/dev/dev.js --preset=lean --print-command-selection`.
