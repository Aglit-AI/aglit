# Aglit monorepo — start here

This file is the map. It is loaded into every agent (`CLAUDE.md`, `GEMINI.md`,
`QWEN.md` link here), so keep it short: **link to docs, never append logs or
session notes here.** Device reservations go in
`docs/operations/device-reservations.md` (kept on our computers, ignored by Git);
durable facts go in [docs/agent-guidance/memories.md](docs/agent-guidance/memories.md).

## Get up to speed in 5 minutes

1. Read this file.
2. Open [docs/README.md](docs/README.md) — topic → doc map. Full list: [docs/INDEX.md](docs/INDEX.md).
3. Read the section of [standing policies](docs/agent-guidance/standing-policies.md) for your task
   (devices, credentials, browser/computer use, releases, Dev/Staging…). It is the full
   former AGENTS.md text and still authoritative.
4. Use the matching skill in [`skills/`](skills/) (`.agents/skills/` are discovery links).
5. Check [memories](docs/agent-guidance/memories.md) for hard-won facts from past sessions.

## Hard rules (full text in standing policies)

- **Pipelines are device-owned.** Definitions, queues, gates, leases, receipts, logs and
  history live on the devices. Cloudflare is only a remote-access proxy. **No cloud pipeline
  state, no GitHub Actions or external CI/runners.**
- **No new Cloudflare resources** (DO, KV, D1, R2, Queues, Workers, tunnels, plan changes)
  without explicit human approval for that resource.
- **Production deployments, publication, promotion and rollback require explicit human approval.**
  Staging deployments do not require separate approval for authorized work; use registered
  package Pipelines and verify the live run. Preserve existing release gates and holds;
  gate changes still require explicit approval.
- **Staging is the internal team's primary environment** across all apps; Production is for
  selected external demo teams.
- **No automated tests, test runners or formatters.** Use targeted compile checks and real product checks.
- **Treat the Console as one shared WebView UI.** The phone app and browser render the same interface. Start UI diagnosis and fixes in the shared code; investigate a host-specific cause only when evidence points there.
- **Support touch, trackpad and mouse in the shared UI.** Verify touch swipes, horizontal trackpad gestures, and a draggable, hover-revealed scrollbar for mouse users on horizontally scrolling surfaces. Keep vertical scrolling inside content working.
- **Every employee works in the synced project, on every device (Mac and Windows). Allen has
  repeated this many times; do not deviate.** Staging's project sync (SMB mount and folder sync)
  delivers the registered monorepo project to every device **automatically**. Edit, build and run
  Dev (including Windows Dev) from that synced folder only. Never hand-copy source, clone, create
  worktrees, run ad-hoc bootstrap folders, or use legacy checkouts (for example
  `C:\Users\…\aglit-ai\Monorepo Legacy` or old `pipelines\*-bootstrap-*` dirs). Git runs on the
  project's source computer (Agle) over SSH. If a device lacks the project or its mount is stale,
  the bug is in sync: fix the sync code or mount so it syncs automatically. Don't work around it
  by hand.
- **Reuse the existing checkout/branch**; no new worktrees unless Allen asks. Never stash others'
  edits, force-push or rebase published history.
- **Never move a checked-out branch without its files** (`update-ref`, `reset --soft`). Publish with
  `scripts/dev/commit-owned-paths.cjs`; advance shared checkouts with `scripts/dev/advance-shared-checkout.cjs`
  ([policy](docs/agent-guidance/shared-checkout-concurrency.md)).
- **Every commit carries a review guide.** After the subject's blank line add
  `Guide: stable-key | Feature or fix`, a short overview and `* path` lines with indented summaries;
  the project Review tab is built from it. `node scripts/dev/commit-guide.cjs --template -- <paths>` prints one.
- **Credentials stay where they are.** Lookup instructions are in standing policies
  ("Managed-device credential lookup"); secrets live in Apple Passwords / Keychain. Never record secret values.
- **Each project gets one Aglit-managed system credentials folder.** Create it automatically with the
  project, bind it to that project's identity and access, and hide it from normal project and folder
  views. Surface it under **Projects → Setup → Credentials** for the selected project. Keep credential
  contents outside source and Git, and use the approved private or encrypted credential store.
- **Check logs before asking the user.** Trace the failure in the relevant device and service logs. Don’t ask someone to identify a screen, repeat an action or send an error you can find there.
- Ask the user only for a real decision, approval or human-only action; otherwise do the
  authorized, reversible work yourself.
- **Use Aglit for device work, not side channels.** To see or act on a team computer, use Aglit:
  an Aglit chat on that computer or the Console's live desktop (Claude in Chrome on Allen's Mac is
  signed in to the Staging Console). Answer chat questions and approvals there yourself. Don't open
  macOS Screen Sharing or VNC, and don't hand Allen a click (an account pick, a consent button, a
  pending question) when Aglit can do it. An agent that asks again after Allen has answered is a
  bug: answer in the Console and fix the cause.

## Devices (standing assignments)

Reach devices over the tailnet `<tailnet>.ts.net` (SSH / Screen Sharing / Chrome Remote Desktop).
The tailnet suffix is not recorded in the repo: get it from `tailscale status --json` (`MagicDNSSuffix`) or `AGLIT_TAILNET_SUFFIX`; scripts resolve it with `scripts/lib/tailnet.cjs` (`node scripts/lib/tailnet.cjs mike` prints Mike's host).
Verify identity and original host before acting — see
[managed device access](docs/agent-guidance/managed-deploy-and-device-identity.md).

| Device | Role | Address / account |
| --- | --- | --- |
| Agle | Allen's interactive Mac (`Agle-2.local`): coordination, canonical source (`/Users/allen/Projects/monorepo`), shared QA iPhone | `allen@agle.<tailnet>.ts.net` ( host key changed 2026-11-18 — verify before re-trusting); guest VM user `admin` |
| Allen's MacBook Air | Allen's laptop (`Allens-Air`); has its own checkout that merges from Agle. **Not Agle.** | local |
| Brian | Mac Desktop/CLI, SDK and iOS/TestFlight builds & signing (Mac lane moved from Miki 2026-12-14) | `aglit@brian.<tailnet>.ts.net` |
| Mike | **Staging pipeline controller** (since 2026-11-24); Mac + Android/Google Play builds, Mac Store, model proxy | `aglit@mike.<tailnet>.ts.net` |
| Miki | Mac installer canary and Production demo VM host; no Pipeline builds (Production computer `9ebc83c5d85d7b0e`, CLI install replaced the managed app) | `aglit@miki.<tailnet>.ts.net` |
| Joe | Windows Demo Host, installer canary and default Windows release runner (device `ac89116073c26299`) | `allen@joe.<tailnet>.ts.net` (key on Agle only; OS host `DESKTOP-JH9TKFV`; no Python) |
| Eglit | Windows dev + native Pipeline builds (device `ecc0ab8810cb1ebf`) | `shiki@eglit.<tailnet>.ts.net` (key on Agle only; OS host `DESKTOP-M7SSBMQ`) |
| Iris | Managed Windows host for existing workloads | `aglit@iris.<tailnet>.ts.net` |
| Milly | Managed Mac; runs the Staging web/API | `aglit@milly.<tailnet>.ts.net` (key on Agle only) |

Default release runners: **Joe** (Windows), **Mike** (Android, Web, API), **Brian** (Mac Desktop, iOS).
Production demo VM hosts (Miki, Milly, Eglit, Joe) take no new build steps.
SSH addresses verified 2026-11-23 from Agle; Windows hosts need PowerShell, not `python3`. Fill in “—” when confirmed; record the source in memories.

## Pipelines in one paragraph

**Aglit's own pipelines run in the Staging environment** (each device's
*Aglit Computer Use (Staging)* app; console `https://staging.aglit.ai/?settings=pipelines`).
Each package commits `.aglit/pipelines.yaml`. The device Pipeline service
(`packages/pipeline-app`) polls the repo, admits runs, and hands steps to the eligible
device. **The controller is Mike** (moved from Agle on 2026-11-24, when chat load stalled
Agle); Agle keeps its old catalog under an admission hold, so never release that hold
while Mike controls the repository. The controller refuses work below 10 GB free disk. The device that finishes a step owns its successors' offers
([handoffs](docs/development/device-owned-pipeline-handoffs.md)).
State per app profile: **Staging** `<userData>/pipelines` (Mac
`~/Library/Application Support/Aglit AI (Staging)/pipelines`, Windows
`%APPDATA%\Aglit AI (Staging)\pipelines`); production Computer Use
`~/.aglit-ai/pipelines/device` (empty is normal there). Work dirs: `~/.aglit-ai/pipelines/<package>`.
Fleet snapshot (read-only, run on any Mac of Allen's with tailnet SSH): `bash scripts/pipelines/collect-fleet-pipeline-state.sh`. Start with
[repository polling](docs/agent-guidance/repository-pipeline-polling.md),
[package Pipelines](docs/agent-guidance/package-pipelines.md) and
[pipeline-app README](packages/pipeline-app/README.md).
Debugging: check each device's Staging `state.json` (repositories/pipelines), its controller
lease (`owner.sqlite` is an exclusive SQLite lock, one owner per profile), and run receipts.

## Repo map

| Path | What |
| --- | --- |
| `packages/desktop-app` | Electron desktop (Computer Use) app + embedded API |
| `packages/host-app` | Aglit Host (physical host, VMs); Mac App Store / Microsoft Store |
| `packages/mobile-app` | React Native iOS/Android app |
| `packages/web-app` | Marketing site + Console; `/docs` renders `packages/cli/README.md` (public product docs) |
| `packages/public-api` | Cloudflare Worker: auth + relay between enrolled devices; serves Pipeline UI |
| `packages/pipeline-app` | Device Pipeline service, native runners, release ops |
| `packages/runtime-ui`, `shared-ui` | Shared UI (incl. Pipeline management UI) |
| `packages/cli`, `sdk`, `types` | CLI, SDK, OpenAPI types (`types/schema/public-api.openapi.yaml`) |
| `packages/model-proxy-service`, `network-router`, `staging-environment` | Services |
| `docs/` | Internal docs — see [docs/README.md](docs/README.md) |
| `skills/` | Canonical agent skills; run `node scripts/codex/sync-repo-skills.mjs` after adding one |
| `scripts/` | deploy, dev, mobile, windows, vm, codex, diagnostics… |

Product docs (public): `https://aglit.ai/docs` ← `packages/cli/README.md`.
Never move internal docs (hostnames, device IDs, credential locations) into the web-app.
