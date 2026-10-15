# Pipeline build performance TODO

- [ ] Scope Worker release dependencies to their actual web/Worker prerequisites instead of the desktop/native installer closure.
- [ ] Reuse unchanged package downloads across lockfile changes with a bounded persistent content-addressed store. Preserve frozen resolution; exact lockfile matching is appropriate for reusing a complete installed tree, but should not be required for reusing individual package downloads.
- [ ] Cache compiled outputs using their real source/dependency inputs without invalidating unrelated components on a workspace lockfile change.
- [ ] Measure cold and warm dependency installation, compilation, publication, and request-to-live time for Worker releases and desktop Git updates. Include a simple code change and report before/after timings with matching scopes and original Pipeline job evidence.
- [ ] Verify the historical claim of 3 reused packages and 1,000+ downloads against the original job log before treating those counts as measured evidence.

Source inspection confirmed that Pipeline public-worker releases enter the desktop deploy script. Its committed-source cold install includes desktop dependencies and uses a disposable pnpm store. Completed dependency trees are reused only for an exact lockfile match. This identifies a potential cold-install penalty; it does not measure current production performance.

Keep the release repository private and managed workspace/account data separate from runtime artifacts throughout this work.

Persistent build areas and centrally prepared dependency caching are implemented in `scripts/deploy/pipeline-build-lane.cjs`. Production adoption and matched before/after timing remain open; Worker dependency scoping and native iOS compiler cache behavior are separate follow-ups.
