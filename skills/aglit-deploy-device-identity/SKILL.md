---
name: aglit-deploy-device-identity
description: Deploy authorized Aglit releases or repair managed-device identity, aliases, tunnels, and platform rollout boundaries.
---

Use this skill for work in the aglit-ai repository. Read [the task guidance](references/guidance.md) when this topic applies. Repository paths in that reference resolve from the aglit-ai repository root, not the skill directory. Keep universal shared-workspace rules in AGENTS.md in force.

Before selecting a checkout or SSH target, follow [development environment identity](../../docs/agent-guidance/development-environment.md). Agle currently runs locally as `allen` on `Agle-2.local`, with Git source at `/Users/allen/Projects/monorepo`; the older `/Users/admin` managed-guest path is historical. Verify the current shell and device registration rather than SSHing to the old guest by default.

For read-only native store diagnostics, inherit the canonical runner's allowlisted `PATH` and executable configuration in memory; verify CLI resolution before classifying authentication or provider failure.
A bare SSH shell without `gcloud` produced false Google `Unknown` while both stores were published.
Never print environment or token values, or broaden the configured account or OAuth scopes.

For SSH transport failures, rejected guest credentials, blocked generation admission, or post-deploy cleanup, read [SSH deployment and generation cleanup](references/ssh-deployment-and-cleanup.md). Continue through existing authorized access paths before asking the user to repair access.

## Release handoff

Aglit (Dev) internal iOS/TestFlight builds are an explicit exception: use the
existing Dev runner directly on Brian, without requiring the Pipeline UI or
registration. Build periodically for native validation and TestFlight renewal;
keep all build work off Agle. Retain native admission, signing, physical-phone
validation and tester-availability checks from the
[Dev client guide](../../docs/development/private-tailscale-dev-client.md).
Production release control remains subject to the Pipeline rules below.

Use [the pipeline UI](https://pipelines.aglit.ai/) for new manual builds, deployments, promotions, workflow runs and rollbacks. Complete routine sign-in using existing authorized browser sessions or credentials configured for the target service; human sign-in is not a prerequisite. Ask only when credentials are unavailable, MFA, CAPTCHA or an external approval requires the user, or a new permission is outside the authorized task. Never expose credentials, extract session tokens or copy another device's identity. Preserve disabled switches and QA/time gates. If a pipeline adapter is not connected, access is unavailable, or recovery requires CLI, report the limitation and obtain explicit scoped fallback authorization. Finish validation of an already running release before changing its control path. The runner's existing CLI adapters remain implementation details, not an alternative approval path.

A signed-out in-app browser does not establish that operator access is unavailable. Use the user’s requested browser and its existing authorized profile before reporting a sign-in blocker; never extract or transfer session credentials.

During app updates, resolve matching SecurityAgent keychain prompts using
[the configured VM password](../aglit-managed-device-setup/references/machine-authentication.md#securityagent-during-app-updates).
Record the scoped retry result in the update task.

An accepted PR is not release authorization. Preserve user holds and denied guards; never reroute a denied operation. Use [PR delivery](../aglit-pr-delivery/SKILL.md) for exact-SHA checks, independent review, normal merge and remote readback.

For an explicitly authorized release, name the target and focused validation first. Agle owns squad release unless the user explicitly appoints another owner. Serialize heavy builds/releases and physical-phone use; check capacity once and continue independent lightweight work when blocked.

For a timed-out source-only Pipeline consumer installation, inspect its durable
intent, current selector, native PID/birth and operator socket before any next
action. Never replay `--apply`. The frozen installer's
`--observe-retained-install` mode can settle the exact existing installation and
retained fence using its original publication baseline; it does not publish or
update listeners. Let the canonical startup checks finish and stream progress;
an outer 60-second process kill was insufficient on Agle. For a running native
publication, read its execution log's actual heavy-lease owner before calling it
stuck or dispatching anything else. A queued publication is already admitted.

A finite `--target` invocation can admit a newer source after its current run
closes; it does not guarantee one source per invocation. For a release scoped to
one admitted source, hold future Build progression through the normal authorized
controls. Observe the actual run, native children, dispatch owner and outer
command closure before reporting completion; a completed stage alone does not
prove the controller has stopped.

Classify preflight files by custody: use the relevant source guard’s bounded
public reader for public source manifests and verify their exact source and hashes.
Do not apply private receipt permissions or a small receipt-size limit to public
source files; keep authority, configuration and credentials on their private
readers. Exercise the exact native preflight and executable resolution without
dispatching a release before admitting heavy work. Local syntax checks do not
prove native custody or runtime configuration.
Load the actual dynamic Pipeline parser and source-policy dependencies from the
frozen checkout during preflight; hashing present files alone does not prove
the required dependency closure exists.

Freeze the reviewed revision. Record each public/device target separately: expected commit, observed commit, live version/active generation, health and pending/failed targets. Verify the authenticated model gateway, a real streamed response and an in-flight chat/tool surviving promotion with unchanged identity and persisted history. Retain the prior runtime until active work drains; defer promotion if continuity or a required guard fails.

Use [visual proof](../aglit-visual-proof/SKILL.md) for actual product acceptance. Keep one existing delivery checkpoint with merge, deployment and acceptance evidence distinguished, owner and precise remaining gate. No email, account, permission or purchase authority is implied by a release task.

## Original physical hosts

Milly belongs on physical `milly.<tailnet>.ts.net`; Miki belongs on physical `miki.<tailnet>.ts.net`. The October 8 incident explicitly authorized returning Milly to its original host; it grants no other reassignment. Never substitute another host in registries, aliases, tunnels, rollout targets or recovery paths. Preserve original device identity, data, accounts and profiles.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
