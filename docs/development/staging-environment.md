# Stable device-local staging

`https://staging.aglit.ai` runs a built candidate from integrated `master`, with a separate Aglit (Staging) mobile identity (`ai.aglit.mobile.staging`). Dev continues to run HMR/Metro; `aglit.app` remains available during migration. Staging does not start Vite, Metro, a source watcher or a Cloudflare resource.

## Manual bootstrap before production gating

The separate [Staging bootstrap package](../../packages/staging-environment/README.md) provides the initial Dependencies → Build → Deploy staging → Verify readiness path through the normal controller. It has `selfUpdate: false` and no production command, so no global production gate needs to be changed to bring up the first staging candidate. Normal native account/device pairing, runner qualification and explicit New build admission still apply. It cannot run until those boundaries are ready. Readiness leaves the candidate lease held for real acceptance and does not activate the production gate.

## Pipeline progression

The proposed Public API gate runs Build → Staging deployment → source/health check → real staging account/device acceptance → close candidate lease → Production. `deploy:staging` no longer aliases the production Cloudflare deploy command. The gate definition is a separate activation change after staging is provisioned; the additive environment implementation alone does not insert a blocking production stage. Existing production commands, explicit holds and release ownership remain authoritative.

The staging preparation command verifies clean, integrated source using the existing release-source guard, takes the compiled Public API and notification-capability candidates from the preceding Build stage and builds a separate production-mode renderer with the staging API origin. The complete worker-build command records the clean integrated source and compiled worker hashes in device-local `worker-build.json`; staging preparation requires that receipt to match both the admitted source and actual files. Its artifact manifest records the exact source SHA and hashes every distributed file. Production assets are preserved. Generated artifacts use fixed folders under `~/.aglit-ai/pipelines/public-api-staging`.

Only the verified original staging host runs the API. Other Pipeline runners upload the compiled candidate over their existing authorized SSH connection. Builds do not run on each staging device. Initial host support is macOS launchd; API and Miniflare listeners bind to loopback. The notification-capability worker runs as a second in-process service bound to `NOTIFICATION_CAPABILITIES`, with the same staged identity and verified private routing and no public sidecar listener. The existing TLS gateway/Tailscale Serve on Agle (`TAILNET_IP`) provides private HTTPS. Restricted Tailscale DNS routes for dev/staging resolve through the verified original Windows controller at `TAILNET_IP:53`; see [private environment DNS](private-environment-dns.md). No public development/staging IP records, Funnel, public device endpoint or Cloudflare Tunnel are created. Certificate DNS-01 TXT challenges are temporary public validation records; the private certificate advertises only `aglit.ai` and `*.aglit.ai`, not environment labels.

A device-local transfer lock serializes uploads; a candidate lease remains held through acceptance so another build cannot replace the candidate under its tests. Interrupted or failed acceptance preserves the lease and blocks promotion. Inspect the exact recorded source and original Pipeline outcome before recovering that lease; never delete another active run's lock. Successful source-bound acceptance closes only its own lease.

## Private host provisioning

On the chosen original host, create owner-only `~/.aglit-ai/staging` (0700). Keep all credentials and state outside source and artifact directories. Its owner-only (0600) `host.json` contains:

```json
{"version":1,"hardwareUuid":"<verified original IOPlatformUUID>","port":58987,"dependencyRoot":"<existing qualified Node dependency root>"}
```

`dependencyRoot` must supply the existing pinned `miniflare` and `ws` dependencies. Installation checks the actual original physical-host UUID before activation. The supervised service is `ai.aglit.staging.api`; keys and storage remain in the stable state directory across artifact replacements. The two artifact slots are replaced only when inactive. The current original host must be measured for memory/disk capacity and reservations before admission; a build definition alone is not capacity approval.

The separate owner-only `environment.json` supplies staging credentials and provider settings. Required keys are `GOOGLE_LOGIN_CLIENT_ID`, `GOOGLE_LOGIN_CLIENT_SECRET`, `GOOGLE_LOGIN_IOS_CLIENT_ID`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `APPLE_CLIENT_ID`, `APPLE_BUNDLE_ID`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` and `STRIPE_WEB_PRO_PRICE_ID`. Apple bundle must be `ai.aglit.mobile.staging`, and Stripe must use an `sk_test_` or `rk_test_` sandbox key; live keys are rejected. Add the registered Android client ID and other enabled providers' own settings, real email sender configuration, Apple signing configuration and verified Tailscale routes as needed. Missing providers are unavailable, never silently redirected to production. Never copy production credential files or storage into staging.

The launcher fixes hosted deployment policy, `ENVIRONMENT=staging`, the canonical origin, private device transport and disabled Datadog diagnostics. It generates separate persistent RSA/session/email keys on the original host and rejects supplied replacements. Cloudflare credentials are rejected. All KV/R2/Durable Object persistence stays on that host under `storage/`.

`AGLIT_DEV_TAILSCALE_ORIGINS` maps only explicitly enrolled staging device IDs to their verified tailnet-only `https://<host>.<tailnet>.ts.net` Serve origins. The same HTTPS hostname restrictions used by Dev apply; numeric CGNAT addresses are not accepted as TLS identity. Staging rejects public device transport, and an unmapped device cannot fall back to a public route. Enrollment and application authorization/encryption remain required.

On each admitted Public API Pipeline execution device, owner-only `~/.aglit-ai/staging/target.json` contains the existing SSH target and original host Node executable:

```json
{"version":1,"mode":"ssh","sshTarget":"<existing-user>@<verified-tailnet-host>","nodeBinary":"<absolute existing Node executable>"}
```

When the deployment runner is the same original physical staging host, use `mode: "local"` with `hardwareUuid` and `nodeBinary` instead of `sshTarget`. Local mode rechecks the original hardware UUID and does not create SSH trust or credentials. Agle's prepared nonsecret host/target configuration selects this mode; the staging service and builds remain stopped until separately admitted.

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

`deploy:accept-staging` repeats source/health checks and closes that exact source-and-artifact candidate lease only after validating this receipt. Manual use is an acceptance/promotion action, not a substitute for the checks.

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

Renewal is **manual**, not automated. On original Agle, run the pinned `scripts/dev/issue-private-dev-certificate.cjs <existing acme-client 5.4.0 tooling directory> private` workflow with the existing private ACME account. Publish only that owned request's temporary public `_acme-challenge.aglit.ai` TXT values, preserving unrelated records. Verify the returned certificate SANs, dates, private-key match and owner-only file permissions before an owned gateway reload; then remove only the request's temporary TXT values. Preserve the original account and private key material. No new DNS credential, access grant, recurring job or public environment IP record is implied by this renewal path.
