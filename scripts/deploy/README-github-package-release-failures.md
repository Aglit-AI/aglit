# Closed package publisher failure diagnostics

For changes to native computer-handler initialization, run its existing isolated
contract against the actual compiled member before signing or notarizing:

```sh
node scripts/deploy/verify-native-elicitation.cjs < packages/desktop-app/dist-electron/desktop-app/api/src/services/core/codex-computer-service.js
```

Use the task's pinned TypeScript 5.9.3; the existing
`AGLIT_NATIVE_ELICITATION_TYPESCRIPT` accepts its absolute compiler path if needed.
Expect all 27 behavior checks and no failures. This check does not launch the app
or native tools. A changed initializer shape must retain the exact conditional
guard in the selector, including its compiled spelling; unknown spreads remain
rejected. The final release scan still checks both actual signed artifact copies.

`github-package-release.cjs` emits one `Package release failure:` JSON record on
its existing failing CLI path. The record has a fixed kind, internal phase and
operation enums, a closed error class, whitelisted system code and signal,
bounded numeric exit/HTTP status, and a fixed reason enum. Native command output
is inspected only within a bounded private buffer to derive HTTP, rate-limit or
transport hints. Raw messages, output, arguments, URLs, paths, response bodies,
credentials and candidate contents are never included. Unknown or malformed
metadata produces only generic closed fields. JSON parsing failures identify
their fixed internal boundary without including the input or parser message.

The native publication owner reports coordinator failures as the fixed category
`package-publication-coordinator-http-<status>`. The outer publisher retains that
bounded HTTP status in its existing diagnostic without emitting the response
body. A conflict is still a hold, not permission to take over.

Publication owners are scoped by package, channel and platform. Different
platforms retain independent OS update pointers; a nonclosed owner of the same
version still excludes another platform because both would modify its GitHub
tag and release. The original package/channel table is preserved as a fenced
archive; current owners use `package_publication_platform_owners`. Its migration
retains the original binding, nonce digest, authentication scope and outcome.

New native writers authorize platform assets separately and acquire the shared
global-latest gate only around the final release promotion. Explicit gate
contention waits for at most three minutes; unknown failures never replay a
mutation. The gate releases after successful promotion, or the existing owner
proves its native child closed through normal settlement. Legacy writers keep
their original whole-writer exclusion, including an already held Windows owner;
elapsed time or platform migration does not settle that original outcome.

For an existing original owner, `package-publication-owner.cjs --inspect
<absolute-publication-authority.json>` sends `package-publication-inspect` through
the installed native runner credentials. The closed request requires the exact
original binding and nonce; mismatched roles or owners disclose no other owner's
binding. Inspection returns the recorded state, expiry and write-authorization
flag without claiming, renewing, expiring or settling the owner, or adding an
event. An absent owner returns 404 and remains absent. The private authority file
and credentials are never printed. This check neither establishes native process
closure nor authorizes resubmission, settlement, cleanup or lock removal.

An original Mac Desktop Canary owner that already received write authorization
can be reconciled with `--inspect-incomplete-draft <authority> --release-id <id>`, then
`--settle-incomplete-draft <authority> --release-id <id>`. This narrow case requires the
unchanged original authority/input/stage and independent native verification;
the original stage owner, publication owner, writer, verifier and their isolated
writer/verifier groups must be absent. The original stage's earlier children
must already have positive recorded closure. A writer result is a hold.

The native command reads GitHub twice through the existing original account. It
requires the exact version's unchanged, unpublished, non-prerelease draft,
created during that owner's admission window, with zero uploaded assets and no
tag ref. The separate assets endpoint may contain only one unchanged `starter`
placeholder matching the first asset's name/size in the verified native receipt,
with no digest and timestamps within that owner's admission window. The release
summary omits these unfinished uploads; the snapshot retains their exact metadata.
Any live native process, changed file, uploaded asset, published release, tag, changed
draft, missing access or different coordinator owner refuses settlement. The
`abandoned-incomplete-draft` outcome records the draft ID and canonical snapshot digest
against the original native role, binding and nonce. It closes only an already
authorized held owner; it grants no write admission. The command does not upload,
edit, publish or delete anything in GitHub, replay a command, or clean artifacts.
Preserve the draft and all original evidence. An uncertain response requires
inspection of that same owner, never a new claim or blind resubmission.

Unexpected scanner failures additionally emit one closed "Release inspection
failure:" record with a fixed operation, canonical inspection phase and finite
exception class. The Windows guardian validates and reserializes that record only
beside the existing "inspection-incomplete" category. Its source prepare/close
and guardian launch/execution failures use the same bounded protocol, so a source
custody recheck failure is distinguishable from a Python exception. Unknown
classes become "Other"; messages, traces, filenames, paths and artifact data are
never emitted. These records diagnose a failure and supply no inspection receipt.
Source-close failures identify the fixed Git, source-byte, runtime-proof,
descriptor/path-stamp or descriptor-close substep. A closed native code/stage and
an independently parsed primary scanner failure may accompany that record; the
whole failure remains bounded to 4096 bytes. A custody rejection still fails the
inspection. Keep runtime and authored-source ctime checks: an owned running Node
image allowed rename-away, temporary path replacement and restoration while its
final identity and bytes matched. Neither a current hash nor metadata-only drift
proves what happened during an earlier inspection.

Official npm proof acquisition permits at most three attempts to open the same
fixed registry request, with one- and two-second backoff, only for exact reset,
aborted-connection or timeout exceptions (directly or as a URL error's reason).
Every attempt consumes the existing fetch cap, and its timeout/backoff must fit
the original deadline. HTTP, certificate, DNS, response-body, SRI and archive
failures are not retried. A successful inventory is still cached only after its
complete integrity and member proof; no failed bytes acquire proof or fallback.

The diagnostic is best-effort and never replaces the original exception, return,
exit failure or closed `Release check:` category. It does not authorize a retry,
alternate credentials, uploads, promotion or any bypass of source, asset,
privacy, signing, inventory or platform-pointer checks. Native publisher
access and transport can differ from an operator's read-only candidate audit;
an intact candidate alone does not prove the publisher can read it.

This change preserves the reviewed admitted-frozen-plan policy from
`58373478d3f`: an admitted source finishes its existing release plan after
inspection, and newer source runs afterwards. It adds no freshness gate or
workflow mode. Verification and already-public platform recovery keep their
original inspection, canonical publication and pointer validation. The final
public release is still read again after inspection.

When a task requires current runtime changes, freeze the reviewed integration
result/current source for the actual release build. A merged feature branch
head can omit runtime changes integrated after that head. Preserve earlier
candidates and rebuild normally for those required changes; never relabel an
existing artifact or change its source/dirty metadata.

Windows Host release inputs include the exact authored physical Pipeline
executor/worker closure, artifact builder and package manifest pinned by the Host
compiler. Normal CD observation and native latest-source admission use that same
shared scope. Changes to those inputs require a normal new Host build; unrelated
Pipeline UI source does not. Earlier artifacts retain their original source.
The scope also includes the fixed registry used to derive the shipped public RSA
fleet exclusions and the exact signer source copied into full Customer setup.
This does not ship the registry or admit its private metadata as public content.
The two Mac-named vendor schemas checked by the Windows compiler and the existing
conditional GCP signing helper are also exact Windows Host inputs.

Windows package freshness uses a positive authored deployment-tool closure in
`package-release-inputs.cjs`, shared by Desktop and Host. It includes the native
build, receipt, signing, inspection, publication and resource definitions, their
schemas and imported helpers. Desktop additionally watches its compiler/runtime
source roots, copied resources and the Pipeline source/workspace inputs it uses;
it does not treat every private Package CD maintenance script as a customer input.
The Mac scopes and recursive workspace dependency/manifests remain unchanged.
New compiler inputs, copied authored resources and native tool-roster entries
must be included in that scope. A filename's language or platform-sounding name
does not exempt it: Mac-named schemas/helpers actually loaded by Windows remain
inputs. This changes source relevance only; existing artifact, custody, signing,
authorization and publication admission remain required.

The Windows Desktop compiler checks its actual authored metafile inputs against
this scope; its generated private-Pipeline modules bind the public generator,
without reading private JSON. Fixed runtime-resource copy lists and the Host
compiler/copied-resource lists are checked at their build boundaries. Windows
publication staging, owner and inspector rosters capture this classifier and
reject uncovered tool entries. Add a genuine new input to the positive scope
before building; these checks never authorize an artifact or publication.

When narrowing compiler inputs, exercise the actual complete Electron Main and
Worker builds locally with metafiles and no output writes. Leaf fixtures alone
missed Main's cross-package Host viewer-policy and credential/generation schema
imports. Bind the actual authored inputs to the frozen source and check every
metafile against the scope before treating the narrowed closure as qualified.

The producer normalizes unrecognized operation labels to `unknown`. Existing saved
diagnostics and logs remain unchanged; reporting does not reinterpret or rewrite them.

Public Mac Desktop builds require the existing `APPLE_NOTARY_PROFILE`. The
GitHub target must not set `APPLE_SKIP_NOTARIZE`: its signed app runs the normal
after-sign notarization hook, then packaging verifies the app ticket, notarizes
and staples the signed DMG, and verifies its ticket and Gatekeeper admission
before sealing the build receipt. Both notarization stages record actual timing.
An inherited skip request cannot silently produce another signed-only public build.

Internal managed Mac guest installs use the existing signed-VM admission by
default after explicit original devices resolve through the registry. They omit
Apple notarization/Gatekeeper assessment, while retaining the exact archive hash,
Developer ID team, hardened runtime, clean source, native helper provenance and
ordinary identity/active-work guards. The public shared-archive validator remains
strict by default. `--managed-release-signed-mac-vm` remains a compatible alias.

## Original Windows partial-draft continuation

An existing partial draft is never an ordinary retry. For an original Windows
Desktop canary with a fully closed failed publication, the normal deploy entry
accepts the paired `--resume-authority <original publication-authority.json>` and
`--resume-release-id <original numeric release id>` options in addition to the
unchanged source, version, release directory and signing policy arguments.

The Windows recovery custody parent retains the original evidence, configured
credentials, helper source and native selectors. It proves exact PID/birth
closure, the cleaned original stage and its verification result, and the original
reviewed tooling separately from the retained package source. The draft must
have been created during that captured writer's lifetime and remain private,
without a public tag. Two identical reads must show only an ordered, fully
uploaded prefix of the original five files, with exact asset IDs, sizes and
SHA-256 digests. Unknown assets, starter uploads or changed evidence stop recovery.

Only this proof can settle the original held reservation. A fresh normal owner
then records a bound `publication-resume-proof.json` before claiming its own
reservation; the writer validates that proof and its original authority hash.
It rechecks the remote prefix before each write, skips only those exact existing
assets and uploads the missing suffix without replacing anything. Original
source admission, current-source policy, native custody, latest ownership,
publication/readback and pointer verification still apply. This continuation
neither rebuilds an artifact nor retroactively creates source admission.

A native writer failure now leaves `publication-writer-failure.json` beside its
input. It contains only the admitted binding, a fixed writer phase/asset role and
the existing closed diagnostic fields. The original owner reads it only after
positive native closure; no raw messages, tool output, commands or credentials
are retained. Missing diagnostics never authorize retry or release ownership.

Programmatic callers of the supported `inspect(...)` entry may pass its caught
error to the exported `failureSummary(error)` to obtain the same closed record
as the CLI. This retains the original internal phase and operation without
forwarding messages, raw stderr, provider responses, source bytes or credentials.
The record diagnoses failure and never supplies an inspection receipt.
