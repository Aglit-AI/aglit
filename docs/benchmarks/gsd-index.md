# GSD index

A non-pairwise way to compare models on real Aglit work: **does the work ship,
and how much human effort does it take?** Each task runs once with one model, so
this needs no parallel runs and grows with usage.

Run it on a device that has both an Aglit desktop profile and the monorepo
checkout the sessions committed to. It is read-only and prints aggregates only:

```bash
python3 scripts/diagnostics/gsd-index.py
```

Options:
- `--profile DIR`: the profile to read (default: the Mac Staging Computer Use profile).
- `--repo DIR`: the checkout (default: `~/Projects/monorepo`).
- `--min-coverage 0.6`: see the caveats below.
- `--min-tasks N`: hide groups smaller than N.

## Metrics

| Metric | Definition | Why |
| --- | --- | --- |
| **Shipped to master** | Share of code sessions (≥20 code tool calls) with at least one linked commit on `master`. | The only objective outcome Aglit records. |
| **Human chars / shipped session** | Characters people typed after the first request, per shipped session. | Human effort spent per result. |
| **Corrections share** | Share of follow-up messages that say the agent got something wrong. The rest are new requests, go-aheads or status checks. | Only repairs count against the model. Steering is the person getting more value. |
| **Agent min / correction** | Agent active minutes ÷ corrections. Gaps over 5 min count as waiting, not work. | How long the agent works between mistakes. |
| **Ghost rate** | Share of sessions not done, not shipped, with zero follow-ups: silent failures. | Catches models that look autonomous by doing nothing. |

## What was tried and dropped (November 2026, Agle Staging)

- **Fewer human touches = better.** Dropped. Sessions that shipped had about 2× more follow-ups and 3× more corrections than those that didn't: people engage with work that's going somewhere. Raw touch counts and fire-and-forget rates reward ignored work.
- **Task "done" status.** Dropped. In the reliable window, 46 code sessions shipped without their task marked done, and 12 were marked done with no commit.
- **Reverts.** Dropped. 0 of 735 linked commits were reverted; work is fixed forward.
- **Minutes per intervention alone.** Dropped. gpt-6-luna had the best MPI and a 95% ghost rate (median 2 tool calls per task).

## Definitions in the data

- **Session → model:** `providerSettings.chatModel` in each session's `session-config.json`.
- **Session → commits:** Codex-Thread-Id matched to nativeCodexHistory.threadId, or Aglit-Chat-Id matched to the chat session directory ID. Legacy Chat-Session-Id remains supported; duplicate matches count once.
- **Human message:** a user timeline message whose `metadata.source` is a person (`p1_chat`, `queued_user_message`, `native_user_input`, `waiting_user_reply`, `tool_rejection_reason`, `approval_oversight_decision`). Todo automation, manager follow-ups and agent coordination are excluded.
- **Correction:** a human follow-up matching a keyword rule (no, not, wrong, still, broken, again, instead, undo, …). This is a rough heuristic, so treat it as directional.
- **Excluded:** scheduled (`time`/`scenario`) tasks, duplicates, and resolution `other`.
- **Scripted batch:** 10 or more tasks created in the same hour, reported separately.

## Caveats

- **Trailer coverage gates the shipped rate.** Agent commits only carried `Codex-Thread-Id` reliably on Nov 15–18, 2026, with about 5–17% coverage from Nov 20. Days below `--min-coverage` are left out of the shipped rate, so models used only on those days show `-`. The helper now adds Aglit-Chat-Id from AGLIT_SESSION_ID for every provider and keeps Codex-Thread-Id when available. The supported commit-via-leader.cjs forwards the chat environment; raw SSH does not. Historical missing attribution is not backfilled.
- **Not randomized:** each model was used in a different period, so differences also include changes in the app and in the work.
- **Two people:** requests come from two people, one of them about 70%.
- **One profile per run:** each device keeps its own Staging data.

## In the app: Performance → Evaluation

The Tasks page Performance button opens a dialog with **Evaluation** (this index) and
**Health** (devices, employees) tabs. Evaluation compares by model + effort, model, or employee. Chats interrupted
by system failures such as crashed or restarted runs are excluded from the comparison. Each computer
answering `fleet_health` returns `model_benchmarks`: raw counters for chats active in the
past 7 days, grouped by the model that produced most output tokens and the effective
reasoning effort (session override → legacy session setting for unmanaged agents → agent
default → "Provider default"). The dialog sums groups across computers, then shows rates.
A linked task is required for a GSD score on the scoreboard and the daily chart.
The scoreboard shows the chat and task counts alongside scores, so small samples are visible.
A chat whose model changes still counts once. A task moved to another employee can
have separate source and destination chats.

| Metric | Source |
| --- | --- |
| Tasks completed, satisfaction | Linked task status/resolution; 👍/👎 from the review rating in `resolutionNote` |
| Questions, approvals per chat | `chat_session_usage_events` (`question`, `approvalRequested/Approved/Rejected`) |
| Quit with open todos | `stoppedOpenTodos`: an ordinary (not failed) turn ended with open todos, raised when the pending-todo reminder is queued |
| Stopped by a person | `stoppedTurn`: lifecycle set to `stopped` during a running/awaiting-input turn |
| Working time | `chat_session_turn_time`: turn wall time minus time awaiting a person |
| Todos given up | `todo-list.json` cancellations except `no_longer_needed`; reopened todos shown alongside |
| Tokens, cost | `chat_session_model_usage`; cost only for priced models |
| Tool failures, system failures | usage events; failed turns and failed/recovered/restarted runs (not counted against the model) |
| Incidents | Recorded incident total with high- and low-severity counts, grouped by the model captured in the originating chat or task at the time of recording |

Use `p1_system` with `action: record_incident` in the originating chat or task. Provide a brief `summary` and either `severity: high` (serious impact) or `severity: low` (limited impact). The runtime captures the chat, linked task if any, model, and registered project. **Projects → Incidents** shows the selected computer's recent project incidents with model and severity filters and a link back to each source chat. Evaluation sums explicit records from reporting computers. Cross-chat causal attribution requires a verified link to the task and session that caused the incident.

Counters started Nov 23 2026; turn time, model quits and person stops start with the
release that added this tab, so early numbers cover fewer turns than chats.

Evaluation source also returns git_measured_sessions, linked_commit_sessions and shipped_to_master_sessions. Repository access failures remain unknown and are excluded from git_measured_sessions. These counters do not change the existing Evaluation score or display. The diagnostic's --commit SHA option prints per-commit trailer coverage and matched sessions.
