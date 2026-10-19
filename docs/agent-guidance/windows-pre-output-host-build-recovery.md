# Original Windows host build recovery

An expired original Eglit host-controller build may have a finished failed
manifest but no `hostOutputPlan`: native lane preparation failed before producer
output preparation. This is distinct from an admitted installer or interrupted
compiler. Do not edit its state, remove its manifest, or queue a duplicate.

The host-app history exposes **Reconcile stopped host build** for the original
Eglit build. The backend requires the current qualified Windows build/command
pair and routes an empty-device inspection to that native build listener. Mac
builds retain their existing inspection and output-plan requirements.

```mermaid
sequenceDiagram
  participant UI as Pipeline host-app history
  participant State as Pipeline state
  participant Listener as Original qualified Windows build listener
  participant Worker as Owned inspection worker
  participant Native as Windows native custody
  UI->>State: Reconcile exact original job and updatedAt
  State->>Listener: Claim inspection with original source and Windows platform
  Listener->>Worker: Owned execute-build child and supervised lease
  Worker->>Native: Verify original host/SID, current task/listener occurrence
  Worker->>Native: Verify original finished pre-output manifest and closed owner
  Worker->>Native: Verify absent job outputs, candidate, release and source locks
  Native-->>Worker: Read-only native facts
  Worker->>State: Receipt with original listener ticket and occurrence
  State->>State: Recheck exact target version and live qualified pair
  State-->>UI: Original attempt failed; artifacts preserved
```

`hostBuild.outputPlanSha256` is null only when `preOutputFailure` is true,
the original build has exactly Eglit's device ID, and the native worker verifies
the strict pre-output manifest. A Mac build, output plan, provenance file,
compiler output, live original owner, unknown process, source lock, candidate,
sealed release, changed manifest/profile, or mismatched listener occurrence
refuses this path. Native checks cover the original short Windows host source
and prior source-layout paths. The private handoff ticket is checked against the
verified listener stage and stripped before storage/projection.

The collector never mutates a scheduled task, registration, identity, credential,
VM, process, source checkout, manifest or artifact. The backend applies the
receipt only under the same original job version and expired lease. A new
managed VM shell build is a separate normal request after this reconciliation.
