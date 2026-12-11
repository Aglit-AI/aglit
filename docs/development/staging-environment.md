# Stable device-local staging
> Readable guide: [Environments](../../.aglit/wiki/product/environments.md). This file remains the working note.


`https://staging.aglit.ai` runs a built candidate from integrated `master`, with a separate Aglit (Staging) mobile identity (`ai.aglit.mobile.staging`). Dev continues to run HMR/Metro; `aglit.app` remains available during migration. Staging does not start Vite, Metro, a source watcher or a Cloudflare resource.

## First staging deployment

Use the Public API Pipeline to build and deploy the first integrated staging candidate. The existing native account pairing, runner qualification and target provisioning apply.

## Daily use and production pool

Staging is the intended everyday environment. The desired production device pool contains only the two designated original installer canaries: Miki (Mac) and Joe (Windows). Production rollout must verify those exact device identities and existing canary acceptance before its separate gate is enabled. A source merge, package build or staging health check does not prove that rollout policy is active.

This setup does not unenroll existing devices, remove accounts or interrupt current profiles and tasks. Moving other daily-use devices to staging requires normal isolated profile enrollment and observed staging access; do not copy production identities, credentials or state. Keep the existing production pipeline gates and publication owners until the explicitly reviewed canary-only activation is ready.

## Pipeline progression

The Public API Build feeds Staging and a separate Production stage. Production starts disabled and requires explicit approval. Staging calls the shared `aglit server deploy staging` command from the frozen Pipeline checkout. The Pipeline prints the managed host and private Tailscale plan, authorizes the unattended apply, and invokes the existing prepared-artifact installer. It verifies source, the running storage engine and health, then runs browser account and device acceptance and closes the staging candidate lease. The integrated staging deployment serves the website and Console and installs the TLS ingress from the same audited server package. It validates the existing TLS configuration before switching the launchd service and checks the candidate through HTTPS before recording installation. `deploy:staging` no longer aliases the production Cloudflare deploy command.

The staging preparation command verifies clean, integrated source using the existing release-source guard, then builds the actual `@aglit-ai/server` qualification package with its isolated public-source build, exact package allowlist and credential/privacy audit. It separately builds a production-mode trusted renderer with the staging API origin. Version-2 artifact metadata binds the exact source, audited server archive, renderer and wrapper hashes. The original worker-build receipt remains available for Public API builds, but does not substitute for server package provenance. Production assets are preserved. Generated artifacts use fixed folders under `~/.aglit-ai/pipelines/public-api-staging`.

Milly (`TAILNET_IP`) runs the staging API and its private HTTPS gateway. Other Pipeline runners upload the compiled candidate over the device connection selected in their Staging target configuration. The API, storage engine and TLS listeners bind to loopback under macOS launchd. The notification-capability worker runs as a second in-process service bound to `NOTIFICATION_CAPABILITIES`, with the same staged identity and private routing. Milly's Tailscale Serve forwards tailnet TCP 443 to the staging-only TLS listener. Brian runs the shared Dev public API, store and web surfaces. Agle hosts canonical source, local Dev web, TLS and phone Metro. The private DNS resolver on Eglit serves both zones with distinct addresses. See [private environment DNS](private-environment-dns.md).

A device-local transfer lock serializes uploads; the installed candidate holds a lease that the next Staging deploy archives (to `closed-candidates/`) and replaces. Pipeline workflows never hold Staging. Each transfer uploads into its own directory. Before acquiring a new lock, the next deployment on the original runner archives a failed transfer when both endpoints confirm that it exited before slot writes, or when the original failed producer and receiver fence confirm its installer cannot start. Any delayed upload still targets its original directory. A new run can also archive the previous candidate lease when the original runner confirms a terminal readiness or acceptance failure for the exact installed artifact. If a newer revision superseded the run before either check started, the original controller must confirm the old run closed and both checks were skipped before admission. The failure records and active release stay in place during recovery. A run with missing receipts or unconfirmed closure keeps its lock. Successful source-bound acceptance closes its own lease.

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

New installations and the live Staging deployment use OpenOrange 1.0.3. Existing legacy stores require an explicit offline migration before startup. The installation receipt
binds the selected engine to the candidate. The revision endpoint reports that
engine after readiness succeeds.

The one-time Miniflare capture and cutover tools are archived at commit
`c041c71ee952cef1ced093581d6f2a641a8054d5` under `scripts/staging/`.
Use that revision with the original private snapshot and migration receipts
for historical recovery. The running deployment uses its persistent OpenOrange
engine. Keep the frozen backup outside that engine directory.

Probe the exact OpenOrange candidate directly before reopening ingress, then
verify the live revision and an authenticated read and write. The legacy copy
can serve as a rollback only while no writes have been accepted by OpenOrange;
a later rollback needs those writes reconciled first.

### Multiple OpenOrange clients with one device-hosted store

Security is mandatory, not a deployment option. Shared clients require
authenticated HTTPS with certificate verification. Readiness first confirms that
an anonymous request is rejected, then checks that the configured credential works.
The CLI rejects an inherited `NODE_TLS_REJECT_UNAUTHORIZED=0`; gateway health probes, HTTP forwarding and
WebSocket connections explicitly verify their upstream certificates. Do not add
an insecure transport or certificate-bypass setting.

The private engine configuration below is an interim operator provisioning
interface. The intended CLI setup must generate, protect and provision engine
credentials through an authenticated device-joining flow; users should configure
topology without choosing security controls or handling tokens. That managed
credential lifecycle is not implemented yet. Transport encryption and protected
secret files do not establish whole-database end-to-end encryption; verify and
document which data is encrypted before reaching storage and which metadata the
API must read before claiming the security acceptance complete.

The Public API Staging pipeline deploys to the configured targets. A single client keeps its configured engine. Multiple clients require shared OpenOrange. Use `--shared-open-orange` to require that engine on a single client after migration. The engine runs on one
original storage device; each API device runs `orange serve` against that same
engine over private HTTPS. No cloud service or shared filesystem is required.
The engine's persistent disk and backups remain on its original device. Losing
that device interrupts all clients; this is shared storage, not storage failover.
Provision the Rivet Engine and its private HTTPS route before enabling this
recipe. An `orange dev` engine is not a provisioned multi-device deployment.

Milly's private-route supervisor retries certificate acquisition and route admission with backoff.
It keeps the local storage engine running across a route disconnect. Each new route must pass
the anonymous rejection and authenticated read checks before it reports ready.

On December 10, 2026, the original Rivet 3.1.1 engine answered its own health check while every
worker registration timed out in `pegboard.index.upsert-active-envoy`. Milly recovered with Rivet
3.1.3 on its existing store. The host used a 30-second storage command timeout and alarm callback
and operation limits of one. For this failure, verify that the staging API is healthy and open
a saved remote chat. Before changing the engine binary, retain a consistent stopped copy of
the log and objects together and verify the installed worker against an isolated copy.

Each original API device needs owner-only `~/.aglit-ai/staging/open-orange.json`:

```json
{"version":1,"endpoint":"https://<verified-storage-device>.tailnet.ts.net","namespace":"aglit-staging","tokenFile":"<absolute-original-private-token-file>"}
```

An optional `pool` selects the existing engine pool. The token file must be a
regular, owner-only file containing the existing engine token. The supervisor
passes only these explicit engine settings to the installed server; credentials
stay outside source, artifacts, command arguments and deployment receipts.
The receipt binds the public engine configuration, so changing the selected
engine requires a new source-bound installation rather than an unnoticed restart.
Keep the shared installation identity and provider settings preprovisioned on
all API devices. The deployment verifies identical engine and installation-key
fingerprints; it never creates or transfers keys, credentials or account state.
An existing Miniflare or local OpenOrange store must complete its offline migration
first. Legacy path-dependent OpenOrange Worker identities are rejected; deployment
never deletes or rewrites them to select a new store silently.

The runner's existing `target.json` still selects the primary API device. Add a
`clients` array of further, already authorized target descriptors using the same
`version`, `mode`, `deviceId`/`sshTarget` and `nodeBinary` fields as the primary.
At most eight clients are admitted. Every client must be an existing macOS
Staging host with its own original hardware receipt, private configuration,
TLS ingress and prepared installation identity. Eglit can own source work, but
its Windows runtime is not admitted by this macOS installer.

Before building or activating any client, deployment preflights the entire list
and requires one shared engine and installation identity. It builds one
candidate and installs those exact bytes on each device serially through its
existing custody and rollback path. A later client failure preserves completed
clients and the failing client's original evidence; the rollout is not atomic.
Existing DNS/ingress must route the canonical Staging origin to the admitted API
clients. Deployment does not create routes, alter authentication or enable a
Production gate. Verify authenticated reads and writes through two actual API
clients before claiming multi-device acceptance.

Before building or deploying, run `node scripts/staging/deploy.cjs --check --shared-open-orange`
on the original runner. This is a read-only provisioning preflight; it does not start
a build or install. A passing preflight does not replace authenticated cross-client
reads/writes, authorization checks or storage-host recovery validation.

#### Routing around an API client restart

Shared storage alone does not route around an unavailable API client. The packaged
Staging ingress supports an optional absolute `upstreamsFile` in its existing
version-4 private gateway configuration. This owner-only file contains two to
eight explicitly provisioned clients:

```json
{"version":1,"clients":[{"id":"primary","origin":"http://127.0.0.1:58987","enabled":true},{"id":"secondary","origin":"https://<verified-device>.<tailnet>.ts.net:8443","enabled":true}]}
```

Remote origins require verified Tailscale HTTPS; HTTP is restricted to explicit
loopback ports. Keep this configuration outside source and replace it atomically.
The ingress refreshes it and probes each client's health and Staging revision
every two seconds. Only healthy OpenOrange clients receive traffic. A missing,
invalid or unavailable pool fails closed; it never falls back to a separate local
database. The existing single-client configuration is preserved when this field
is absent.

For rolling deployment, give each target a unique `upstreamId` matching this
pool. The primary target also needs `gateway: {"cli":"<absolute-retained-server-cli>",
"configFile":"<absolute-private-gateway-config>"}`. Keep that gateway package in a
separate retained installation outside the API's `server-install-a/b` slots.

The runner requests `ingress --config <file> --drain-client <id>` on the original
gateway device before restarting each API client. A different healthy OpenOrange
client must be available. The running gateway stops admission to the selected
client, waits for its finite requests to finish, closes its SSE/WebSocket streams
for reconnect, and writes an owner-bound private acknowledgment. Only then does
the runner install with `--api-only`, preserving the shared gateway process. After
local candidate readiness and custody completion, the runner invokes
`--resume-client <id> --drain-token <acknowledgment>`. A timeout or failed install
retains the drain for inspection; do not restart or automatically replay it.
The same owner-bound resume command can release an inspected interrupted drain.

Interrupted mutations are never replayed. Do not claim uninterrupted streams,
storage failover or zero failed requests after an unexpected process crash. This
rolling path updates an already provisioned fleet; it does not bootstrap a shared
engine or import a live legacy store. Do not enable this pool on live Staging until
both clients use the verified final shared dataset and the same installation
identity. Source and compilation checks alone are not fleet acceptance.

### Shared-engine migration acceptance

Recover older snapshot formats with the versioned tools referenced above. A missing
`open-orange.json` on a provisioned installation requires investigating its configuration
and storage ownership before starting the server.

Before scheduling activation, qualify an offline migration against a consistent
copy on the original storage owner. Keep credentials and installation identity
on that owner; do not copy production accounts or private keys to another device.
The migration needs an explicit inventory and mapping for KV keys and expiry,
R2 object bytes and metadata, and Durable Object identities and persistent state.
Record unsupported records as blockers rather than silently dropping them. A
file copy between these engine directories is not an import.

Qualification must demonstrate equivalent logical records and object hashes,
preserved installation identity and encrypted envelope bytes, and compatible
Durable Object behavior. Verify that two separately running API clients observe
the same authenticated writes, reject unauthorized access, and reconnect after a
storage-service restart. Keep the engine token out of command output and process
arguments. Include the notification Worker and its actor identities in these
checks; an API health response alone does not establish consistency.

Keep the original store and its matching release recoverable until acceptance.
For cutover, define the write-freeze window, final consistent import, acceptance
checks and original-owner rollback procedure before stopping the live service.
The packaged Staging installer configures the existing ingress to honor an
owner-only maintenance marker in the original Staging state directory. Routine
installs refuse an active marker. While it is set, new requests wait up to 30 seconds
for it to clear and then receive 503; this pauses the ingress only, and the cutover
must also stop or account for all other writers, including local services, and
keep the fence in place until the promoted or restored release is verified.
After writes begin on the shared engine, rolling back just the application slot
can lose or diverge data; rollback must account for those writes. Do not activate
the shared-required recipe until this migration and the engine's private HTTPS
configuration are ready. Provisioning, stopping the live service and cutover
remain separate operator actions; these source changes do not perform them.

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

## Commands

From an admitted clean source with completed Public API Build, `pnpm --dir packages/public-api run deploy:staging` prepares and deploys the candidate. It fails before building if the target is not provisioned; a previous candidate lease is archived and replaced. The existing heavy-build lease bounds candidate preparation. The target's own launchd session supervises `current/runtime.cjs`; this service reads compiled files once and does not follow source changes.

The Staging stage runs no verification or acceptance workflows; builds and deploys are plain commands (verification steps were removed on 2026-11-19). Checks will return as a separate test command, not as a deploy gate. The next Staging deploy replaces the previous candidate regardless of how its run ended.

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

## Blue/green release slots (since November 24, 2026)

A Staging deploy never restarts the API that is serving. Each release runs in one of three slots,
`a`, `b` and `c`. A slot has its own release (`releases/<s>`), installation (`server-install-<s>`),
server state (`server-slots/<s>`, with byte-identical installation keys) and launchd job
`ai.aglit.staging.api.<s>`. Its loopback ports are `a` 58977/58978, `b` 58967/58968 and `c` 58957/58958.
The TLS gateway admits new requests and upgrades to the slots enabled in
`~/.aglit-ai/staging/upstreams.json`. It reports the pool file it applied in `upstreams.json.state`,
with per-slot health, open requests and streams. `127.0.0.1:58987` stays the stable local front,
held by the admitted slot (Stripe test listener, deploy checks).

1. The candidate slot starts beside the serving one and must pass its revision and `/health` checks.
2. The pool admits both slots. Once the gateway reports the candidate healthy, the pool admits the
   candidate alone. The installer then checks the TLS revision, flips `current` and closes custody.
3. The old slot leaves admission and gets a `server-slots/<s>/draining` marker. It keeps every
   request, SSE stream and WebSocket (desktop signaling, device data channel) until the peer
   closes it. Then it exits with status 0, which launchd does not restart, after being idle for 5 s.
   It also exits after 12 hours, however busy.
4. The next deploy takes a slot that is not running. If none is free, it retires the slot that has
   drained longest. With three slots, a stream survives at least two deploys.

Any failure before the switch restores the pool, unloads the candidate and leaves the serving slot
untouched. The candidate lease records its `slot`, so failed-transfer recovery verifies that this slot
is unloaded and that the prior revision still serves publicly.

Device routing does not depend on the slot. Staging reaches devices directly over Tailscale, using origins
registered in KV. KV, R2 and Durable Objects live on the shared OpenOrange engine, and every slot is a
runner in the same pool. A request admitted to any slot reaches every device. A long-lived connection
stays on the slot it entered until it closes. When a slot stops, Rivet moves the actors it hosted to
the remaining runner. Only ingress code changes (a new content-addressed `cli-*.cjs`) restart the
gateway, and that restart still closes the connections the gateway holds.

The first blue/green deploy migrates from the single `ai.aglit.staging.api` service. The gateway adopts
the pool with one restart, then the single service is retired. The runtime again reclaims a stale
`server.lock` whose owner no longer runs.

Console tabs keep working across many deploys. Each install copies every installed release's
content-hashed chunks (`assets/assets/<hash>.js|css`) into the owner-only
`~/.aglit-ai/staging/asset-archive/`, recording each name's sha256 in `index.json`. A name is never
rewritten with different bytes. A front serves an old chunk from another slot first, then from the archive,
and checks the sha256 every time. Install prunes entries that no release has carried for 7 days.

## November 23, 2026 API continuity incident

Two independent mechanisms contributed to Staging failures. Unrelated source
changes repeatedly restarted the single API client: an observed Host-only change
drained 35 requests and left a 5.697-second readiness gap. Separately, the
OpenOrange worker on Node 24.15.0 spent all 1,668 sampled main-thread stacks in
`FinalizationRegistry` cleanup through `Set.forEach` and `WeakRef.deref`.
The deployed request wrappers combined per-request signals with a long-lived
disposal signal using `AbortSignal.any`. The corresponding upstream cleanup
scans dependent signals in Node 24.15; the qualified Node 24.22.3 implementation
deletes the exact dependent reference instead.

The normal Public API installer now compares complete verified artifact outputs
before restarting a client. Only the literal source-revision bytes in the closed
website release record may differ; config, process identity, topology, health and
native custody must also match. A real later candidate retained the prior serving
revision across 607 verified files with both API and TLS PIDs unchanged. Its
receipt explicitly recorded candidate versus retained source and `installed:false`.
See [output equivalence](../../scripts/staging/output-equivalence.md); a retained
release must never be reported as a newly installed source.

The original Agle publisher selected an independently verified official Node
24.22.3 archive, checksum and Apple signature for the Milly API target, retaining
the prior binary for rollback. Only its private target's `nodeBinary` changed. Staging preflight,
direct installation and OpenOrange startup now require the qualified Node 24 LTS
line with minor version at least 16; other major lines are not implicitly allowed.

The first guarded adoption exposed a launchd mismatch: rewriting a plist and
`kickstart -k` did not replace the already loaded program arguments. The canonical
installer now captures the actual loaded API registration, performs
bootout/confirmed owned-process closure/bootstrap, and allows 25 seconds against
the job's 15-second exit timeout. Rollback restores the actual prior arguments
and verifies the prior API plus both TLS authorities against the exact original
source, artifact and server-runtime identity. Unconfirmed restoration preserves
the custody lease. Disk plist bytes alone are not proof of the loaded executable.

The normal deployment of `74e41290` completed Staging at 13:51:44 UTC with Node
24.22.3 actually running. One finite live observer measured 136 old-runtime reads
with 10 two-second timeouts, then 445 fixed-runtime reads over 7 minutes 26 seconds
with **zero failures**, median 20 ms, p95 89 ms and maximum 1,515 ms. Eight
transition/unknown-runtime observations were excluded from those cohorts. Each
duration includes a revision read plus the health request. A new three-second OS
sample had no finalization-registry/`Set.forEach` cleanup stack; worker CPU remained
high with other database work, so this did not establish zero load or universal
latency guarantees. An actual saved web chat reopened and accepted one follow-up
with one persisted user/assistant pair, about seven seconds apart. API Production
then completed all four Worker publication receipts at 14:07 UTC.

These were bounded operational observations, not automated tests or fault
injection. Ordinary deployments with changed outputs can still restart a single
client; this incident did not qualify a zero-downtime multi-client cutover.
