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
- **Session → commits:** the commit trailer `Codex-Thread-Id` matched to `nativeCodexHistory.threadId`.
- **Human message:** a user timeline message whose `metadata.source` is a person (`p1_chat`, `queued_user_message`, `native_user_input`, `waiting_user_reply`, `tool_rejection_reason`, `approval_oversight_decision`). Todo automation, manager follow-ups and agent coordination are excluded.
- **Correction:** a human follow-up matching a keyword rule (no, not, wrong, still, broken, again, instead, undo, …). This is a rough heuristic, so treat it as directional.
- **Excluded:** scheduled (`time`/`scenario`) tasks, duplicates, and resolution `other`.
- **Scripted batch:** 10 or more tasks created in the same hour, reported separately.

## Caveats

- **Trailer coverage gates the shipped rate.** Agent commits only carried `Codex-Thread-Id` reliably on Nov 15–18, 2026, with about 5–17% coverage from Nov 20. Days below `--min-coverage` are left out of the shipped rate, so models used only on those days show `-`. Restoring the trailer on every agent commit is the prerequisite for comparing models.
- **Not randomized:** each model was used in a different period, so differences also include changes in the app and in the work.
- **Two people:** requests come from two people, one of them about 70%.
- **One profile per run:** each device keeps its own Staging data.
