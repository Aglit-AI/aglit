- Deployment control default: use https://pipelines.aglit.ai/pipeline for manual builds, deployments, promotions, workflow runs and rollbacks. Complete routine sign-in through existing authorized browser sessions or credentials configured for that service; do not require human sign-in by default. Ask only for unavailable credentials, user-required MFA/CAPTCHA/external approval, or a new permission outside the authorized task. Never expose credentials, extract session tokens or copy another device's identity. Disabled deployment/rollback switches and QA/time gates must not be bypassed. Report disconnected adapters or unavailable access and obtain explicit scoped CLI fallback authorization. Existing in-flight releases should finish their validation. The commands below document runner adapters and explicitly authorized recovery paths.
- Pipeline cleanup runs once under the canonical heavy lease and deploy lock before candidate worktree creation or artifact dispatch. Do not use `--skip-startup-cleanup` unless the outer workflow already completed and recorded the guarded collection. Shared-installer dispatch returns before ordinary source-deploy cleanup, so its outer runner owns this step.
- Failed signing/assembly output needs an owner-scoped failure hook: freshly created and unsealed only, exited child, fresh inode/realpath plus native reference checks, durable cleanup ledger, and measured filesystem free bytes. Protect receipts, live generations, original controller copies and rollback artifacts. An app directory's logical size is not measured APFS reclamation.
- Accept pipeline computer telemetry only after a fresh authenticated observation succeeds and the live card shows its sample time and guest metrics. New UI labels or a source revision alone do not prove backend acceptance. If current source accepts a sample but the live observer rejects a new field, inspect the deployed bundle and Durable Object binding/execution before changing the schema or relaxing validation; preserve stored release claims and SQL.
- Worker publication success does not prove Durable Object code adoption. Keep new command execution gated on a fresh real sample using the new contract and its persisted UI readback; a new UI can call an older state service during propagation. Preserve compatibility and existing claims, wait through bounded independent work, and do not repeatedly republish or clear storage to accelerate adoption. A cleanup task launch receipt means requested, not cleanup completed or space reclaimed.
- Host CD may advance a newer requested source after every original canary has succeeded and closed but its rollout never gained acceptance, provided no production job was admitted. Archive that unaccepted rollout and preserve every deployment receipt; never label it verified, replay its jobs or retire live/uncertain ownership. The new rollout still needs its own fresh recipe admission, native canaries and production gates.

- For slow native CLI verification in a task-owned GUI LaunchAgent, inspect `ProcessType` before extending deadlines. `Background` applies stronger OS resource restrictions; `Standard` is the documented default with light CPU/I/O limits, not unlimited `Interactive`. After the old invocation and its children positively close, use a new, fenced Standard carrier for explicitly requested bounded work while preserving canonical concurrency, allocating allowance/reserve/all-roots, custody and lease guards. Never change an active job's scheduling or interrupt other work. On original Miki, the same strict/deep/own-DR/publisher check took 178 seconds in Background and 14 seconds in Standard; cache/order were uncontrolled, so measure the actual production invocation too.
- Match diagnostic and production verification arguments, environment and job class. `codesign --verbose` and `--test-requirement` participate in verification policy; do not assume verbosity is cosmetic. Preserve cryptographic/resource checks, own designated-requirement verification and the fixed publisher predicate. Displaying an Authority or team is not publisher verification. A diagnostic pass or a larger timeout does not establish actual artifact admission, installation or pipeline readiness.

- Desktop deployment adapter: the legacy desktop GitHub release flow is deprecated for day-to-day internal rollout. The runner uses the repository-root `pnpm run deploy` managed rollout command. `pnpm --filter @aglit-ai/desktop-app run deploy:managed` and `pnpm run deploy:desktop:managed` remain aliases.
- For rapid internal managed-device iteration, prefer the fast managed path: `pnpm --filter @aglit-ai/desktop-app run deploy:managed:fast` or `pnpm run deploy:desktop:managed:fast`.
- For iterative deploys, resolve the current registry before choosing a cohort. Do not assume `canary` still means Milly or only demo devices. For a Milly acceptance deploy, use its current selector (currently `--tags milly`) or its exact managed-device identity; confirm the resolved guest selection before promotion. Use a broader cohort only when the user explicitly requests broader rollout.
- Deploy to multiple managed devices only when the user explicitly asks for a full customer release or broader managed-device rollout.
- Fast managed rollout targeting should prefer data-driven selectors over hardcoded device IDs:
  - use `--tags <tag[,tag...]>` for rollout cohorts such as `canary`
  - use `--os <mac|win>` to narrow tagged rollout targets by platform
  - use `--managed-device` or `--managed-host` only when exact targeting is required
- Current convenience aliases:
  - `deploy:managed:fast:canary` / `deploy:desktop:managed:fast:canary`
  - `deploy:managed:fast:mac` / `deploy:desktop:managed:fast:mac`
  - `deploy:managed:fast:win` / `deploy:desktop:managed:fast:win`
- `--skip-checks` is acceptable for rapid internal managed-device iteration, but keep that as a deploy-loop optimization only; the normal expectation is still to run the smallest relevant modular type checks before landing changes or when debugging correctness issues.
- Legacy desktop release/publish commands remain in the repo only for fallback/manual use. Do not choose them unless the user explicitly asks for the legacy release flow.
- When deploying a frozen source revision from an isolated archive, run the committed deploy orchestrator from that same clean revision. A different checkout branch can overlay deploy code whose helper files are absent from the release snapshot. Keep shared dirty work out of both source and orchestrator inputs.
- Managed desktop rollout is host-centric:
  - target a managed Tailscale host, not a VM runtime
  - upload the bundle to that host once
  - the host distributes it to all rollout-enabled guest VMs under that host
  - VM runtime details stay internal to the host deploy adapter
  - the physical host is transport/orchestration only; the Aglit app must run inside the managed guest VM, not on the physical host
  - managed guests may use a fresh OS install followed by the existing bootstrap and full managed app deploy. Prepare the guest login and management access first; browser/account sign-ins and OS permissions are first-run setup, not image dependencies. See `docs/agent-guidance/fresh-os-bootstrap.md`. Captured R2 images are optional recovery artifacts, not the default bootstrap path.
- Managed VM images and bootstrap:
  - `packages/pipeline-app/data/managed-vm-images.json` is the source of truth for managed demo VM image metadata; VM bytes live in the private R2 bucket managed by `@aglit-ai/host-app`, not in git and not in ad hoc host-to-host transfers
  - VM image tool paths may be relative: local artifact paths are repo/package relative as defined by the tool, and remote managed-host restore paths are host-home relative unless they start with `/` or `~`
  - if a VM setup, restore, migration, or image update needs new behavior, fix the existing `packages/host-app` tool or the existing bootstrap/deploy scripts; do not add one-off copy scripts, sparse-transfer helpers, or manual relay workflows
  - updating a captured VM image means stop/verify the source VM, run the relevant `pnpm --filter @aglit-ai/host-app run vm:stage:<os>` command, then `pnpm --filter @aglit-ai/host-app run vm:upload:<os>`; keep object keys and source metadata in `vm-images.json`
  - setting up a managed Mac host uses an installed macOS Tart guest and `pnpm run bootstrap:managed-mac -- --host-id <host>`, followed by a full managed app deploy. Before registration, use the bootstrap script's direct `--ssh-host/--vm-name --skip-app-install` mode. Use `@aglit-ai/host-app vm:restore:mac` only for an explicitly requested captured-image restore.
  - after restoring a Mac VM to a new host, verify `tart get <vmName> --format json`, guest boot, managed identity key/fingerprint, app health, and the stable device alias before moving the registry from the old host
  - never run two managed Mac VMs with the same `deviceId` identity at the same time; keep the old host serving until the new host is verified, then switch registry/rollout targeting deliberately
- Remote access identity is device-centric:
  - `deviceId` is the stable canonical identity for a remote desktop target
  - managed VM `deviceId` must be backed by the seeded managed-device keypair; do not treat an env-var-only device ID override as a complete identity setup
  - setup/deploy must copy the managed private key to the app's expected runtime location before launching the app:
    - Windows prod guest: `%APPDATA%\Aglit AI\app-rsa-key.pem` for the runtime user
    - macOS prod guest: `~/Library/Application Support/Aglit AI/app-rsa-key.pem` for the runtime user
  - the registry public key/fingerprint, local managed private key, and runtime app private key must all match; regenerate with `scripts/deploy/seed-managed-device-identities.mjs` and redeploy if they diverge
  - the public device alias endpoint is the stable external route for Anywhere Access; users and validation should use the alias route with `workspaceId` and `deviceId`, not the raw tunnel hostname
  - Cloudflare / quick-tunnel hostnames are internal transport targets behind the device alias endpoint; they are not identity, not a user-facing URL, and not durable
  - "stale tunnel" means the device alias still resolves to an old internal transport hostname that no longer reaches the desktop app; fix this by refreshing the device registration behind the alias, not by sending users to the raw tunnel
  - stale Cloudflare / quick-tunnel transport should auto-recover through the desktop runtime/watchdog and refreshed device registration; after a 530, 502, 503, 504, 524, 1003, DNS, or `tunnel_unreachable` response, wait at least 60 seconds before retesting the stable alias route
  - if the alias route is still stale after the recovery wait and one retry, debug why the device runtime/watchdog did not refresh registration; do not add route hacks, hardcode tunnel hostnames, or treat raw quick-tunnel URLs as durable deploy outputs
  - never key workspace routing, auth, ownership, device selection, or verification success off a specific tunnel hostname
  - always resolve the current internal transport through the latest registration for the requested `deviceId`, then expose it only through the stable device alias endpoint
  - if scoped/shared tunnel metadata disagrees with the current owner-device registration, prefer the device-id-based owner registration and refresh the stale scoped/shared metadata behind the alias
- macOS window enumeration defaults to JXA/CGWindowList. Use ScreenCaptureKit only for actual capture/stream.
- Never revert/undo a version bump in `packages/*/package.json`.
- Before an iOS release, reconcile local package/app.json/Info.plist/Xcode metadata with Apple's latest upload. Query `/v1/builds` with `filter[app]`, `sort=-uploadedDate`, and a bounded limit; `/apps/{appId}/builds` rejects `sort`, and sorting a limited unsorted relationship page locally cannot establish the latest build. Increase release metadata consistently before upload. Apple processing state `VALID` is upload evidence, not proof that the installed app works.
- Cross-platform shell builders must use platform-aware quoting; do not hardcode POSIX single-quote escaping for Windows.
- Windows setup/login command strings must be PowerShell-safe (`& "exe" "arg"` form when tokenized).
- For user-facing demos/validation, provide a viewable scenario session and auto-open when possible (`aglit-ai-dev://chats/<sessionId>?employeeId=<employeeId>&mode=voice`).
- Browser/custom web tools should run in background unless explicitly requested to focus.
- Concurrent browser tasks must each own a dedicated background tab in the existing authenticated
  browser profile, retain its returned `tabId`, and pass that `tabId` on every later action. Never
  navigate, type into, or reuse a tab owned by another agent/session; when ownership is uncertain,
  open a new background tab in the same profile rather than using the globally active tab.
- For app/custom tools, prefer reusing live streams generated by underlying `p1_*` tools when they are the right audit surface, but do not avoid APIs/MCPs/terminal execution just to force everything through one transport.
- For custom tools with browser or app surfaces, keep one primary visible proof surface per user-visible step. Avoid flickering between multiple live-stream identities unless the fallback itself is the thing being shown.
- macOS bootstrap/compatibility install is `/Applications/Aglit AI.app`; managed serving runtimes use immutable bundles under `/Applications/.aglit-deploys/generations/<generationId>/Aglit AI.app`. Check the authenticated supervisor active generation and its build-info, not the compatibility bundle. Managed candidate staging and retained rollback generations are expected; do not create independent installs under `~/Applications` or launch staged candidates by hand. Preserve Developer ID capture identity and existing TCC grants.
- Web-tool readiness: validate artifact readiness before download/submit; fail explicitly if uncertain.
- Web-tool auth: prefer email over display name when both exist.
- For browser/OAuth login flows on demo devices, do not wait for user input by default after submitting credentials or a provider prompt. Inspect the active browser tab to determine whether login, consent, account chooser, or OAuth completion is still pending; continue through visible prompts when credentials/permission are already provided, and only ask the user if a new credential, MFA, CAPTCHA, or unavailable external approval is required.
- Google/gcloud auth recovery: when a task encounters expired, revoked, missing, or invalid Google Cloud CLI credentials, use the existing terminal tool to run the appropriate `gcloud auth login` / application-default login flow and use the existing visible browser session to complete account selection and consent. Resume the same task automatically after auth succeeds; do not mark it failed or ask the user merely because reauthentication is required. Ask only when the flow requires a new credential, MFA, CAPTCHA, or an unavailable external approval. Never expose tokens or credentials in task output.
- Web-tool security: never return raw credentials/secrets.
- Tool soft-timeout policy applies to all tools (including `p1_custom`) except explicit `p1_system` wait/respond/input actions.
- Prod web-tool testing: call `get_schema` first since packaged prod may lag source.
- Prod chat reliability: `p1_chat send_message` may timeout at 30s while work continues; use direct `p1_custom invoke` for deterministic validation.
- Home-widget parity: desktop changes must be mirrored on web/mobile in the same change window (or hidden gracefully where unsupported).


## Release Smoke Checks

Report runtime rollout and old-generation cleanup separately. For fast Windows rollout,
authenticate the exact active generation and verify staged commit/build, both serving
endpoints and unchanged supervisor. A `409 generation_cleanup_incomplete` may be recovered
only for that exact generation after these checks; never recover arbitrary errors or an old
healthy alias. Preserve live providers and approval waits, record pending cleanup, and let
the ordinary reaper finish. Host restart-only recovery provisioning is follow-up maintenance
after a verified guest install. Neither deferred cleanup nor deferred recovery should trigger
a second deployment. Claim disk reclamation only with a complete cleanup receipt and actual
process/listener/directory evidence. See `docs/managed-generation-cleanup.md`.

Before publish:

- Fresh Pipeline mobile resource jobs install their own dependency closure and generate shared interfaces. TestFlight jobs require Xcode and CocoaPods and run `pod install --deployment` against the frozen lockfile before archive. Google Play jobs privately stage the existing operator configuration's `packages/mobile-app/android/app/release.keystore`, verify its bytes against admission, and require the existing signing passwords/alias; they must never generate a replacement upload key. Missing native tools, lockfile resolution or existing signer blocks that exact job before build/upload.

- Before an iOS candidate or archive build in an isolated worktree, run that worktree's shared-types `generate:interfaces` command and confirm every generated import in `packages/types/src/index.ts` exists. Metro imports public/runtime contracts and tool constants through this entrypoint; generating only public API types leaves runtime/tool contracts missing and can fail after an expensive native compile. Generate from the worktree's authoritative schemas rather than copying another checkout's generated output.
- Ensure GitHub release is published (not draft).
- mac updater artifacts must include:
  - `latest-mac.yml`
  - mac `.zip`
  - `.zip.blockmap`
- Verify Gemini CLI patch/runtime emulation path works.
- On macOS arm64, Kokoro must use bundled Swift/MLX helper (no Python/ONNX fallback).
- Local Faster-Whisper installation is retired. Speech uses Cartesia or an explicitly configured custom endpoint; do not require a bundled Whisper Python environment.
- Keep OAuth canary strict login checks enabled.

- Managed rollout archives one committed source revision (default checkout HEAD, or `AGLIT_DEPLOY_SOURCE_REVISION`). Deploy scripts, adapters, and support helpers must come from that revision together; launcher HEAD is separate provenance and must not override release tooling. Use a current release checkout to obtain the corrected deployment command. Dirty checkout files are excluded from the release archive.

## Public API CLI recovery

For an authorized Public API CLI fallback, verify the publisher's partial-operation
recovery path before its first provider write. The November 1 private-tunnel
cutover uploaded the gateway but timed out on verification; its CLI invocation
had no original Package CD attempt journal required by canonical reconciliation.
Preserve that pending receipt. Never switch build directories or replay uploads
to evade it. Reviewed CLI recovery now uses `reconcile-cli-production.cjs` in the
original frozen source, with native process/cwd quiescence under the publication
lease, original Git descriptors and exact provider/content/secret checks. Inspect
before apply; reconciliation never publishes. The November 1 local check rejected
a live source process and reconciled a copied real receipt without production
writes; the original production operation then reconciled successfully. Successful
signed private health is separate from four-Worker publication completion and
authenticated chat/mobile acceptance.

## Physical host pressure for managed VMs

Guest metrics do not report pressure on the physical host. When a VM is slow, compare physical RAM, VM allocations and actual swap-in/out rates on its registered host. On macOS, `vmmap -summary <VM-process-PID>` includes the VM physical footprint that ordinary `ps` RSS can understate. Preserve active work and viewers while diagnosing.

Measure the real development workload before reducing RAM. Full local dev, Chrome and large builds may require more than a small guest allocation; a blanket cap can move the bottleneck into the guest. Prefer moving heavy work to a host with sufficient headroom and stopping verified blocking unused resources through the shared employee recovery skill. Resize only in controlled maintenance after checkpointing, pausing affected work and verifying exact provider and deploy quiescence. Preserve the same VM identity, disks and profiles, then verify serving generation, tools, streams and original task progress.

- Apple identity migrations must include hidden package `.aglit/pipelines.yaml`
  metadata and workflow destinations, not just bundle IDs and uploader constants.
  Compile the changed definitions with the real Pipeline parser. A shared iOS/Mac
  App Store record requires platform filters on build and review discovery. Keep
  old IDs only for explicit historical purchase verification; never retire the
  shared record or treat an off-sale app as removed from the Apps view.

- Mac Store compilation runs directly on the original physical Mike when requested; a missing product VM disk is a native acceptance issue, not a build-host requirement. Keep product VM acceptance distinct from compilation/upload. The signed bootstrap producer supports the original physical Apple Silicon account and root-owned Apple Xcode or Command Line Tools, with unchanged queue/source/signature custody. Use its closed v2 input for the existing dedicated Developer ID keychain through the GUI-session runner.
- Verify Apple’s installed upload client before diagnosing Store credentials. Mike’s selected Command Line Tools omitted `altool`; the installed, Apple-signature-verified standalone client worked directly. Preserve native child/watchdog closure and duplicate-upload journals. Its package upload requires `--type macos` and the exact `--bundle-id`; a transport-only correction does not relabel or rebuild an already verified application payload.
- For an internal TestFlight group with automatic distribution (`hasAccessToAllBuilds`), wait for the exact processed build’s internal state and group membership after export compliance. An explicit group-add request can return422; do not recreate the group or expand its audience. Read back the existing automatic membership instead.

- Bundle-ID migrations must inspect escaped regular expressions as well as literal IDs. Mac TestFlight build 14 had the new signed bundle but retained the old ID in `isCustomerHostPackage`, rejecting startup before profile creation. Exercise that actual admission function against the installed plist and package marker, including wrong-identity and inherited-managed-environment rejection, then require a TestFlight cold launch. Apple validation and signing do not prove startup.
