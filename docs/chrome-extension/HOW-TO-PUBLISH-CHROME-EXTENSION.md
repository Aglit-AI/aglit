# Chrome Web Store publishing

Update the existing Aglit AI item only:

- Publisher: `7767c08c-ee13-44ac-b013-7a20d8f9511b`
- Item: `bbobmchijgohbkajmidhccpdgmdfinno`
- Public identity: `packages/chrome-extension/store-identity.json`
- Service account: `allen@aglit.ai`

Allen authorized unattended future extension deployments and automatic
publication immediately after Google approval on November 7, 2026. This
supersedes the earlier staged-publication policy for new extension submissions.
Google review remains required; never use `skipReview: true`.

## Shared runner setup

The release client reads the deploy secret `aglit-chrome-webstore-service-account`.
Follow the [encrypted deploy bundle procedure](../development/deploy-secrets.md)
to import the existing service-account JSON on the publisher and bind the bundle
on each authorized release runner. On Miki, run
`node scripts/deploy/chrome-webstore-release.cjs --status` to verify Store access.
The shared loader also discovers `~/aglit-ai-staging/Staging Deploy Credentials/aglit-chrome-webstore-service-account.json`. The existing private runner file remains supported when the named secret is absent.

## One-time runner credential setup

Use the existing service-account key from Apple Passwords, Aglit Labs:
`aglit-chrome-webstore-service-account — 1 of 2` and `— 2 of 2`.
Concatenate the password values in order and base64-decode privately. Use the
original runner's normal protected Passwords unlock flow and the documented
credential for that exact verified device. Preserve other sessions and approvals.
Never print, screenshot, commit, or place credentials in artifacts or shell arguments.

Pass the decoded JSON through stdin to:

```sh
node scripts/deploy/install-chrome-webstore-credential.cjs
```

The installer verifies a short-lived token and access to the pinned Store item
before retaining the existing key in the runner-private file
`~/.aglit-ai/pipelines/chrome-extension/credentials/service-account.json`.
The directory must be owned by the runner user with mode 0700; the file must be
owned by that user with mode 0600 and no links. It refuses to replace a credential.
This creates no Google key, service account, IAM role, publisher grant, or scope.
Apple Passwords remains the recovery copy. Clear task-owned clipboard contents
and remove temporary decoded-key files after bootstrap. Do not remove this
intentional private runner credential after each run.

Verify access without a Store write:

```sh
node scripts/deploy/chrome-webstore-release.cjs --status
```

## Automatic delivery

The registered package Pipeline invokes `submission:deploy` on its macOS runner.
The command prepares the admitted clean source, validates the ZIP manifest,
version, pinned public identity, inventory and hashes, reads Store status, and
uploads the exact package. It polls an asynchronous upload until SUCCEEDED and
submits with:

```json
{"publishType":"DEFAULT_PUBLISH","skipReview":false,"blockOnWarnings":true}
```

Google publishes after approval. No second manual publication stage or vault
interaction is required after credential setup. A pending review means submitted;
it does not mean published. Check the exact version in `fetchStatus` and retain
non-secret delivery receipts under the Pipeline cache `delivery/<version>.json`.

An occupied version requires a matching delivery receipt. Newer Store versions
supersede older candidates. Preserve another active review; do not cancel it or
overwrite its draft. A lost upload or submission response requires reconciliation
against the saved intent and actual Store state before a retry. Never edit the
admitted source or reuse a version for different bytes.

Routine package updates preserve the existing listing, screenshots, visibility,
and disclosures. Listing or permission/data-handling changes require their own
publisher-UI reconciliation before release. Preserve existing image placements
unless an artwork update was requested; save and reopen actual placements when
changing them. Browser content selected during tasks may be processed by the
configured runtime and AI providers; do not claim no user data or local-only
processing. The upstream browser code is Open Browser Use, under the MIT license in
`packages/chrome-extension/OPEN-BROWSER-USE-LICENSE`.

## Candidate-only inspection

`submission:prepare` prepares files without Store writes. The publishing helper
can also be invoked with the exact absolute `pipeline-candidate.json` path for an
authorized recovery; never select another run's newest artifact. Existing package
Pipeline gates and ownership apply. Compilation, packaging and Store review do
not establish adoption by the downloadable Desktop/Host release. Keep device
acceptance and actual published Store status distinct in reports.
