# Native Windows host artifacts across Pipeline listeners

The native Windows build listener seals host installers on its original Windows
host. The Mac command listener automatically imports those exact bytes when an
authorized host `canary` or `promote` job needs a release absent from its local
state. A build result alone does not install or accept a device.

```mermaid
sequenceDiagram
  participant API as Pipeline job authority
  participant Win as Original Windows builder
  participant Mac as Mac command listener
  participant Host as Original enrolled target
  Win->>API: Complete native build with immutable receipt digest
  API->>Mac: Authorized canary/promote with source, digest and admission
  Mac->>Win: Existing pinned SSH; original host/enrollment and receipt proof
  Win-->>Mac: Exact original receipt bytes
  Mac->>Mac: Validate source, device scope, recipe and native paths
  Win-->>Mac: Held, bounded manifest and installer streams
  Mac->>Mac: Verify exclusive files, size/hash/schema; publish completion
  Mac->>Mac: Preserve receipt bytes; derive separate local path projection
  Mac->>Host: Existing ordinary installer and original identity checks
```

`hostArtifactSources` is an optional closed configuration array. Its entries use
`pipeline-host-artifact-source.schema.json`, declare the original Windows builder
device/account/state root and at most three original Windows target IDs. The
source device must itself be in that scope and its SSH user, physical host and VM
must match the existing registry connection. This grants no new credentials,
account permissions, host trust or command role. Preserve all existing recipes
and explicitly configure the same approved Windows recipe on the command owner;
the sealed admission is rechecked against that current policy before importing.

The native helper verifies administrator-owned original enrollment, hardware
binding, runtime SID, registered device/key/VM, canonical paths and held files
(no reparse point, hard link, foreign write access or unexpected owner). Files
travel through an existing runner-owned SSH child, never a public download URL.
The private local output sink admits only the declared byte count and SHA-256;
binary bytes are never appended to logs or diagnostic text.
Admission reserves the entire payload above the configured disk floor (at least
25,000,000,000 bytes). The sink checks that floor before every write and uses the
existing disk watcher to cancel its exact owned SSH child under pressure.

The import directory is exclusive. Completion and the original receipt are
published only after schema, source, admission, device scope, manifest digest,
installer hash/size and current unsigned/signed policy checks. The original
receipt's backend digest never changes. A separate completion record binds the
local paths to that original receipt. Later canary, promote and host acceptance
revalidate it; native signature verification remains with the native builder and
original target installer. Supplied signed publishers cannot downgrade.

Timeouts, cancellation, changed bytes and partial directories fail closed. Keep
the exact partial directory for inspection; do not overwrite or manufacture a
completion record. Source-only observation and artifact import are separate:
the Windows observer must first negotiate the backend capability that preserves
independent Mac resource observations.
