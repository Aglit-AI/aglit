# Computer Use application updates

The Mac and Windows Desktop and CLI pipelines publish Staging independently.
Each platform builds its Staging identity, verifies its runtime and publishes
the matching CLI before building the Production identity. Promotion still
requires manual approval and uses that separate retained Production package.
Production-only hotfixes continue to build their Production identity directly.

Staging clients download up to four independently verified runtime parts at
once when at least 3 GiB is available. Below 1 GiB or without a memory reading
they download one at a time. Each request still checks registry integrity.
This path uses the normal platform tags and requires no device allowlist.
The signed application command below is separate. Native supervisor changes
always require a full signed package.

The Mac Desktop pipeline signs and notarizes each native release. Its
Staging and Production builds enroll the reviewed Mac Desktop runtime verification
key. Existing installations need an enrolled native build before they can use
signed application updates. The updater stages compatible JavaScript outside
the native bundle and keeps its signature, notarization ticket and TCC identity
intact.

```mermaid
flowchart LR
  Source[Reviewed application source] --> Build[JavaScript-only runtime build]
  Build --> Sign[Existing Ed25519 release signature]
  Sign --> CLI[aglit update --application archive]
  CLI --> Native[Native SDK authentication and signature verification]
  Native --> Private[Private staged application]
  Private --> Restart[Idle restart of the same signed native app]
  Restart --> Accept[Loaded source and original account/device verified]
```

Run `pnpm --filter @aglit-ai/desktop-app build` on the Mac publisher. The command
checks the selected environment's installed baseline and builds a signed
application archive automatically when source eligibility and compiled native
compatibility pass. The command prints the archive path. For Staging, select
`AGLIT_DESKTOP_ENVIRONMENT=staging` as usual. A native change or an unavailable
baseline selects full packaging. Use `build --channel stable` when producing
a native installer explicitly.

To target a specific verified baseline, run the same build command with its
admitted
`Contents/Resources/app.asar.unpacked` directory and the protected signing key.
For a Staging baseline, set `AGLIT_DESKTOP_ENVIRONMENT=staging`. Use absolute
paths and a fresh work directory.

```sh
pnpm --filter @aglit-ai/desktop-app build --application \
  --baseline-root /absolute/path/to/native-baseline/Contents/Resources/app.asar.unpacked \
  --output /absolute/path/to/application.runtime.gz \
  --work-directory /absolute/path/to/runtime-build \
  --signing-key "$HOME/.aglit-ai/pipelines/operator-credentials/desktop-runtime-signing.pem"
```

The build checks committed source ancestry, the baseline key and exact controller
and publisher bytes. Verify the signed archive on an enrolled staging target
before promotion. The paired npm release route requires full native artifacts
for installation. In the combined Desktop and CLI Pipeline, each Mac variant logs
`mac-application-update-eligibility-v1` against the runner's matching installed
baseline. A candidate has passed source and native identity checks and still
requires the compiled controller and publisher comparison. The paired npm stages
consume a native ZIP for each variant.

Apply an already delivered, signed artifact with:

```sh
aglit update --application /absolute/path/application.runtime.gz --json
```

This explicit artifact path is separate from ordinary `aglit update` npm release
selection. It does not add an npm application feed or publish application code to
a public registry. Existing release privacy and publication gates still apply to
the artifact's delivery channel.

The CLI uses the existing authenticated private native SDK, stages the archive
under its original profile, and requests native verification. The native runtime
checks every file against the signed manifest and installed baseline. It defers
while provider or desktop-stream work is active and rechecks immediately before
quitting. After relaunch, the CLI requires a new process, the expected loaded
application source, and the original account, device, enabled state and provider
before acknowledging startup. An unacknowledged startup restores the previous
selection on the next normal launch. The normal native bundle remains intact.

`aglit status --json` reports `version` for the native shell and
`applicationSource` for the loaded application source. Native Electron, helper,
dependency, trust-key or fixed loader/controller changes still require a native
release and normal platform verification. A native baseline change starts its
bundled application rather than executing an incompatible old selection.

Before calling this path available, validate actual CLI activation and Electron
startup on an isolated local development installation, then the authorized
installed target. A signature/selection exercise alone does not establish
installed startup, model inference, screen capture, or Pipeline adoption.
