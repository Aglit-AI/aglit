# GSD index

A content-free, non-pairwise way to compare models on real Aglit work: how much
gets done, and how often a person has to step in. Each task runs once with one
model, so this needs no parallel runs and grows with usage.

Run it on any device with an Aglit desktop profile (read-only; prints aggregates,
never task or message text):

```bash
python3 scripts/diagnostics/gsd-index.py
```

Options: `--profile DIR` (default: the Mac Staging Computer Use profile),
`--by family` (split by dominant tool family), `--min-tasks N`.

## Metrics

| Metric | Definition | Why |
| --- | --- | --- |
| **Minutes per intervention (MPI)** | Agent active minutes ÷ human touches. Gaps over 5 min are counted as waiting, not work. | The agent version of self-driving's "miles per disengagement". |
| **Fire & forget** | Share of tasks done with zero human touches after the request. | The pure-autonomy headline. |
| **GSD** | Share of tasks done with ≤2 human touches. | A tolerant "it got done" rate. |
| **Ghost rate** | Share of tasks not done that got zero touches: silent failures. | Keeps MPI honest. A model that does nothing never needs an intervention. |
| **t50 to done** | Kaplan-Meier time until half of tasks are done. Open and cancelled tasks are censored at their age. | Uses every task without an age cutoff. |

Always read MPI next to the ghost rate. In November 2026 gpt-6-luna had the best
MPI (60) and a 95% ghost rate (median 2 tool calls per task).

## Definitions in the data

- **Task:** a `tasks` entry in `storage-v2.sqlite` joined to its session's
  `session-config.json`; the model is `providerSettings.chatModel`.
- **Done:** status `completed` with resolution `completed` or `merged`.
  Duplicates and `other` are excluded, and scheduled (`time`/`scenario`) tasks are skipped.
- **Human touch:** a user timeline message whose `metadata.source` is a person
  (`p1_chat`, `queued_user_message`, `native_user_input`, `waiting_user_reply`,
  `tool_rejection_reason`, `approval_oversight_decision`), excluding the first request.
  Todo automation, manager follow-ups and agent coordination are not touches.
- **Scripted batch:** 10 or more tasks created in the same hour. Reported separately from organic use.

## Caveats

- **Not randomized:** each model was used in a different period, so model
  differences also include changes in the app and in the work.
- **Approximate done time:** there is no `completedAt`, so it is approximated by
  `latestRunFinishedAt` or `updatedAt`.
- **No cancel reason:** bulk cleanups look like abandonment, which is why
  done-rate alone is misleading.
- **One profile per run:** each device keeps its own Staging data.

A per-task outcome record would remove most of these: written when a task
reaches a terminal state, with the model, `completedAt`, cancel reason, touch
counts and active time.
