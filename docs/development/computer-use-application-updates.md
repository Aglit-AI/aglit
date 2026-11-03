# Computer Use application updates

The npm CLI publishes independently of native runtime readiness and does not
require Apple notarization. Desktop native releases use the Aglit Developer ID
signature without Apple notarization submission or ticket validation. Host and
Store releases retain their own policies. A Computer Use
native installation can also load a separately signed JavaScript application after
its native migration release enrolls `AGLIT_RUNTIME_RELEASE_PUBLIC_KEY`.
Existing installations without that compiled key need the normal native update
first. This does not disable Gatekeeper, replace TCC identity, or modify a sealed
application bundle.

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

Use the existing `scripts/build-runtime-release.cjs` and
`scripts/package-runtime-release.cjs` under `packages/desktop-app` to produce the
signed `.runtime.gz` archive. They retain clean-source, source ancestry, native
baseline and compiled controller/publisher compatibility checks. The signing key
must match the public key enrolled in that native baseline. Keep private keys in
the original authorized publisher's protected store; do not place them in source
or the application archive.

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
