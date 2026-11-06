# Fast proof-hint comparisons

Use the installed native MCP server and supported `p1_task create/run/get_run` actions. Agents can have `p1_chat` disabled; never change their permissions or call it directly to force a trial through. The helper creates unscheduled tasks with the maintained caller's default assignment, verifies that assignment, observes provider capacity, and records bounded activity for artifact review.

Create a task-local plan outside source:

```json
{"trials":[{"id":"ui-baseline","employeeId":"assigned-agent","task":"Inspect one authorized real UI interaction in an owned background tab.","hint":"Show the control and changed result with identifying context."}]}
```

For readback of an existing owned experiment, include both its actual `taskId` and `runId`; such entries are never dispatched again. All trials in a batch must belong to the current maintained caller. A fresh task uses the caller's canonical default sequence, with no execution-context or approval overrides.

Provide a local transport JSON with `command` and `args` for the installed MCP stdio server. Use its real assigned agent and an existing owned session context. A managed SSH command may launch that installed server on an authorized healthy agent. Resolve the registered host and installed paths through the maintained setup; do not copy credentials, guess a session, widen an allowlist or replace a failing runtime. The transport configuration stays outside source and is not copied into receipts.

```sh
node scripts/qa/proof-hint-batch.mjs prepare /absolute/plan.json /absolute/batch
node scripts/qa/proof-hint-batch.mjs dispatch /absolute/plan.json /absolute/batch CURRENT_CALLER_AGENT /absolute/transport.json
node scripts/qa/proof-hint-batch.mjs collect /absolute/plan.json /absolute/batch CURRENT_CALLER_AGENT /absolute/transport.json
```

`prepare` uses zero transport calls. Connection and individual calls have 12-second limits. `dispatch` creates and starts up to eight bounded experiments serially; it does not wait for provider completion. Server admission and approval still apply. `collect` saves bounded `get_run` activity, writes `review.json`, and closes the transport. Run it again after activity advances; it leaves no polling process.

Receipts are saved before create/run side effects. An unknown outcome stops further dispatch; reconcile it through the stored task/run/requested-execution IDs and actual authorized task readback before changing its state. Never reset the receipt or repeat an uncertain operation blindly. A created trial waiting for capacity can resume without being created again. Changing the task or hint requires a new plan/output directory. Legacy chat-only receipts have no task run IDs and cannot establish results with this interface.

Inspect persisted todos and the exact delivered artifacts after collection. Assistant statements, task-status receipts, queued requests and tool summaries remain unscored. Check visible outcome, identifying context, phone readability and original access. Open only the relevant owned artifacts; keep raw transcripts/media out of source.

Live validation on October 9: the old SDK preflight timed out without dispatch. The installed Miki MCP transport subsequently connected in roughly 1–2 seconds; supported task calls took roughly 40–330 ms. This corrected helper created and started UI-D1, then collected its actual provider activity. UI-B1/B2 and UI-C1/C2 were run through the same supported native interface. See the skill's versioned UI results for artifact judgments; transport success is not proof quality or product acceptance.

Use focused syntax checks and real authorized task readback. Repository guidance prohibits adding automated test files or test runners; the earlier test file was removed.
