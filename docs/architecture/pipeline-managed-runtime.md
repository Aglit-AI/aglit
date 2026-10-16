# Pipeline managed VM releases

The host application owns VM setup, adoption and local display. Its implementation
and native release remain in `packages/host-app`. Pipeline never provisions a
replacement VM to deliver an application update. Existing managed guests retain
their registered physical host, device key, accounts, profiles and native shell.

Pipeline desktop builds have three explicit modes:

Select the deployment component separately. **Host app** admits the ordinary
shared customer installer and updates the original physical host through its
authenticated native handoff. It never reports the installed host source as a
guest generation. **VM app** uses the native, managed-shell or managed-runtime
mode below. Host builds reject managed VM modes and native-baseline inputs;
VM runtime baselines reject host installer candidates.

| Mode | Artifact | macOS admission |
| --- | --- | --- |
| `native` | Existing standard installer ZIP | Aglit Developer ID, hardened runtime, strict signature, Gatekeeper and notarization ticket |
| `managed-shell` | Private managed guest ZIP with an enrolled runtime verification key | Aglit Developer ID, hardened runtime and strict signature; no notarization submission or Gatekeeper-policy change |
| `managed-runtime` | Signed, bounded application code archive | Ed25519 signature, exact native baseline and unchanged controller/publisher |

Windows shell builds preserve the configured Authenticode or explicitly allowed
unsigned Windows policy. Windows runtime admission verifies native ACLs and holds
native non-reparse handles through launch. POSIX mode/uid emulation is insufficient.

The public host installer continues to use its existing notarization gates. A
`signed-managed-vm` receipt is accepted only by the explicit managed Mac path;
ordinary installer admission rejects it. Private release repositories stay private.

## Baseline and activation

For a runtime build, the operator selects one successful native or managed-shell
release of the target platform. The backend freezes its release ID, source, receipt
digest and admission mode into the job. The runner validates the actual retained
archive and obtains its enrolled public key and native fingerprint. The protected
private release key remains on the builder. Only its public key enters a shell.

Source classification rejects native, dependency, controller and packaging changes
before runtime compilation. Final compiled controller and publisher comparison is
mandatory even if the source classifier permits an update. Failure requires an
explicit new shell build; there is no silent native rebuild or unsigned fallback.
Changes confined to the separate host, mobile, public API or web applications do
not invalidate a VM shell. Shared dependencies and the root lockfile remain native
boundaries, and the compiled comparison still verifies the actual shipped closure.

```mermaid
flowchart LR
  A[Pipeline runtime build] --> B[Verify selected native baseline]
  B --> C[Compile application code and sign manifest]
  C --> D[Seal private runtime candidate]
  D --> E[Configured release workflows]
  E --> F[Verify original host and guest device key]
  F --> G[Verify installed native fingerprint]
  G --> H[Stage signed code in guest profile]
  H --> I[Prepare and verify candidate generation]
  I --> J[Compare and swap active generation]
  J --> K[Verify exact serving revision and health]
```

Runtime files live beneath the original guest profile's
`deploy/runtime-releases` directory, outside the signed application bundle. Native
Node, dependencies and scripts bind to the immutable installed shell. Pipeline
does not patch or re-sign that shell, reset TCC, alter quarantine/Gatekeeper, or
transfer an employee's identity to another physical host. Existing provider drain,
rollback and generation retirement remain supervisor-owned.

All registered managed Mac and Windows guests use the same contract. Every target
must have the selected shell baseline; mismatches stop before activation. Native
baseline releases stay pinned while a retained runtime candidate references them.
Failed incoming artifacts remain available for diagnosis in their owned namespace.
There is no Git update feed, Git pull, public pointer or embedded operator credential.

Measure build request-to-admission and deployment request-to-serving separately.
Keep workflow waiting time visible. Compilation, a signed manifest or an admitted
shell is not proof of a live runtime update or of the five-minute target.
