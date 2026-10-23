# Automatic customer downloads

`customer-download-mac` and `customer-download-win` publish the full `host-app`
customer installer through the existing R2 customer backend. They do not update
employee VMs, publish managed-existing-vm artifacts, or enable another storage
backend. Their dedicated `downloads` release policy starts disabled. Normal
source, native listener, capacity, window, QA and operator gates remain required.

The protected native runner may contain at most two `customerDownloadProducers`
references described by `pipeline-customer-download-producer.schema.json`:

```json
{
  "kind": "aglit-pipeline-customer-download-producer-v1",
  "platform": "mac",
  "storage": "r2",
  "recipeId": "existing-customer-mac-recipe",
  "qualificationDirectory": "/absolute/private/native-qualification"
}
```

The recipe ID selects an existing full customer `hostControllerProducerRecipes`
entry, including its original public resource pins and publisher settings. It
cannot select a command, credentials, remote destination or readiness flag.
Managed-only recipes are rejected. The current R2 Windows publisher retains its
existing explicit unsigned policy; it cannot silently downgrade a signed recipe.
The observer reports only source/version/platform/storage/input fingerprints.
Windows observations never replace the independent Mac source observation.

The fixed source-owned `pipeline-customer-download-acceptance.cjs` native producer
must admit the actual final installer and its real native setup, runtime, ordinary
reopen and cleanup evidence. A missing producer leaves the adapter disconnected.
Its fixed `collect()` production step runs once for the original owned candidate;
its return value grants no acceptance. Subsequent read-only `admit()` calls must
admit the same original receipt before writes, before latest and on recovery.
An arbitrary JSON hash or `reviewed-customer-e2e` marker is not qualification.
The existing Windows publisher's marker is passed only after this real admission.
Factory-mode v1 acceptance retains its separately verified first/cold dependency.
Fresh vendor-image mode uses explicit v2 guest events and acceptance records: the
signed entry must select `official-vendor-image`, the pinned Cirrus image digest
and original native bootstrap receipt must agree with the owned guest, and both
ordinary launches must preserve that provenance. This mode requires Codex and
the same real runtime, decoded video, authenticated browser input and cleanup
proofs. It neither consumes nor fabricates a factory qualification receipt.

Only fresh vendor-image Mac recipes use the existing Package CD version derived
from the complete history of the exact frozen source commit. The observer,
queued input fingerprint, native build and R2 publication use that same version;
historical factory and Windows recipes retain their prior version semantics.

Each job builds in its original platform's exclusive source lane. The separate
native byte verifier receives no signing, GitHub or deployment credentials. Its
closed scan receipt includes the actual owned process birth, interpreter hash,
source/script hashes and observed close. Final installer acceptance must succeed
before the first R2 write. Every write is authorized on the original lease and
has a durable pending intent followed by exact readback. No write is replayed.

The adapter independently verifies the active production storage bindings. It
uploads only the existing R2 version allowlist, then moves the existing latest
pointer once. It reads actual public metadata, the versioned manifest and the
entire streamed installer and checks their source/version/length/digest binding.
The unchanged 16 MiB stager and 128-part public installer contract impose a
2 GiB host release asset ceiling, checked before any R2 write. The separate guest
baseline and factory resource download contracts retain their existing limits.
Mac updater/ZIP/blockmap bytes retain their existing R2 checks; the public
customer route does not expose an invented updater endpoint. There is no GitHub
publication or hosted workflow in this R2 path.

The child worker cannot complete the release using its HTTP credential alone.
Its narrowly scoped private IPC request reaches the held original parent, which
attaches its current acknowledged native qualification and completes on that
same authenticated socket. Backend admission and completion both check native
platform ownership. The native artifact receipt contains no caller-provided
nativeBuild authority; the parent supplies it only at authenticated completion.

Timeouts retain the original lifecycle, candidate, byte inspection and write
intent. Read-only inspection requires actual original native closure and checks
the exact owned remote keys. No-write evidence can fail a stopped empty or
source-only preflight, or closed retained preparation whose original intent
proves zero write operations. Present preparation retains its original intent
digest and state; no missing intent is invented. Draft, partial and mismatched
states remain quarantined.
A published-but-unacknowledged release can settle only with the original retained
completion bytes, exact fresh R2/public readback and real native acceptance.
Inspection never creates a missing original receipt or changes old intent files.
An interrupted publication without that complete original receipt stays held for
its original owner's explicit continuation; no automatic rebuild/replay exists.

The native receipt schema is the R2 artifact projection of the canonical OpenAPI
download receipt, before parent socket enrichment. Keep its closed fields aligned
with the API contract. Source/native compile checks do not establish a working
automatic release; completion requires an actual normal canary/qualification to
production cycle and final public byte verification.

### Fresh verification of a published Host installer

`pipeline-customer-download-acceptance.cjs --public-mode collect --channel canary|stable --context <original private native context>` reuses the physical qualification coordinator and its existing OS-authorized maintenance scope. It fetches the channel's latest public receipt, requires its source/version/assets to match the original candidate, downloads that public installer into an exclusive private occurrence, and installs that downloaded occurrence. A private candidate installer is never substituted. `--public-mode admit` rechecks the latest receipt and the frozen native evidence without replaying setup. Missing public assets, a changed latest source, absent native maintenance authority, or an incomplete original operation remain a hold.

Public mode additionally requires the enrolled fresh guest observer's `nativeToolChecks`: separate official native browser and computer images plus a completed terminal result in the same actual Codex conversation. The terminal must return `AGLIT_FRESH_TERMINAL_<native browser challenge nonce>` with typed exit status zero; caller summaries, printed status claims and employee-device tool receipts do not qualify. The existing stream/input and first-run/reopen journal remains required, and the original maintenance owner must restore the existing app/profile/enrollment while preserving its original running VM.

This collector still waits for the installed Host's actual native setup/event path. It is not an automatic fresh-setup driver or an employee-to-physical-host dispatch bridge. The Pipeline workflow must not claim fresh verification complete until its maintained original-host adapter drives that path, verifies native capacity/active-work admission, and the public admission command succeeds. Never run Tart/Hyper-V nested in the selected employee guest, stop the original employee VM, rotate its credential, or bypass Miki's install hold to satisfy qualification.
