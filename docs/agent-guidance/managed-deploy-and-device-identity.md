- Desktop deployment default: the legacy desktop GitHub release flow is deprecated for day-to-day internal rollout. Use the managed rollout path first: `pnpm --filter @aglit-ai/desktop-app run deploy:managed` or `pnpm run deploy:desktop:managed`.
- For rapid internal managed-device iteration, prefer the fast managed path: `pnpm --filter @aglit-ai/desktop-app run deploy:managed:fast` or `pnpm run deploy:desktop:managed:fast`.
- For iterative canary deploys, target demo devices tagged `canary` (currently Milly) unless the user explicitly asks for a broader rollout. Use `--tags canary`; do not hardcode Agle.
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
- Managed desktop rollout is host-centric:
  - target a managed Tailscale host, not a VM runtime
  - upload the bundle to that host once
  - the host distributes it to all rollout-enabled guest VMs under that host
  - VM runtime details stay internal to the host deploy adapter
  - the physical host is transport/orchestration only; the Aglit app must run inside the managed guest VM, not on the physical host
  - managed macOS guests must come from the Aglit-captured Tart image/snapshot for the managed fleet; do not create, clone, or bootstrap a fresh public Tart/macOS base image because it will miss required apps, accounts, browser state, permissions, and managed runtime setup
- Managed VM images and bootstrap:
  - `packages/vms/vm-images.json` is the source of truth for managed demo VM image metadata; VM bytes live in the private R2 bucket managed by `@aglit-ai/vms`, not in git and not in ad hoc host-to-host transfers
  - VM image tool paths may be relative: local artifact paths are repo/package relative as defined by the tool, and remote managed-host restore paths are host-home relative unless they start with `/` or `~`
  - if a VM setup, restore, migration, or image update needs new behavior, fix the existing `packages/vms` tool or the existing bootstrap/deploy scripts; do not add one-off copy scripts, sparse-transfer helpers, or manual relay workflows
  - updating a captured VM image means stop/verify the source VM, run the relevant `pnpm --filter @aglit-ai/vms run stage:<os>` command, then `pnpm --filter @aglit-ai/vms run upload:<os>`; keep object keys and source metadata in `vm-images.json`
  - setting up a managed Mac host must restore the Aglit-captured Tart image through the `@aglit-ai/vms` workflow, for example `pnpm --filter @aglit-ai/vms run restore:mac -- --target-host <host> --target-path Projects/aglit-mac/tahoe-base --replace --bootstrap --via-r2`; after registry cutover, use `scripts/deploy/bootstrap-remote-mac-vm.sh --host-id <host> --skip-app-install` or the managed deploy path for app install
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
- Cross-platform shell builders must use platform-aware quoting; do not hardcode POSIX single-quote escaping for Windows.
- Windows setup/login command strings must be PowerShell-safe (`& "exe" "arg"` form when tokenized).
- For user-facing demos/validation, provide a viewable scenario session and auto-open when possible (`aglit-ai-dev://chats/<sessionId>?agentId=<agentId>&mode=voice`).
- Browser/custom web tools should run in background unless explicitly requested to focus.
- Concurrent browser tasks must each own a dedicated background tab in the existing authenticated
  browser profile, retain its returned `tabId`, and pass that `tabId` on every later action. Never
  navigate, type into, or reuse a tab owned by another agent/session; when ownership is uncertain,
  open a new background tab in the same profile rather than using the globally active tab.
- For app/custom tools, prefer reusing live streams generated by underlying `p1_*` tools when they are the right audit surface, but do not avoid APIs/MCPs/terminal execution just to force everything through one transport.
- For custom tools with browser or app surfaces, keep one primary visible proof surface per user-visible step. Avoid flickering between multiple live-stream identities unless the fallback itself is the thing being shown.
- Canonical production macOS install path is `/Applications/Aglit AI.app`. Do not deploy, run, or keep a second installed copy under `~/Applications` or a staged deploy directory on shared Macs; duplicate bundle paths break TCC predictability, especially for Screen Recording.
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

Before publish:

- Ensure GitHub release is published (not draft).
- mac updater artifacts must include:
  - `latest-mac.yml`
  - mac `.zip`
  - `.zip.blockmap`
- Verify Gemini CLI patch/runtime emulation path works.
- On macOS arm64, Kokoro must use bundled Swift/MLX helper (no Python/ONNX fallback).
- Validate bundled Whisper python env with `PYTHONHOME` set.
- Keep OAuth canary strict login checks enabled.
