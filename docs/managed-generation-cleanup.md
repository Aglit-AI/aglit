# Managed generation cleanup

Activation hands new work to a verified candidate. Runtime rollout and retirement of prior
generations have separate receipts: live work may keep cleanup pending after a successful rollout.
Preparation is not deployment success: `/__aglit/deploy/prepare` only stages a candidate.

```mermaid
sequenceDiagram
  participant Client as Managed deploy client
  participant Supervisor
  participant Prior as Prior generation
  participant Next as Candidate generation
  Client->>Supervisor: promote exact generation
  Supervisor->>Next: candidate and routed readiness checks
  Supervisor->>Supervisor: activate candidate; persist pending cleanup
  Note over Prior,Next: New work follows candidate; in-flight providers/connections retain their owner
  Supervisor->>Prior: ordinary drain after swap grace
  Supervisor->>Prior: graceful retirement
  Supervisor->>Supervisor: verify process references and listeners absent
  Supervisor->>Supervisor: remove generation-owned bundle/profile; verify paths absent
  Supervisor->>Next: verify active routing again
  Supervisor->>Supervisor: persist complete cleanup receipt
  Supervisor-->>Client: success with complete receipt
```

The control endpoint waits up to two minutes for ordinary drain. Live provider processes,
approval waits, pinned sessions, proxied HTTP/WebSocket connections, and replacement WebRTC
requirements continue to prevent retirement. A deadline never forces those owners to exit.
If retirement, deletion, final health, or receipt persistence fails, the endpoint returns
`409 generation_cleanup_incomplete`, `success: false`, the actual active generation ID,
and a pending `deployCleanup` receipt. The healthy new runtime continues serving; the old
owner continues its in-flight work. The normal reaper can keep making progress afterward.

Retry `/__aglit/deploy/promote` with the same active `generationId` to finish cleanup. It does
not spawn a second runtime or reuse a consumed staging path. The persisted cleanup receipt
contains `generationIds`, `verifiedGenerationIds`, `status`, `completedAt`, and any last error.
Exited generation records remain retained until deletion is verified. Fast Windows clients
recover only `409 generation_cleanup_incomplete` with the exact requested and active generation
IDs, unchanged supervisor PID, matching staged commit/build and fresh coherent main/remote
health. They preserve the pending cleanup receipt and report it separately; an old healthy
alias or arbitrary error cannot prove promotion. Deferred cleanup never authorizes killing
providers or deleting their dependencies. The ordinary reaper continues after activation;
same-generation cleanup is maintenance, not a reason to launch another deployment.

Only generation-owned immutable bundle directories and Electron profiles are disposable.
The canonical installation belongs to the stable controller; it is not a prior-generation
directory. Persistent publisher/controller references into an immutable generation prevent
its deletion. Local development also preserves its executing controller build. Prepared
candidates remain protected and are not swept into ordinary retirement.

Connection accounting preserves the controller's existing own-property layout during service
adoption and retains tracked connections across prototype replacement. Connections admitted
by older controller code before adoption lack this new counter; existing provider, session-pin,
and WebRTC drain guards still apply. The release owner must allow those older connections to
finish before claiming continuity for the first upgrade.

## Release acceptance and disk reclamation

The release owner captures `df -k` for the target volume before and after cleanup and
`du -sk` for the exact prior-generation directories before retirement. Pair those observations
with the complete cleanup receipt, absent prior root/helper PIDs and listeners, deleted
generation directories, and the new runtime's expected revision and health.

Report the exact old-generation allocation removed and observed volume used/free-space delta.
Do not infer correctness solely from `df`: concurrent build caches, APFS clones, snapshots,
and delayed block reclamation can hide or offset the free-space gain. A directory that remains
is a cleanup failure even if unrelated deletions reduce overall disk use. This coding task
does not authorize deployment or deletion of live production generations.
## Pipeline rollback retention

Pipeline-capable supervisors retain the selected previous immutable bundle while still
retiring its processes and disposable profile. `rollbackGenerationId` identifies that
bundle; the generation reports `rollbackBundleRetained`, and the active cleanup receipt
lists `retainedGenerationIds`. A complete runtime retirement receipt must not be reported
as deletion or reclaimed disk space for these deliberately retained bundles. The next
promotion releases the older rollback bundle to ordinary verified cleanup. macOS app-path
markers and Windows supervisor-aware collection protect the selected rollback payload.
Rollback keeps the selected previous bundle and stops the displaced generation's processes. See [device-owned handoffs](development/device-owned-pipeline-handoffs.md). The retired cloud console is not the source for inventory or rollback.
