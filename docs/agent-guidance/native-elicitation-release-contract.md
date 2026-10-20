# Native VM permission release contract

A deployed native browser download request (`download_browser_files`) was declined by
Aglit's native RPC handler because the handler recognized only browser-origin access
requests. The user now authorizes generic browser/computer native permission requests
for admitted VM turns. This release contract checks that actual policy boundary; it
contains no approval-admission/watchdog behavior from reverted PRs 1891/1893.

The existing GitHub package-release job still invokes `scan-github-release.py`. For
Desktop packages, the inspector collects the exact `codex-computer-service.js` from the
canonical app ASAR: packed bytes on Mac, or final physical unpacked bytes on Windows.
Existing ASAR integrity/mapping, privacy, source/build-info, native signing and
installer-versus-update-ZIP comparisons remain prerequisites. Only after those checks
pass does the inspector run `verify-native-elicitation.cjs`. Both independently scanned
payload copies must contain identical handler bytes. Missing, duplicate, malformed or
mismatched modules reject the candidate. Host-only packages gain no Desktop requirement.

The verifier selects the unique production class constructor, VM hardware-proof helper,
`receive`, `send` and diagnostic methods. It also executes the actual contiguous
`start()` statements that call the proof helper, spawn the native child and initialize
the Runtime object. Spawn is an inert fixture; the real object initialization feeds the
permission handler. Removing the production `vmNativePermissions` assignment therefore
fails behavior. AST selection rejects missing/ambiguous definitions or a changed
initializer shape. The compiled constructor's bounded property helper is selected when
present; no application module initialization, imports, native runtime or server runs.

All selected code executes in a capability-free VM context. Its process/environment,
hardware query, UUID and native child are fixtures defined inside the context. No host
functions, filesystem, real process, network, dynamic code generation or Wasm are exposed.
The Node subprocess receives a stripped environment, has a 15 second external timeout,
uses a 128 MiB JavaScript heap ceiling, and its context has a 3 second execution bound. A pinned TypeScript 5.9.3 parser is
prepared without lifecycle scripts in the trusted release job's temporary directory;
no candidate dependencies are installed and the inspector/verifier performs no fetch.

The 27 cases cover:

- Real helper behavior for managed/customer VirtualMac and customer VirtualBox, physical
  hardware, missing runtime composition, unknown platform/model and failed hardware probe.
  Managed Hyper-V is outside this policy's current Windows scope.
- Actual production proof/spawn/runtime initialization followed by download consent,
  including preserving the VM policy snapshot after environment changes.
- The original download request and unlisted browser/computer permission names, with the
  browser-only runtime boundary retained.
- Each wrong/missing method, server, mode, thread, native session, native turn, active turn
  and connector; these never receive an acceptance.
- Existing physical-runtime origin policy, closed-runtime send protection and exact
  pending-response/error handling.

This is a scoped automated regression explicitly requested by the user. It introduces
no test framework, general runner, extra workflow/job or live device mutation. The
public release receipt keeps its existing closed schema. The behavioral observation
(source commit, handler SHA256 and case count) stays internal to the inspector.

For a focused source or extracted-module check, provide the trusted parser path:

```sh
AGLIT_NATIVE_ELICITATION_TYPESCRIPT=/absolute/parser/node_modules/typescript \
  node scripts/deploy/verify-native-elicitation.cjs /absolute/native-handler.js
```

`--historical` allows inspecting the old handler without its newly added proof helper;
it still reports the actual original-download failure and exits nonzero. It cannot be
used by the production inspector. A source-fixture pass or synthetic ASAR integration
pass must be labeled separately from a rebuilt shipping-artifact pass. These checks
validate consent routing and VM-policy wiring, not a real browser download or the four
later unknown-outcome watchdog calls.
