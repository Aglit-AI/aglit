# Pipeline host producer admissions

A host recipe authorizes a fixed native producer policy without authorizing a wildcard source revision. The private recipe pins its canonical repository and master branch, original targets, build flavor, public input hashes, publisher policy, recipe ID and increasing policy revision. Changing policy bytes under an existing ID/revision is rejected. An older configured policy revision cannot replace a newer recorded revision.

The source observer obtains the actual master commit and Git tree from the canonical GitHub API. On supported native macOS storage it writes an exclusive protected admission binding those values to the recipe digest. Admission is configuration evidence; ordinary build input admission, compilation, signing and native artifact verification still run. Public observations contain identifiers and digests, never private paths, signer names, Keychain profiles or credentials.

```mermaid
sequenceDiagram
  participant GitHub
  participant Native as Native source observer
  participant State as Pipeline state
  participant Builder as Native build worker
  GitHub->>Native: Canonical master commit and tree
  Native->>Native: Freeze private recipe admission
  Native->>State: Sanitized admission and fresh observation
  State->>State: Validate digest and original targets
  State->>State: Atomically freeze current-master admission on build job
  State->>Builder: Genuine leased job with frozen admission
  Builder->>Builder: Read exact protected admission; verify commit/tree
  Builder->>Builder: Existing inputs, compiler, signer and artifact gates
  Builder->>State: Sealed release digest and original admission digest
```

`hostProducerRecipeId` explicitly selects recipe mode for a host build. The canonical private command admission derives the digest from its stored observation; clients cannot supply an admission. Both the global current-master projection and the native platform observation must be fresh and match the requested source. The build is queued for the native runner even when GitHub dispatch is configured. A recipe job with missing or invalid native evidence cannot fall back to a historical static producer.

Existing static exact-revision producers remain available when the selector is omitted. Host installer builds may select an original registered device on either stage; building does not activate an installer or change deployment cohorts. Existing deploy, promotion, guest sanity, host acceptance and approval gates remain authoritative.

The sealed host release retains the complete frozen reference, and the successful build receipt echoes its digest. Promotion and acceptance use that same sealed binding. Advancing master or changing the current recipe does not reinterpret an admitted job or signed artifact. Explicit private recipe-digest revocation prevents later materialization and promotion. Signed-cache identity includes the stable recipe digest, allowing equivalent-source reuse without incorporating the per-commit admission digest or rewriting signed bytes.

Admission storage never overwrites conflicting records or evicts unknown ownership. It stops at its bounded inventory limit. Original records referenced by unresolved work remain preserved. Native Windows recipe storage is disabled until Windows owner/SID and DACL custody have a qualified adapter; historical exact Windows producers retain their existing path. Configuring a recipe does not qualify a Windows producer or enable Full CD.

This admission protocol is separate from automatic rollout policy. It adds no scheduler and does not enable guest-desktop automatic deployment. Host CD must separately use the existing durable Pipeline scheduling path and retain canary, acceptance, same-artifact promotion and production sanity gates.
