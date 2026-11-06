# Staging bootstrap

This manual-only Pipeline builds and deploys a clean integrated `master` candidate to the configured private staging host. It has no production command and never changes the Public API production progression gates. `selfUpdate: false` prevents automatic runs when the repository changes.

After normal account/device pairing and Pipeline controller qualification, refresh the registered repository's definitions, select **Staging bootstrap**, inspect its existing run and original runner custody, then explicitly request a New build for the observed integrated source. Keep existing repository holds and other runs intact. Use a capable authorized macOS runner and the existing heavy-build lease; do not create a replacement controller or mutate retained build sources.

The visible Dependencies stage uses the existing frozen filtered installer and dependency-install reuse proof. The package depends on Public API so normal frozen-source/dependency preparation includes its real workspace closure. Build invokes its existing `build:raw` command, including worker-build provenance. Deploy invokes the actual device-local `deploy:staging`; readiness verifies the exact HTTPS source/manifest and local service graph. The configured target and public-only OAuth descriptor must be present on the admitted runner, and private account/sandbox settings must remain on the original staging host.

A successful bootstrap means the candidate was built, deployed and reached readiness. It does **not** establish Google/Apple login, device enrollment, native app acceptance, streams, inference or notification delivery. The staging candidate lease stays held until the separate real acceptance workflow/receipt passes. Production gate activation remains a subsequent reviewed change after that acceptance; this package cannot promote production.

See [staging setup and acceptance](../../docs/development/staging-environment.md) for private configuration, evidence and lease recovery. Normal authentication and original native execution custody remain mandatory; this definition does not grant either.
