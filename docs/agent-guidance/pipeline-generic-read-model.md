# Pipeline execution reads and logs

The Pipelines product reads one generic definition/run/step-attempt model. Definitions identify a configured target as `runner:target`; page aliases group the actual execution package. Pipeline and Team pages therefore reference the Public API execution. Display registration does not grant runner or operator access.

Package CD's existing report/control protocol remains compatible. Current report phases can describe an observed status before an execution is available; the adapter never fabricates a run UUID, command attempt, exit code or log for an old phase snapshot. Legacy native jobs and their existing read-only history remain intact behind the compatibility boundary.

```mermaid
sequenceDiagram
  participant Runner as Target worker
  participant KV as Existing private KV
  participant API as Operator API
  participant UI as Pipelines
  Runner->>KV: Bound run detail, compact index, then current pointer
  Runner->>KV: Bounded redacted command log packet
  UI->>API: Authenticated pipeline/run/log read
  API->>KV: Bounded exact keys or scoped cursor page
  API-->>UI: Validated execution or explicit unavailable result
```

Each real target cycle freezes its native run UUID and `createdAt`. Each actual package command gets a distinct native step-attempt UUID; a retry adds an attempt rather than overwriting the previous command outcome. Publication uses `pipeline-run:<runUUID>`, a compact `pipeline-run-index:<pipelineId>:<13-digit reverse createdAt>:<runUUID>` record, then `pipeline-current:<pipelineId>`. This order and per-target producer serialization avoid intentionally publishing a pointer before its detail. KV remains eventually consistent: a mismatched pointer/detail/source is unavailable until a coherent observation arrives. The API is not a transactional compare-and-swap.

Only native-captured, redacted, versioned packets can provide logs. The bounded log key is derived from run and step-attempt UUIDs. No request supplies a filesystem path or remote log URL, and the global private `runner.log` is never served. The API verifies runner, target, source, run, attempt and log reference before returning text. Sequence cursors return only newer retained chunks and declare truncation. Missing old logs are unavailable, not an empty successful command.

Human reads reuse the consolidated authenticated operator boundary. Windows execution/log ingress uses the existing Eglit bearer credential and remains limited to its two registered Desktop/Host targets and declared stages. Unknown inputs, oversized or malformed JSON, stale current pointers and changed bindings are rejected before writes. Producers serialize pending publications before releasing their held package lane. Packet publication is best effort and cannot change or replay a package command's exit outcome.
