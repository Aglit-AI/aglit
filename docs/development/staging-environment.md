# Stable device-local staging

`https://staging.aglit.ai` runs a built candidate from integrated `master`, with a separate Aglit (Staging) mobile identity (`ai.aglit.mobile.staging`). Dev continues to run HMR/Metro; `aglit.app` remains available during migration. Staging does not start Vite, Metro, a source watcher or a Cloudflare resource.

## First staging deployment

Use the Public API Pipeline to build and deploy the first integrated staging candidate. The existing native account pairing, runner qualification and target provisioning apply.

## Daily use and production pool

Staging is the intended everyday environment. The desired production device pool contains only the two designated original installer canaries: Miki (Mac) and Joe (Windows). Production rollout must verify those exact device identities and existing canary acceptance before its separate gate is enabled. A source merge, package build or staging health check does not prove that rollout policy is active.

This setup does not unenroll existing devices, remove accounts or interrupt current profiles and tasks. Moving other daily-use devices to staging requires normal isolated profile enrollment and observed staging access; do not copy production identities, credentials or state. Keep the existing production pipeline gates and publication owners until the explicitly reviewed canary-only activation is ready.

## Pipeline progression

The Public API Build feeds Staging and a separate Production stage. Production starts disabled and requires explicit approval. Staging calls the shared `aglit server deploy staging` command from the frozen Pipeline checkout. The Pipeline prints the managed host and private Tailscale plan, authorizes the unattended apply, and invokes the existing prepared-artifact installer. It verifies source, the running OpenOrange runtime and health, then runs browser account and device acceptance and closes the staging candidate lease. The integrated staging deployment serves the website and Console and installs the TLS ingress from the same audited server package. It validates the existing TLS configuration before switching the launchd service and checks the candidate through HTTPS before recording installation. `deploy:staging` no longer aliases the production Cloudflare deploy command.

The staging preparation command verifies clean, integrated source using the existing release-source guard, then builds the actual `@aglit-ai/server` qualification package with its isolated public-source build, exact package allowlist and credential/privacy audit. It separately builds a production-mode trusted renderer with the staging API origin. Version-2 artifact metadata binds the exact source, audited server archive, renderer and wrapper hashes. The original worker-build receipt remains available for Public API builds, but does not substitute for server package provenance. Production assets are preserved. Generated artifacts use fixed folders under `~/.aglit-ai/pipelines/public-api-staging`.

Milly (`TAILNET_IP`) runs the staging API and its private HTTPS gateway. Other Pipeline runners upload the compiled candidate over the device connection selected in their Staging target configuration. The API, OpenOrange engine and TLS listeners bind to loopback under macOS launchd. The notification-capability worker runs as a second in-process service bound to `NOTIFICATION_CAPABILITIES`, with the same staged identity and private routing. Milly's Tailscale Serve forwards tailnet TCP 443 to the staging-only TLS listener. Agle runs Dev and its phone Metro service. The private DNS resolver on Eglit serves both zones with distinct addresses. See [private environment DNS](private-environment-dns.md).

A device-local transfer lock serializes uploads; a candidate lease remains held through acceptance so another build cannot replace the candidate under its tests. Each transfer uploads into its own directory. Before acquiring a new lock, the next deployment on the original runner archives a failed transfer when both endpoints confirm that it exited before slot writes, or when the original failed producer and receiver fence confirm its installer cannot start. Any delayed upload still targets its original directory. A new run can also archive the previous candidate lease when the original runner confirms a terminal readiness or acceptance failure for the exact installed artifact. If a newer revision superseded the run before either check started, the original controller must confirm the old run closed and both checks were skipped before admission. The failure records and active release stay in place during recovery. A run with missing receipts or unconfirmed closure keeps its lock. Successful source-bound acceptance closes its own lease.

## Named deployment profiles

The source-bound Public API Pipeline reads `~/.config/aglit/server/staging/.env`
and `~/.config/aglit/server/production/.env` on the runner. These profiles
identify existing deployments. Set `AGLIT_MANAGED_RELEASE=public-api` in both profiles. Provider credentials stay in their current stores.

| Setting | Staging | Production |
| --- | --- | --- |
| `AGLIT_TARGET` | `managed-release` | `cloudflare` |
| `AGLIT_INGRESS` | `private-tailscale` | `existing-https` |
| `AGLIT_APP_ORIGIN` | `https://staging.aglit.ai` | `https://console.aglit.ai` |
| `AGLIT_DEPLOYMENT` JSON | `connectionFile` selects `~/.aglit-ai/staging/target.json` | `routingConfigFile` selects `~/.aglit-ai/deployment/public-api/routing.json` |

Use an absolute path in each JSON field. Staging consumes the verified prepared
artifact and uses Milly's private gateway and host-local settings. Production
calls the existing four-Worker publisher with its normal approval, receipt, and
credential checks.

## Private host provisioning

On the chosen original host, create owner-only `~/.aglit-ai/staging` (0700). Keep all credentials and state outside source and artifact directories. Its owner-only (0600) `host.json` contains:

```json
{"version":1,"hardwareUuid":"<verified original IOPlatformUUID>","port":58987,"dependencyRoot":"<existing qualified Node dependency root>"}
```

Installation checks the actual original physical-host UUID before activation and normally installs the audited archive into the matching inactive server-install slot. The supervised service is `ai.aglit.staging.api`; the installed enterprise server creates and retains its own keys and storage under the separate private `server/` state directory. The thin wrapper loads no dependencies or credentials from the authored checkout. Existing host configuration may retain its legacy `dependencyRoot` field, which the new wrapper does not use. Measure original-host capacity and reservations before admission.

The installed server reads owner-only `serverconfig.json` and `auth.env`, outside the package and source. Configuration explicitly selects self-hosted staging, the built-in Google and Apple providers, distinct registered Google Login/Tools Web/iOS roles, and Stripe test billing. The four referenced `AUTH_*` bindings contain only the separate staging Google Web secrets and verified sandbox Stripe secret/webhook key. `server-build.json` selects the existing reviewed qualification PUBLIC authority and its fingerprint; it is not a license or publisher private key. No real production credentials, identities or storage are copied. The earlier hosted `environment.json` is retained as an operator registration receipt and is not loaded by the new runtime. Meta, X and email remain unavailable unless separately provisioned.

The actual server selects explicit self-hosted deployment policy, `ENVIRONMENT=staging`, the canonical origin, private device transport and disabled Datadog diagnostics. It generates separate persistent RSA/session keys on the original host. Only explicitly referenced `AUTH_*` secrets enter the server; no ambient Cloudflare credentials are loaded. OpenOrange keeps KV/R2/Durable Object persistence on Milly under the private `server/open-orange/` state directory.

### First OpenOrange deployment

New Staging candidates always start the installed server with OpenOrange 1.0.3.
The installer pins OpenOrange in the same private installation slot as the
audited server archive. The revision endpoint identifies the required runtime
after its health check succeeds.

The existing Miniflare installation has a different storage format. Deployment
stops before preparing or uploading a candidate if the target still has that
store. Preserve the original installation keys, state and rollback release.
Import and verify persisted state offline before attempting the first OpenOrange
deployment. The installer never deletes the old store or substitutes an empty
installation.

### Reinstall on the original host

Keep an owner-only recovery directory at `~/Library/Application Support/Aglit Staging Host Recovery` on the original host, outside the Desktop installation and the live staging tree. Its `snapshot/` holds a consistent stopped-service copy of staging, including the private host and provider configuration, server state, selected artifact slot, and corresponding installed server and receipt. Omit the `current` symlink from the snapshot. Store an owner-only `recovery.json` alongside it with `version: 1`, the original `hardwareUuid`, the selected `slot` (`a` or `b`), and `artifactSha256` (the selected manifest's SHA-256). Protect this copy like the live credentials and state.

`aglit-staging install` recognizes the recovery receipt on that Mac. If the live staging tree is absent, it validates and restores the snapshot, recreates the current link, restarts the existing staging LaunchAgent, and checks the served artifact and login document. The same CLI installed on ordinary staging devices has no host recovery receipt. Provision the snapshot and the original LaunchAgent before relying on reinstall recovery. A lost snapshot or revoked provider credential still requires authorized host and provider provisioning.

`AGLIT_DEV_TAILSCALE_ORIGINS` maps only explicitly enrolled staging device IDs to their verified tailnet-only `https://<host>.<tailnet>.ts.net` Serve origins. The same HTTPS hostname restrictions used by Dev apply; numeric CGNAT addresses are not accepted as TLS identity. Staging rejects public device transport, and an unmapped device cannot fall back to a public route. Enrollment and application authorization/encryption remain required.

On each admitted Public API Pipeline execution device, configure the original host's Node executable and an authenticated target in the owner-only `~/.aglit-ai/staging/target.json`. Use Aglit SSH with Milly's enrolled Staging device ID:

```json
{"version":1,"mode":"aglit-ssh","deviceId":"<Milly Staging device ID>","nodeBinary":"<absolute existing Node executable>"}
```

This mode uses the installed Staging CLI and streams the archive over the same authenticated transport used for the install command. Both devices need Anywhere Access and Personal enrollment under the same account. The registered private Staging route must work with a noninteractive CLI command before admitting deployments.

Existing deployments can use their configured OS SSH transport:

```json
{"version":1,"mode":"ssh","sshTarget":"<existing-user>@<verified-tailnet-host>","nodeBinary":"<absolute existing Node executable>"}
```

When the deployment runner is the same physical staging host, use `mode: "local"` with `hardwareUuid` and `nodeBinary` instead of `sshTarget`. Local mode rechecks the hardware UUID and uses the loopback TLS listener for verification. Agle's Pipeline deployment target uses SSH to `allen@aglit.ai`.

Milly supervises `ai.aglit.staging.api`, `ai.aglit.staging.tls-gateway`, and the test-only `ai.aglit.staging.stripe-listener` in its signed-in `aglit` session. The TLS LaunchAgent runs the audited server package's `aglit-server ingress` command. Its owner-only `~/.aglit-ai/development/private-dev-access/gateway.json` uses version 4, `tlsPort`, `stagingPort`, and the staging and Console certificate/key paths. Install renewed pairs on Milly before their expiry and verify both staging SNI names after reloading the gateway. The existing issuance job on Agle does not distribute renewed material to Milly.

Each admitted staging build runner also needs owner-only `~/.aglit-ai/staging/public-config.json`, containing only registered public identifiers:

```json
{"version":1,"origin":"https://staging.aglit.ai","googleLoginWebClientId":"<registered login Web ID>","googleToolsWebClientId":"<different registered tools Web ID>","appleClientId":"ai.aglit.signin.staging"}
```

The staging renderer compiles these exact login identifiers and callback scheme, without provider secrets or production fallback. The public registration descriptor is included in the artifact manifest, and the runtime refuses to serve a browser build whose Google/Apple identifiers differ from its private server settings.

Configure DNS/TLS and provider callback registrations before deployment. Google web origins/callbacks, native iOS/Android OAuth client identities, Apple Services ID return URLs, app IDs/extensions/app groups, distribution provisioning and the separate Store app all require their normal provider registration. No provider ID is invented by these scripts.

## Commands and acceptance

From an admitted clean source with completed Public API Build, `pnpm --dir packages/public-api run deploy:staging` prepares and deploys the candidate. It fails before building if the target is not provisioned or a candidate lease remains. The existing heavy-build lease bounds candidate preparation. The target's own launchd session supervises `current/runtime.cjs`; this service reads compiled files once and does not follow source changes.

`pnpm --dir packages/public-api run deploy:verify-staging` checks the real HTTPS revision, manifest hash, staging health and account-provider bootstrap. These checks establish reachability and provenance only. They do not prove successful Google/Apple login, model inference, streams, computer input, phone background behavior or a new installed staging app.

The preceding Pipeline acceptance workflow must exercise those real staging journeys on authorized staging accounts/devices and retain original screenshots/tool results and installed versions. Missing account/provider/phone ownership is Blocked. This Public API acceptance uses the real browser and enrolled staging computers. It does not require an unrelated Mobile binary installation; the separate Mobile Pipeline owns its native candidate acceptance. Include a real notification-capability journey through the local sidecar.

Only after every real case passes, the acceptance workflow writes owner-local `~/.aglit-ai/pipelines/public-api-staging/acceptance.json`:

```json
{
  "version": 1,
  "origin": "https://staging.aglit.ai",
  "sourceSha": "<exact admitted commit>",
  "artifactSha256": "<exact manifest digest from the revision endpoint>",
  "taskId": "<original acceptance workflow task ID>",
  "cases": [
    {"id":"google-login","status":"passed","evidence":["<absolute original evidence file>"]},
    {"id":"apple-login","status":"passed","evidence":["<absolute original evidence file>"]},
    {"id":"inventory","status":"passed","evidence":["<absolute original evidence file>"]},
    {"id":"stream-input","status":"passed","evidence":["<absolute original evidence file>"]},
    {"id":"chat","status":"passed","evidence":["<absolute original evidence file>"]},
    {"id":"reopen","status":"passed","evidence":["<absolute original evidence file>"]},
    {"id":"notification","status":"passed","evidence":["<absolute original evidence file>"]}
  ]
}
```

Keep original screenshots and tool logs on the execution device. The verifier requires all seven passing cases, original nonempty regular evidence files, original task ID, exact origin, current admitted commit and artifact digest. It rejects stale, missing or blocked receipts. This is an operator evidence gate, not cryptographic attestation of browser input; a readiness response cannot produce it.

`deploy:accept-staging` repeats source/health checks and closes that exact source-and-artifact candidate lease only after validating this receipt.

`/__aglit_staging_revision` exposes only the candidate commit and artifact digest; no accounts, credentials or device metadata. It is served only by the loopback staging service behind the private TLS gateway.

## Current limits

These scripts are not evidence of live deployment or completed provider registration. A target without its private staging settings fails closed. The compiled local notification-capability service is included in the manifest and service graph. Loading its real handler establishes only graph readiness; actual notification acceptance remains a separate required browser case. Source/build checks do not establish physical-device installation or store availability. Preserve production app identities, account sessions, other tasks, pending approvals and `aglit.app` throughout rollout.

## Initial staging computer pool

Start with **one** isolated native Desktop profile on the verified original Windows controller, not a fleet-wide installation. Its physical UUID is `89A8789A-A446-7914-AD3D-D843AE4E4089`, OS host `DESKTOP-M7SSBMQ`, user `shiki`, and current Tailscale identity is `eglit.tailnet.ts.net` (`Self.HostName` reports `iris`), address `TAILNET_IP`. Preserve these existing identities; the names are not permission to relabel the device. The November 6 capacity observation was 32 GiB physical RAM, about 5.4 GiB available and 365 GiB disk free. Recheck live headroom and reservations immediately before admission. No new VM or native build belongs on this profile.

1. After the API candidate and provider registrations are live, use the existing profile-aware native launcher with a fresh dedicated `Aglit AI (Staging)` profile, separate Electron state, SDK IPC and listener ports. Verify the installed launcher actually supports the isolated profile and selected staging account-server origin before starting it; unsupported adapter behavior blocks enrollment rather than reusing Dev/production data. Do not copy accounts, cookies, enrollment, private identity keys or the current Dev profile.
2. Sign into `https://staging.aglit.ai` through the actual staging app/account bootstrap, then perform normal device registration and the original owner's required Anywhere Access authorization. Read back the actual enrolled staging device ID and key/public origin. A fresh profile is not proof that registration or OS approval succeeded.
3. Preserve the existing Tailscale Serve route on `:8443` to `127.0.0.1:57318`. After checking ports, add only a distinct tailnet-only HTTPS Serve listener, proposed `https://eglit.tailnet.ts.net:9443`, targeting the new staging profile's verified loopback API listener (proposed `127.0.0.1:57918`). Confirm the exact TLS name and native health response. Do not repoint the existing Dev route or enable Funnel.
4. Add the **observed** enrolled device ID to staging's private `AGLIT_DEV_TAILSCALE_ORIGINS` map with that verified HTTPS origin. Register through the real native app and confirm its stage account inventory entry, advancing stream, harmless input, real chat reply and retained authentication. Keep the map empty and the gate blocked until these steps pass.

The separately signed Aglit (Staging) iPhone app can join this small pool after its own native installation/account acceptance; it does not require every managed computer to run three environments. Reserve and record actual serial input ownership before phone testing. Add further staging computers only when a concrete acceptance workload and measured capacity justify them.

## Private TLS renewal

The current private certificate is stored on original Agle under `~/.aglit-ai/development/private-dev-access/private/aglit.ai.{crt,key}` and expires **February 4, 2027 at 20:54:36 UTC**. Its only SANs are `aglit.ai` and `*.aglit.ai`; this covers `dev.aglit.ai` and `staging.aglit.ai`, not nested names. Metro intentionally remains on the existing `metro.aglit.app` transport during this migration.

The authorized owner-only daily renewal job uses the official Lego Cloudflare provider and the guarded wrapper described in [private wildcard renewal](private-wildcard-renewal.md). It currently exits as not due; a future DNS renewal and adoption/rollback remain unexercised. The original DNS01 issue helper remains a deliberate recovery path with the original account, exact wildcard SANs and owned TXT cleanup. No public environment IP record is created.

## Installed server and trusted renderer

The staging front end is a thin device-local static server and HTTP/WebSocket proxy, not a second Public API implementation. It supervises the audited, normally installed `@aglit-ai/server` CLI on loopback 58988 and serves the separately compiled trusted renderer on loopback 58987 behind the private TLS gateway. It does not import Miniflare, generate API identity keys, or rebuild source at runtime. The enterprise server owns its API, durable state, provider configuration, notification capability service, licensing behavior and private transport.

Each release uses fixed `releases/a` or `releases/b` and matching private `server-install-a` or `server-install-b`. Version-2 artifact metadata identifies the real server engine and explicitly marks the artifact qualification-only and unpublished. The owner-only installation receipt binds the exact source revision, artifact manifest and audited package archive. The wrapper verifies that binding and the installed package identity before starting its CLI. Server configuration, provider secrets and durable state live outside the artifact under the private staging state directory.

This qualification installation runs without an enterprise reporting-exempt license: successful login email, public origin and latest login time remain in the server's private local ledger for 90 days. No external collector is configured. The qualification public key is not designated as the production publisher authority, and these artifacts must not be published. Configuration disclosure and root review precede activation.

Only staged static renderer assets are served as files. API and upgraded connections pass to the installed server with the staging host preserved. The front overwrites forwarded host/protocol, binds only loopback, closes on owned server failure and stops only its supervised CLI on shutdown. The provenance endpoint reports source and artifact hashes, engine, qualification status, license mode and services without exposing private configuration. Actual authenticated API, UI and pipeline acceptance remain separate gates; a static HTTP200 is insufficient.
