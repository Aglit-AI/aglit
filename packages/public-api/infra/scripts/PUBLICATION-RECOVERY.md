# Interrupted public API publication

An unfinished four-Worker publication must not be replayed. Keep its capsule,
Wrangler output, source identity, native worker record and selector.

The existing operator may inspect a **partial** activation with:

```
node packages/public-api/infra/scripts/reconcile-production.cjs inspect OPERATION_ID INTENT_SHA256 ORIGINAL_ATTEMPT_ID CURRENT_SOURCE_SHA
```

Run from the registered original Agle public API checkout, using its existing
GUI account and Keychain context. The checkout must be clean at the exact
current source. The command takes the canonical exclusive package lane and a
publication read lease. Inspection performs provider reads; it writes no
receipts or selector and grants no access. A busy lane or any other process
using this checkout refuses inspection. Prefer invoking the Node entrypoint
directly in a task-owned GUI job, without a parent shell referring to the source
root. There is no general ancestor-process exemption.

If the running release is pinned to older command code, a reviewed isolated
operator checkout on the **same original guest** may supply this entrypoint.
Append its exact commit as a sixth argument:

```
node /absolute/operator-checkout/packages/public-api/infra/scripts/reconcile-production.cjs inspect OPERATION_ID INTENT_SHA256 ORIGINAL_ATTEMPT_ID CURRENT_TARGET_SOURCE_SHA OPERATOR_SOURCE_SHA
```

The original private Agle configuration selects the data checkout; the caller
cannot supply a replacement data path. Both checkouts must be clean and pinned.
The receipt/evidence modules, receipt-file reader and dispatch lease protocol
must match byte for byte across them. Recovery calls the original target's
receipt module and uses its original data directory, package lane, publication
lease and provider context. This neither installs the operator checkout as the
runtime nor changes the target's source. Output records both source commits.

Only after inspecting the exact operation and obtaining any required scoped
CLI fallback approval, replace `inspect` with `apply`. This writes an immutable
reconciliation receipt and preserves the original pending selector bytes. It
marks the old operation `reconciled-partial`, **not completed**. It never runs
Wrangler, resumes uploads, rolls back, removes evidence or changes credentials.

Apply requires a closed original worker, positive absence or PID-reuse proof,
no scoped source users, exact unchanged private evidence, verified content and
version for each started step, unchanged unstarted Workers, unchanged secret
bindings, and a final read of all four provider states. The exclusive package
lane and publication lease remain held throughout. Source-use checks are
bounded process/working-directory checks; they do not claim to enumerate every
historical descendant unrelated to this checkout.

If local reconciliation stops after capturing the selector or writing its
receipt, inspection reports `selection-captured` or `receipt-prepared`. An
explicit apply can finish that same local selector transition only after fresh
full proof and validation of the existing immutable bytes. It never overwrites
those captures. Unknown files, changed evidence or uncertain provider outcomes
remain held.

The ordinary completed-release verifier rejects a reconciled partial operation.
A later new-source publication must match the reconciliation's exact four
provider states before creating a new operation and uploading its own bundles.
That new publication still needs all four uploads and normal verification.

## Authorized CLI publications

A CLI fallback has no Package CD attempt journal. From its original frozen build
checkout, the explicit CLI recovery command uses current native process/cwd
quiescence under the publication lease, without inventing a historical job/PID:

```
node packages/public-api/infra/scripts/reconcile-cli-production.cjs inspect OPERATION_ID INTENT_SHA256 OPERATOR_SOURCE_SHA
```

The operator source must be clean and integrated. Preserve the original pending
selector, capsule and bundles while updating recovery code in that same checkout.
The command authenticates retained source descriptors against the original Git
revision, verifies every uploaded bundle/version and unchanged secret bindings,
and verifies every unstarted Worker remains unchanged. Other users of the source
or a busy publication lease refuse recovery. It cannot run as a Pipeline job.
After inspecting the outcome, use `apply` with the same arguments to retain an
immutable `reconciled-partial` receipt. No uploads, ingress, credentials or runtime
identities change. The subsequent ordinary new-source publication still uploads
and verifies all four Workers. Never claim reconciliation alone is a release.
