# Email routing storage and runtime recovery

Inbound email routing uses the shared storage worker and storage-v2.sqlite. Routes are operational records; tool-use files are audit evidence and are never read to find a routing destination or a pending approval.

## Recipient introductions

An introduction uses the existing email-trigger task's recipient policy. The sender alias must be verified on the owning mailbox; there is no fallback to the shared mailbox address. A supplied chat must already belong to that recipient in the same agent and workspace. The outbound introduction does not count as an inbound reply.

A repeat request returns the saved receipt. If a send may have happened but the receipt is missing, check Sent by Internet Message-ID before recovery; do not resend on a timeout alone.

## Access paths and authority

- email_relay_routes records the owned session, agent, Gmail thread, normalized subject, relay target and update time. Thread and subject indexes narrow candidates.
- email_relay_references maps bounded message references to sessions through its composite primary key.
- Pending approval status comes directly from committed storage_entries in the tool-approvals namespace. A partial expression index finds a session's current pending approvals within 72 hours; manual waits use a separate indexed lookup and do not expire, matching the approval service. Approval resolutions and tombstones immediately change routing across API processes; routing maintains no approval or negative-result cache.
- Queries return at most 32 candidates and accept at most 100 references. Subject matching can evaluate multiple sessions with that subject, but never unrelated tool histories. The sender restriction from an intro receipt and suppression of the original inbound message remain mandatory.
- Route replacement, reference replacement and deletion are atomic. An older import cannot overwrite a newer operational route. Reads follow earlier approval writes in the worker queue.

```mermaid
sequenceDiagram
  participant Mail as Mail poller
  participant Router as Email relay service
  participant Worker as Shared SQL worker
  participant DB as SQLite WAL
  Mail->>Router: Inbound thread, subject and references
  Router->>Worker: Indexed candidate query
  Worker->>DB: Routes + committed pending approvals
  DB-->>Router: Bounded owned session candidates
  Router->>Router: Reject original inbound and unauthorized intro sender
  Router-->>Mail: Existing session or no route
```

## Legacy migration

The first lookup imports only agents/<agent>/sessions/<session>/email-relay-target.json. Directory enumeration and metadata reads are asynchronous. Every 128 visited sessions, route records and a lexical cursor commit together. An interrupted import resumes after the last committed cursor; malformed or missing metadata is skipped and other IO failures are retryable. Once the completion marker commits, new service instances query SQL without enumerating legacy sessions. Existing per-session target files remain compatibility exports for older outbound readers. Deployments must use the new writer for active email-routing owners; an older process writing only compatibility files does not update the SQL route.

## Recovery release identity

The runtime supervisor persists lastPromotedGeneration separately from live process records. Promotion updates it and retirement retains it. State loading seeds the marker from an existing active generation for older state formats. Missing-active recovery selects the latest promoted immutable bundle even after dead process records have been pruned. A selected missing bundle must fail launch validation; it must not silently select an older canonical installation.

## Focused verification

Run node --test --test-concurrency=1 scripts/test/email-routing-sql-recovery.test.cjs with TypeScript available (or AGLIT_TEST_TYPESCRIPT_PATH pointing to its package). The harness checks query plans against over 10,000 unrelated routes, approval resolution and expiry, rollback, checkpointed import with a tool-history read trap, cross-process writes through the real worker, and release selection after process retirement. The focused email relay tests cover original-message suppression, restart routing, approval changes and sender restrictions.

## Deployment consistency

The repository-root `pnpm run deploy` invokes managed rollout. Managed rollout archives checkout HEAD by default, or `AGLIT_DEPLOY_SOURCE_REVISION` when explicitly selected, and uses that revision for deployment scripts and support helpers. Launcher HEAD is recorded separately in provenance. This prevents an older launcher from replacing the release adapter while keeping incompatible newer helpers. Dirty checkout files do not enter the release archive. Runtime-only deltas still require a compatible signed resource baseline; a full managed bundle transfer preserves the signing and promotion gates when repairing an obsolete baseline.

Routing eligibility is evaluated across indexed keyset batches of at most 32 candidates. Rejected sender or original-message candidates do not truncate later eligible thread, subject, or exact-reference matches. Pending thread matches retain priority over persisted reply fallback and nonpending thread routes.
