# Mobile store workflow commands

`pnpm --filter @aglit-ai/mobile-app run verify:ios:review` and
`verify:android:review` verify the exact saved package artifact after production
submission. They read the private source-bound build and uploaded/submitted
checkpoint, rehash the artifact, and read the matching store version and native
build. Apple requires both version and build; Google matches authoritative
versionCode rather than its display release name. They do not create store edits,
upload, submit, cancel review, or change credentials.

Only a published matching candidate exits zero. Pending review, approval awaiting
publication, rejection, missing identity and unavailable store access exit nonzero;
the generic pipeline preserves that workflow as blocked. These commands can be
mapped to the configured `verify-production` stage using `stageScripts`. Existing
`status:asc` and `status:play` remain inventory tools, not release verification.
Google's release lifecycle API currently returns HTTP 403 with the existing
canonical credential; that is an unresolved observation boundary, not evidence
that the publisher is unauthorized. No account or scope change is implied.

The store APIs used here expose lifecycle state but do not expose the reviewer's
rejection message. A rejection includes the store console link and explicitly
reports that limitation; an operator can retain the exact console message through
the existing source-bound review-note flow. See Google's documented
[release summaries](https://developers.google.com/android-publisher/api-ref/rest/v3/applications.tracks.releases)
and Apple's [version build relationship](https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-build).

iOS production keeps the uploaded checkpoint and exact selected-build submission
check. Repeating it preserves `store-targets.json` and writes a new private,
exclusive `store-targets-<uuid>.json` outcome for the same version/build; an existing
receipt with another identity fails before either submission target runs. This
removes a receipt-name collision without treating an old outcome as new success.

The mobile build command prepares its own filtered frozen dependencies through
the shared `package-build-dependencies.cjs` helper, after the saved marketing
version preflight and before shared interface generation. It inherits the
existing heavy lease and resource guards; it does not put installation back in
the pipeline runner. Retained artifact continuation recipes remain available.

The default `deploy:production` and `deploy:verify-production` commands select the
unique private build receipt at the current admitted source, validate its saved
marketing version and artifact digest, and then run the existing platform's exact
upload/submission checkpoint checks. Host OS does not select a production store.
Two matching builds or no matching build require an explicit platform selector;
the existing platform aliases remain available. The generic pipeline can use the
ordinary production/verification script names without a `stageScripts` setting.
