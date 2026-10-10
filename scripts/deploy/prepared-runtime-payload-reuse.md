# Reusing a sealed runtime payload

Committed-source macOS runtime-only deploys now record a preparation receipt after
building, staging and signing a payload. A later retry or another host using the
same source commit and a covered changed-file set can reuse that payload before local
build/staging work starts. The receipt also binds the check/interface-sync mode
and explicit renderer-inclusion setting. A requested subset, including an empty
delta after that release succeeded on another host, is covered; any new changed
path requires rebuilding. Unknown deltas and non-committed launches
do not participate. Existing payloads without the new receipt build normally once.

Reuse requires a matching receipt, clean build-info for the requested commit,
the recorded runtime fingerprint, a fresh strict deep Developer ID verification,
and the packaged SDK/types checks. Missing, stale or invalid evidence falls back
to the ordinary build. Explicit `--force-rebuild-managed` disables reuse, including
when the launcher adds its own cold-build fallback flag internally. The existing
source-isolation, transport, guest promotion, health, capture and active-work gates
still run. The receipt does not authorize promotion or change target selection.

The observed standup retry on October 9 used source `f257e391e8aa` and ran from
20:07:02.389Z to 20:23:12.643Z (970.254 seconds). Its build took 98.3 seconds,
runtime-delta preparation 215.3 seconds and the remaining signing/isolation work
approximately 118 seconds. The whole local payload phase was 431.934 seconds.
Host/guest rollout took 411.9 seconds; subsequent registry/allowlist work took
approximately 79.5 seconds. A matching prepared-payload retry can avoid most of
the 431.934-second local phase, while still checking the artifact and running the
remaining rollout gates. This is a phase-based opportunity, not a measured new
end-to-end deploy duration or a guarantee of 50% savings. New source revisions
still require a first build, and old frozen release scripts do not gain this code
merely because master advanced.

`--managed-rollout --managed-unpacked-runtime-only --build-only` prepares local
platform artifacts without managed-host transport/deployer preflight, remote email
group checks, live canary sampling, activation or registry publication. Target
selection still determines the platform closure. Local dependency, artifact and
signing checks remain in force. Use this boundary to measure compilation and
payload preparation separately from transfer and activation; its duration is not
an end-to-end deployment measurement.

Frozen-source children read operator environment files from the launcher's
configuration directory (`AGLIT_DEPLOY_CONFIG_ROOT`, inherited through nested
launches). The default is the outer repository root. The directory must be
absolute and exist; production still requires `.env.production` or the existing
`.env` fallback and never falls back wholesale to development credentials.
Selected settings can be installed into an isolated launcher's environment with
`env-manager.js install-selected`. Credentials are not copied into source archives
or deploy payloads. Package-local overrides retain their existing behavior.

Explicit adapter-only retries use the existing deploy command and target flags;
no generated launcher is required:

```sh
pnpm --filter @aglit-ai/desktop-app run deploy:managed:fast -- \
  --managed-device <registered-device-id> --no-bump \
  --reuse-managed-fast-payload --deploy-config-root /absolute/operator/config
```

The configuration flag selects the existing environment-file directory and its
standard `packages/managed-devices/secrets` identity directory. Existing explicit
identity/secrets-root configuration still takes precedence. It neither creates
identities nor copies credentials into a payload. Omit the flag when the current
repository or `AGLIT_DEPLOY_CONFIG_ROOT` already selects the operator configuration.

New preparation receipts record the source commit, check mode, UI inclusion,
changed-file coverage and runtime fingerprint. Explicit reuse adopts that recorded
UI/delta plan instead of calculating a new plan from the adapter checkout. Older
receipts remain supported by matching their key against the two possible UI plans
for the exact requested source and check mode. Explicit UI or changed-file
settings must agree with the receipt; unknown receipt versions, wrong source/check
mode, malformed paths and uncovered files fail closed. The sealed artifact must
still pass the existing fingerprint/source, strict signing, SDK and types checks.
`AGLIT_DEPLOY_SOURCE_REVISION` may still select an explicit app commit independently
of the adapter tooling commit. Target, active-work, health, capture, authentication,
locking and background-priority behavior is unchanged. Standard terminal output
and exit status remain the operation receipt; this option does not create a second
publisher or start a detached deployment.

The configuration flag is consumed by the outer launcher. Frozen source children
receive the resolved configuration and secrets paths through their existing
environment contract, so older source-selected deploy scripts never mistake the
new flag's directory value for a version argument. Explicit reuse dry runs read
and validate the recorded plan too, but only report the pending sealed-artifact
verification and transport; they do not claim signing or product acceptance.
