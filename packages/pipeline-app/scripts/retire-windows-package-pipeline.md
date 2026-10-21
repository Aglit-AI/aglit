# Original physical Windows pipeline handoff

This is reviewed source preparation, not a completed installation or migration.
Neither helper has been invoked by this change. Full source/configuration/native
executor parity, installed successor readiness and a reviewed state-transfer plan
must precede explicit retirement. Original admitted jobs must finish naturally.
Retain original task/config/source/history for controlled rollback until every
successor command, UI, cache/workflow/deploy and update check passes. Final authority
transfer and legacy deletion occur only after that verification.

Run on the original physical Shiki Windows host, in its original Limited user
session. The owner file contains the six public enrollment selector fields; it is
not authority. The helper independently checks the protected administrator enrollment,
inspection broker, original hardware/SID, public key and exact Hyper-V guest. It
never uses a guest's claimed owner metadata as permission.

```
node packages/pipeline-app/scripts/retire-windows-package-pipeline.cjs --owner-file <private-owner-json> --vm-name <original-vm-name> --dry-run
```

Dry-run is the default and never disables a task, writes a certificate, acquires a
writer lease or starts a build. The response contains only public owner selectors,
a bound observation digest and native owner counts. A disabled task observed from
another operator is not a handoff certificate.

After all prerequisites and exact idle proof have been reviewed:

```
node packages/pipeline-app/scripts/retire-windows-package-pipeline.cjs --owner-file <private-owner-json> --vm-name <original-vm-name> --certificate <new-private-certificate-file> --expect-binding <reviewed-binding-sha256> --retire
```

The original task runs a finite pass under `runner-lock.sqlite`. The helper refuses
while that pass, a queued occurrence, or finite native work remains. It acquires the
existing original exclusive SQL lease and then rechecks the immutable action,
private config, native input descriptor, enrollment and process inventory. Only then
may it disable exactly `Aglit-Package-CD`. It never stops the task or sends signals.
An occurrence racing the disable cannot admit commands through the held original
runner lease. Certification requires positively disabled registration and no native
owner, unchanged config/descriptor and a private immutable certificate.

A private progress record precedes the disable. Any uncertain partial action is
recorded and fails closed; no task is automatically re-enabled and no queue, gate,
state, config, key, source or log is removed. Preserve the partial record for review.
A controlled rollback would enable the exact original task only after new native
owners close and their queue/gate authority is safely transferred back.

The executor must retain the existing runner lease for each actual command and
use this concrete certificate custody. It must independently fetch/recompile the
frozen configuration and script and retain real supervisor receipts. A certificate
alone is not an execution grant, a command success, Windows history import or
pipeline parity. Eglit's old gates, queues and history still need their explicit
companion import into the original Agle pipeline's Windows branch before cutover.

The completed private certificate can then be delivered through the existing
administrator-enrolled, pinned original host-to-guest installer channel. This is
an explicit operation after retirement, using the reviewed standalone artifacts:

```
node packages/pipeline-app/scripts/install-windows-pipeline-handoff.cjs --certificate <actual-private-certificate> --artifacts <reviewed-physical-artifact-directory> --install-guest
```

This source helper has not been invoked by the change. It holds the original
runner/recovery leases and rechecks native snapshot, task, enrollment, descriptor
and operator-file custody before and after every bounded frame. The frozen
installer uses canonical native NTFS custody helpers; it writes only a fixed
private guest handoff receipt and ordered private staging chunks. A partial frame
can be resumed only with the same bytes/hash/binding. It creates no grant and
starts no pipeline. The guest runtime must read the installed receipt through
`readInstalledOriginalWindowsHandoff` and verify its actual installed device key,
kernel user/hardware, and current managed scope before internal adoption.

For the separate, existing Allen Mac operator SSH bridge to original Agle,
`export-windows-pipeline-handoff.cjs --certificate <actual-private-certificate>`
exports bounded actual certificate bytes only while those same original native
leases and current custody remain verified. Its stdout is private transport data:
pipe it directly through the reviewed pinned operator bridge, never to product
logs or previews. The original Agle receiver must independently verify its own
installed identity and retain the exact immutable bytes and delivery receipt.
Neither export nor guest receipt installation imports remote gates/history or
finalizes migration by itself.
