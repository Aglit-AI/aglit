# New Mac guest credential policy

New downloadable customer guests use the explicit `shared-admin-v1` policy:
username `admin`, password `admin`, UID 501, home `/Users/admin`. This policy
creates the first account in a new, nonemployee VM. It does not change an
existing guest, employee, physical host, credential reservation or account.

The v3 enrollment worker rejects unknown fields and other passwords before
creation. OpenDirectory creates the account, assigns and verifies the password,
checks native authentication and verifies actual administrator membership.
Native password rejection fails the operation; the worker never weakens OS
password policy. Partial or uncertain setup is preserved without re-enrollment.
The receipt reports `credentialPolicyVerified: true` and
`passwordEntropyProven: false`. SSH remains public key only with `AllowUsers
admin`; private SSH keys, request nonces and clone hardware identity stay random.

Legacy v2 source, schemas and signed artifact bindings remain unchanged. Their
existing `aglit` account and 64-byte credential reservations retain that exact
grammar. The new controller will not create another guest from a v2 catalog.
Private desktop credentials are bound to the original owner and catalog digest;
the v3 policy is also inside their authenticated encrypted binding. Versioned
observer and VNC framing reject cross-policy messages and password lengths.

## Producer and live acceptance

Source changes do not qualify an archive. The existing v2 signing/offline tools
pin real v2 compiler receipts and must not be relabeled or given v3 files.
Before v3 release admission, the original canonical producer must compile the
new v3 worker, observer and VNC sources, retain their actual compiler receipts,
and admit those exact bytes through reviewed versioned signing/offline tooling.
The v3 catalog pins the actual v3 enrollment and desktop schema hashes and binds
the actual worker source and manifest. The installed catalog remains publisher
authority; a caller-provided policy is never authority.

A fresh offline factory must contain those signed v3 resources and the exact
`AllowUsers admin` configuration. Qualification must create the actual fresh
account and record native password acceptance, first GUI sign-in, cold boot,
secure token and volume ownership through the ordinary factory path. Retained
v2 archives, old signing receipts and offline-only receipts prove none of these
v3 outcomes. Complete the source-bound factory bundle and normal Pipeline
host-controller Build/Canary/Promote only after those proofs exist. Existing
public release holds and native OS consent remain in force.

## Versioned native producer and offline admission

The new `customer-shared-admin-native.schema.json` contract and
`produce-customer-shared-admin-native.py` define the separate
`aglit-customer-mac-shared-admin-native-*-v1` family. Plan is the default.
An explicitly authorized execution must run on the original native build guest
through the existing heavy and finite queues at nice 19. It uses actual Xcode
compiler/SDK discovery, checks the Apple compiler and held source custody,
compiles the fixed v3 worker, observer and VNC sources itself, and records each
actual exit status, unsigned binary hash, normalized code prefix and compiler
argument hash. The receipt also records the actual compiler binary hash and
version. Produced helpers are never executed by this producer.

The October 20 source bindings include the VNC viewer's optional guardian
endpoint and checked challenge response for a continued Host after an update.
The producer source map, compilation schema and current v3 factory desktop
payload contract pin that same reviewed continuation schema. These bindings
require a new native compile/sign bundle; retained bundles and receipts keep
their original bytes and cannot admit the changed sources.

The producer copies those fresh outputs into `AglitSharedAdminNative.bundle`,
with publisher identifier `ai.aglit.customer.shared-admin-native-v1`. Its native
Developer ID signature seals the exact compilation receipt and v3 schemas.
Nested helper signatures and the outer signature must retain the recorded code
prefixes, hardened runtime, expected publisher, timestamp and absent
entitlements. The official Tart guest agent retains its independently pinned
source and code prefixes. Signing uses existing native keychain controls; this
tool does not unlock a keychain or accept a password. An input commit, claimed
policy, confirmation flag or unsigned receipt cannot admit an old binary.

`install-customer-factory-shared-admin-offline.py` consumes only that admitted
bundle through the separate `customer-factory-shared-admin-offline.schema.json`
contract. Its actual install keeps the byte-pinned generic legacy custody,
queue, original preparation provenance, native Tart PIDLock, pristine Data-only
disk and bounded owned-device cleanup guards. The legacy install dispatcher is
never invoked. Only the new v3 worker/schema, official guest agent, fixed launch
services, `AllowUsers admin` public-key-only policy and v3 manifest are written
to a freshly prepared nonemployee factory. No account is created and no VM is
booted. Unknown inputs are rejected before native effects; failed namespaces,
disks, uncertain cleanup and original receipts remain preserved.

The qualification input has its own closed
`aglit-customer-mac-shared-admin-qualification-input-v1` grammar. Both build and
runtime tooling select only fixed imported source schemas. This grammar does
not confer qualification or bypass native publisher/archive/owner admission.
Existing qualification inputs retain their exact legacy grammar.

These are source changes, not observed compiler, signing, factory or release
receipts. The original canonical PR and task remain the delivery owner. Real
native compilation/signing, fresh offline factory preparation and installation,
ordinary customer first-account/desktop/cold-clone qualification, factory bundle
admission and authorized Pipeline release remain open gates. Keep existing v2
archives and the older signing-format-v3 packet unchanged; neither is v3
shared-admin material. Existing public holds and managed-existing-VM rollout
remain unchanged.

The offline consumer accepts a transported public signed native bundle only
below the factory owner's actual `~/.aglit-ai/purgeable-artifacts/` root. Its
closed bundle layout, native publisher, code prefixes, source and compilation
receipt bindings remain mandatory. This does not move a private signing key or
allow a caller-selected home to authorize access. Transporting the bundle does
not qualify the factory. The signed bundle keeps its actual worker revision.
Offline tooling may use an ancestor worker revision only after all six fixed
versioned worker/schema blobs match the current admitted checkout byte for byte
and retain their pinned hashes. Changed sources, unrelated revisions or changed
compiler receipts reject before disk effects. Tooling receipts identify the
actual tooling revision; signed worker receipts are never rewritten.

## Standalone enrollment worker admission

The signed compilation bundle retains its main executable for provenance only.
That executable seals the bundle Info.plist and resources and must never be
extracted into the guest's flat executable layout. The producer signs a new copy
of the same observed compiler output outside any bundle, retaining its exact
code prefix, publisher, hardened runtime, timestamp and empty entitlements. It
strict-verifies a byte-identical relocated copy under a private admission root at
`usr/local/libexec/aglit-customer/customer-guest-enrollment`, requiring unbound
Info.plist and resources. No produced helper is executed by this producer.

The independent worker is sealed at
`Contents/Resources/Standalone/customer-guest-enrollment`, with a closed
`standalone-worker-receipt.json` binding the actual compilation manifest, unsigned
binary, code prefix and signed bytes. Native admission requires this layout and
selects only this independently signed worker for installation. Legacy bundles
without this admission reject rather than silently falling back to their main
executable. The offline installer repeats strict verification at the actual
mounted guest path before writing its final receipt; its recipe binds the
standalone admission hash. Neither receipt asserts first boot or qualification.
