# Desktop GitHub update migration

The speed-up task owns the preserved downloadable installer work. The former
installer task and its Mac/Windows agents are archived. Source is preserved at
`19b5cd6eb605e946f46bdf18448afb11deed49b9`; no rollout has been performed by this
takeover. The dedicated host package is `packages/host-app` (`@aglit-ai/host-app`).

## Release boundaries

| Change | Delivery path | Signing and installation |
| --- | --- | --- |
| Compatible compiled UI/API/provider code | Signed minified GitHub runtime candidate | Verify the enrolled release key and exact native baseline; stage, prove readiness, promote |
| Guest supervisor, native dependency, worker ABI or trust change | New guest native baseline | Native build/signing and the existing qualified installer path |
| Host setup, VM engine, entitlement or host trust change | New host app | Normal host signing/notarization and installer update |

No customer device builds source, runs pnpm, or starts a development watcher.
Guest supervisors pull compiled files from the enrolled public GitHub repository.
There are no source maps and no requirement for expensive additional obfuscation.
Changing dependency locks or immutable controller bytes deliberately prevents
the code-only path. A representative API change must demonstrate unchanged
controller bytes; eligibility is not a promise that every API edit qualifies.

The model proxy server, GLM fallback and Codex response sanitizer are known
guest-worker implementation leaves. They may reach final runtime compatibility
checking without forcing a native build solely because they live in a sibling
package. Vaults, native contracts and other sibling-package changes remain
conservative. The final compiled baseline comparison is never skipped.

## Downloadable app acceptance first

1. Recover the exact native build/qualification receipts and settle any retained
   owned build lease. Preserve the original Mac and Windows builders and genuine
   artifact source revisions; do not relabel an earlier compiled baseline.
2. Finish each actual guest baseline, qualified portable Git, signed Mac helpers
   and host packaging. Mac notarization remains required for the host app.
   Windows fast Git updates remain disabled until runtime ACL/reparse/held-handle
   custody is qualified; build-tool custody alone is insufficient.
3. On the original local test machine, complete a fresh download, installation,
   VM boot, provider/account setup and browser operation. The everyday interface
   is the existing Aglit UI over the authenticated local VM connection. Cached
   local UI/control works without cloud login or connectivity; remote providers,
   websites and fetching GitHub updates still require network access.
4. From that enrolled baseline, validate two real signed compiled candidates:
   a UI change and a representative API/provider change. Measure cold and warm
   fetches, real anonymous local readiness, activation, an ongoing conversation,
   restart/offline recovery and the previous verified rollback generation.

## Managed devices: migrate in place

Managed devices keep their existing VMs, physical hosts, device identities,
accounts, profiles, aliases and tunnels. They do not receive customer enrollment
receipts or the customer host UI. Milly remains on its original Milly physical
host and Miki remains on its original Miki physical host.

1. Produce a managed native baseline with qualified portable Git, the existing
   stable supervisor, the pinned public release key and an explicit managed feed.
   Keep managed/customer feeds and incompatible native-baseline cohorts separate.
2. Obtain the authorized canary scope and resolve the current registry. Install
   the managed baseline once through the existing shared-release installer inside
   the original guest, preserving the prior serving and rollback generations.
3. Verify unchanged identity and authorization, Console/tunnel access, advancing
   video and visible input, real model/tool response, persisted history and
   active-work continuity. Use the genuine managed readiness canary; anonymous
   customer readiness is not a replacement for managed authorization.
4. Apply a reviewed code-only candidate to that exact canary. Check the actual
   serving source and runtime endpoints, supervisor continuity and rollback.
   After those results pass, expand only to explicitly authorized cohorts, one
   platform at a time. Bulk rollout and production channel publication are
   separate authorized actions, never consequences of passing source checks.

The current Pipeline production switch remains disabled. Its downloadable-app
adapter shows **Not connected**; it must be connected to the reviewed signed
artifact path before public release. The runner must also be configured with a
real enrolled baseline/feed and its authorized publisher credentials. Ordinary
GitHub candidate staging is distinct from publishing the production feed.

## Timing and footprint proof

The design target is less than five minutes from a compatible committed change
to ready devices, with one-to-two-minute device activation after publication.
Those are targets, not measured results. Record separate compilation, signing,
GitHub staging/publication, poll delay (currently up to 30 seconds), fetch/verify,
startup/readiness and serving times. Measure typical changed bytes and actual
device filesystem allocation rather than estimating from archive sizes.

Automatic pulls obtain serving proof before Git cache repacking. Repacking uses
exclusive fetch custody and bounded cancellation/quota checks afterward. Keep
the native dependency closure shared, the current and previous verified code
generations, and generations still needed by genuine active jobs. Reclaim only
verified unused code through the existing retention path. Active jobs may drain
on earlier code; the target applies to new serving work, not forcibly replacing
every running job within two minutes.

Acceptance requires measured cold/warm updates, representative compatibility
coverage and recovery behavior on both platforms. First install, native changes,
permission setup and notarization are outside the routine code-update target.
