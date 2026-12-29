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
The signed application lanes run alongside normal Staging releases. Brian signs
eligible Mac application updates for Agle. Eglit signs eligible Windows updates
for itself and Joe. Apply requires an enrolled device, its existing private
`enabled` marker and an exact native fingerprint match. A skipped update
continues on the normal platform release path. Check the installed source
after any idle deferral before reporting activation. Native supervisor changes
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

## Windows x64 team Staging

The Desktop and CLI Pipeline builds one application archive on Eglit for each
eligible source and installed Windows native fingerprint. Eglit uses the local
archive. Joe can pull those bytes after its operator verifies Eglit’s SSH host
key and confirms key-based access. Both use the installed Staging CLI. Native, dependency and retained
workspace changes take the full Windows build. A device on another baseline
reports a skip and can receive the matching full native release.

The original Windows release owner must first provision or identify the
protected Ed25519 publisher described in the [Windows desktop CD runbook](../../scripts/deploy/README-pipeline-windows-desktop-cd.md#existing-protected-publisher-setup).
The original protected configuration contains its existing
`runtimeRelease.signingKeyPath`. After the Pipeline controller supports the
optional `windowsRuntimePublisherConfiguration` field, set that field in
Eglit’s private `%USERPROFILE%\.aglit-ai\pipelines\execution.json` to the
absolute path of that original configuration. Only Eglit needs the signer.
A fresh full Windows Staging build enrolls its public key. With no publisher
selected, full native Staging builds continue and application updates report
that enrollment is required. Changing configuration does not rebuild an
already published native release.

Install the enrolled native build and its compatible Staging CLI on the
canary. Verify one signed archive through
`aglit-staging.cmd update --application <absolute-archive> --json` and confirm
the expected source in the result. The operator can then opt that device in
by creating `enabled` in its private
`%USERPROFILE%\.aglit-ai\pipelines\artifacts\windows-application-inbound`
directory, with the original Windows user and SYSTEM as the private principals.
Peer devices need the same native fingerprint and existing key-based SSH access
to the configured Eglit publisher, with the host key independently verified.
A peer can also receive the signed archive through an authorized file transfer
and apply it using the same CLI command. The updater waits for active work and
checks the loaded source after restart. A delivered or scheduled archive is a
separate event from a successful activation.
