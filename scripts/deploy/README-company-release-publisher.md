# Company Desktop release publisher

Public Desktop releases use `aglit-ai-release-publisher[bot]`, owned by the
`Aglit-AI` organization. Personal GitHub credentials may read reviewed source and
release state, but the admitted native writer uses a short-lived App installation
token for every create, edit and upload. There is no personal publishing fallback.
The public author and every asset uploader still pass the privacy checks.

On an authorized original deployer, run:

```sh
node scripts/dev/setup-github-release-publisher.cjs
```

Open the returned loopback URL in the existing authorized browser. A human creates
the private **Aglit AI Release Publisher** App for **Aglit-AI** and installs it using
**Only select repositories**: `desktop-app-release` and
`desktop-app-release-canary`. The manifest enables only Contents read/write and
automatic Metadata read. It disables webhooks, user OAuth and event subscriptions.
The company account must already have authority to create and install that App.

The one-time manifest exchange stores the private key directly in the existing
native deployer credential store as `github-release-publisher-app`. A pending
registration has `installationId: null` and cannot publish. The installation
callback verifies the organization, App identity, selected-repository installation,
closed permissions and access to both public release repositories before saving
the final installation ID. No PEM, token or manifest exchange code is printed.
The loopback setup server expires after 45 minutes. Re-running setup resumes a
stored registration; it does not create a second App.

Provision that same service credential only on the original authorized package
builders through the existing protected deployer-secret provisioning path. Do not
copy it into customer runtimes, release directories, inspector input, environment
files or receipts. Each publication token is limited to the single public Desktop
release repository being written, expires within an hour, and is refreshed before
later mutations as needed. App and installation ownership and permissions are
checked again when minting a token.

This identity adapter supplies GitHub authentication only. Native custody, exact
source bindings, Pipeline admission, signing, privacy inspection, canary checks and
Production holds remain authoritative. Setup does not publish a release.
