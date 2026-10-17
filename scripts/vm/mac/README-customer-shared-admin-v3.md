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
