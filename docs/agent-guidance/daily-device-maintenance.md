# Daily device maintenance

`default-device-tasks.ts` defines one system task per registered desktop device,
keyed `daily-device-maintenance:<deviceId>`. The elected production scheduler seeds
it through the existing TaskService registry. Development runtimes do not seed it.
Missing identity or a registration error defers seeding while ordinary recovery
continues. Registration is single-flight and leaves existing tasks, including user
pauses, completed tasks and customized schedules, untouched.

The default runs daily at 03:00 in the device timezone, with existing scheduler
catch-up on next availability. It uses the existing durable run admission and claims;
it does not create OS cron entries or a second execution system. Its p1_chat workflow
uses a new task-run session and keeps native tool approval enabled.

```mermaid
flowchart TD
  A[Elected scheduler lease] --> B{Production and registered device?}
  B -- Yes --> C[Find system task by device key]
  B -- No --> R[Continue ordinary recovery]
  C --> D{Task already exists?}
  D -- Yes --> E[Preserve task and user edits]
  D -- No --> F[Create code-defined daily task]
  E --> R
  F --> R
  R --> G[Existing schedule and durable run admission]
  G --> H[p1_chat on owning device with native approvals]
  H --> I[Measure, recheck ownership, maintain, retain evidence]
```

The objective and [computer cleanup skill](../../codex-skills/aglit-computer-cleanup/SKILL.md)
require allocation attribution before speculative cleanup. Mutations require fresh
canonical ownership; active, paused, dirty, protected and ambiguous resources remain
preserved. Generation cleanup uses the supported collector and its pin/lease checks.
Tabs, PTYs and captures use exact native lifecycle controls. Scoped informational
dialogs may be dismissed only when verified obsolete and task-owned. Routine OS
updates require explicit authorization, a complete fresh idle check and disk headroom;
major upgrades and unsafe reboot are deferred. Unsupported capabilities remain open.

Before cleanup, the read-only registered-worktree census represents every registration,
including missing, locked and budget-exhausted paths. It reads actual checkout-local
sparse rules and materialized media roots. It leaves ownership, eligibility and unmeasured
allocation unknown. The cleanup skill requires a complete per-registration ledger as a
fallback when the helper is unavailable; no failed or protected row may disappear.
Fresh canonical owner/run/merge/dirty/protection checks still precede each mutation.

The allocation helper records at most eight known scopes with three-second probes,
32 retained samples and a one-MiB ledger bound. It rejects resolved disk/home aliases
and Git-contained ledgers, preserves foreign files, and makes volume/device mismatch
comparisons unknown. Per-directory allocation is nonadditive on APFS. A free-byte
delta across a sampled interval is not proof of what was reclaimed.

Focused registration and ledger tests verify these implementation boundaries. Actual
scheduled device execution, protected-resource preservation and physical reclaim must
be validated separately on the product. Registration tests do not prove those outcomes.