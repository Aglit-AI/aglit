---
name: aglit-remote-development
description: Debug or change Aglit remote web and mobile routing, auth restoration, chat dispatch, and stream integration.
---

Use this skill for work in the aglit-ai repository. Read [the task guidance](references/guidance.md) when this topic applies. Repository paths in that reference resolve from the aglit-ai repository root, not the skill directory. Keep universal shared-workspace rules in AGENTS.md in force.

For native Codex handoff, qualify a current paginated thread as well as legacy rollouts. Codex 0.166 needs the original native SQLite store and provider identifier; preserve the exact thread and rollout and coordinate native writer locks. Keep execution config private. Its built-in OpenAI provider uses `openai_base_url`, not the endpoint environment variable, and rejects a custom provider named `openai`. Resume retains dynamic tools, so an original non-Aglit thread needs the actual standalone MCP server. Delegate only that server’s native tool prompt to the authenticated Aglit SDK’s existing approval boundary. Require a real model/MCP call, context retention, concurrent-writer rejection and unchanged original config/auth; tool discovery alone is insufficient. Source MCP also needs the existing external runtime dependencies such as sharp.

For the native mini-computer browser, distinguish address-bar/tool URL admission from page-created child documents. An HTTPS-only navigation delegate also blocks `srcdoc`, `data:` and `blob:` frames. Check actual child-script completion and a rejected top-level navigation when changing that policy; preserve workspace-preview restrictions and account/storage partitions. A bounded macOS WebKit probe on an idle assigned runner can isolate the policy while the phone is busy, but does not establish physical-iPhone or authenticated-site acceptance.

Before repeating an iOS archive for a JavaScript packaging failure, exercise the actual Expo bundle separately on the assigned runner. The installed Expo 54 `export:embed` loader uses `EXPO_OVERRIDE_METRO_CONFIG`; parsing `--config` does not prove that the loader applied it. Scope overrides to the bundle process, preserve the generated client's project root and its symlink-target watch folders, and use exact locked dependencies in task-owned staging. Reuse existing renderer assets rather than generating them while Metro loads its configuration. The November 3 Firefox trial bundled all 3,182 modules only after these boundaries were preserved.

Before selecting a checkout or SSH target, follow [development environment identity](../../docs/agent-guidance/development-environment.md). Agle currently runs locally as `allen` on `Agle-2.local`, with Git source at `/Users/allen/Projects/monorepo`; the older `/Users/admin` managed-guest path is historical. Verify the current shell and device registration rather than SSHing to the old guest by default.

For missing account models, compare the actual native SDK version and authorized provider response with the picker. Dev12 froze Codex 0.155.1: the same original account omitted 6.1 Sol/6.1 Terra at that client version and returned both at 0.166.0. Reuse runtime-api/provider/codex-model-catalog and codex-release.json for catalog parsing/pagination and native build metadata. A renderer overlay cannot upgrade a frozen native SDK; include the release metadata in native cohort identity and preserve hidden-model/account boundaries. Verify the selected model through shared runCodexTurn; never add a model merely from claimed entitlement.

For native archive supervisors, align the archive timeout and every enclosing watchdog before launch. A full dependency rebuild exceeded the browser-overlay runner’s 20-minute bound without a compile error on November 3. Preserve the failed attempt and compiler objects; before releasing the exact owned cache lock, verify original process closure and the required privileged open-file inventory. Do not allocate another cache lane or weaken that recovery guard. Do not promise that an interrupted archive will reuse every completed compilation.

For embedded iOS bundle replacement, match the actual archive's export mode and Hermes toolchain. Dev14 incorrectly packaged a `--dev true` preflight bundle over Dev12's `--dev false` Hermes bundle, causing Expo's embedded devtools WebSocket exception. A successful Metro export is not startup proof. Qualify the embedded source prelude, exclude the development-only bootstrap, compile with the original Hermes version, and require the signed app's bundle hash to match that qualified output. Preserve the native executable and SDK identity; verify installed startup separately when the assigned phone is available.

The November 3 cold Dev13 archive finished in about 53 minutes with two workers on Brian after the native framework-path cohort changed. Treat a cold native/Pods archive separately from a small JavaScript overlay, and choose aligned finite inner/outer deadlines from measured work before launching; a supported, recorded same-process supervisor handoff must retain original PID/birth, process-group custody and worker bounds.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
