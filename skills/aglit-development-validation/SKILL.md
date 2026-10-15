---
name: aglit-development-validation
description: Build and validate changes in aglit-ai using focused checks, lean VM workflows, and existing authenticated product surfaces.
---

Use this skill for work in the aglit-ai repository. Read [the task guidance](references/guidance.md) when this topic applies. Repository paths in that reference resolve from the aglit-ai repository root, not the skill directory. Keep universal shared-workspace rules in AGENTS.md in force.

For missing development settings or a fresh checkout, read [development configuration](references/development-configuration.md). Use the managed-device setup skill for the Squad Google account and credential recovery.

Keep reusable executable helpers under the appropriate `scripts/` directory and authored reference material under `docs/`. Keep temporary task files and generated output in the owning session or outside-Git task workspace. Store acceptance evidence and handoff context in the canonical task/chat; do not create loose proof, evidence, handoff, `.agle*`, or agent-named artifacts in the repository root.

On the managed VM, the repository is /Users/admin/Projects/aglit-ai (SSH: agle.tailnet.ts.net). Resolve current device registration when targeting other devices; this host is a source checkout, not a universal rollout target.

Builds and deploys require Allen’s explicit request in the current conversation. He generally uses his MacBook Air for those operations; that location hint does not authorize agents to start them. See the explicit-request section in the guidance.

## Shared installer resource admission

Include `packages/chrome-extension` when creating a desktop packaging worktree.
Electron-builder can silently omit an extra resource absent from a sparse checkout;
require the packaged Chrome manifest and SQLite worker dependency closure before
signing. Use the same deterministic extension version in all released installers.
Compare the packaged extension version and content hash with the installed bundle:
changed filtered bytes require a new version, even when executable extension code
is unchanged. Windows shared-release deployment must use the extension contained
in the reviewed ZIP, never replace it from the deployment tooling checkout.
Normalize ASAR paths for policy matching, but use native separators for its
metadata and extraction APIs. Verify archive admission on Windows as well as
macOS; a public source directory named `cookies` must not bypass or break the
browser credential-file guard.


For a fresh Windows VM, verify a guest reboot after interactive startup: inherited unattended AutoLogonCount can leave a healthy app at sign-in on its next boot. Use the existing credential through LSA, verify readback without printing it, remove the one-shot count and plaintext Winlogon value, and require Limited interactive app/signer startup plus live input after reconnect. Persistent login changes need explicit authorization.

Use the app-equivalent Node HTTP client for the signed model preflight. A PowerShell Invoke-WebRequest 502 with signed_proxy_failed/fetch failed can differ from a passing Node request; compare bounded public transport checks before restarting a healthy signer. Never infer model readiness from its listening port.
