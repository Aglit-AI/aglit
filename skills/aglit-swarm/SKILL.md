---
name: aglit-swarm
description: Plan, dispatch and monitor independent Aglit employee tasks with the CLI. Use for batch queues, handoffs, throughput, interventions, stalled workers and delivery reconciliation.
---

# Coordinate an Aglit swarm

Run `aglit tasks swarm --help` for report semantics. Use the selected environment's launcher throughout. Keep mutations on the registered source, within the user's authorization. A request for analysis alone is read-only.

## Partition by deliverable

- Establish one canonical project, group IDs and controller. Read `aglit employees list --capacity --json`, `aglit tasks groups --json`, and the existing queue and assignments before dispatch. Preserve explicit owners and holds. Zero denies new admissions. An omitted cap imposes no limit at that scope.
- Give each independent output one writer. Separate shared dependencies and assign one integrator for common files. When multiple jobs fail at the same boundary, isolate the shared fault before creating more jobs.
- Include a stable site, phase, key, exact output path, input revision, acceptance checks and a stopping condition in each packet. Ask for a final receipt with changed paths, evidence, unresolved checks and output digest. Leave private evidence on authorized devices.
- For a new owner or a recently broken share, verify a single authorized output on the source before scaling. Compare canonical bytes after close. A read from the writer's own cache proves little.

## Let the scheduler refill

Use `aglit tasks place --file PLAN.json --json` to preview eligible placement. For a batch use `aglit tasks queue --name BATCH --status import --file MANIFEST.ndjson --json`. Inspect the paused import. Start once with `--status start --source-session PROJECT_CHAT_UUID` when authorized. Keep retries on the original batch and unchanged manifest. Use the task completion hook only for work that requires verified closure.

## Work the exceptions

1. Run `aglit tasks swarm --team-concurrency-id GROUP --minutes 60 --json`. Compare covered windows only. Track completed tasks, interventions per completion, review backlog and active tasks without a live lease. Use `questions` to find open input on active tasks. Leave paused questions alone. Compare first submissions for review with accepted completions. Distinguish requests for help from follow-ups sent. Inspect owner coverage before drawing fleet conclusions.
2. For queues use `aglit tasks queue --name BATCH --search blocked --json`. For active tasks list the same group with `--status active`, following cursors. Use `aglit tasks get TASK_ID --employee OWNER --capacity --json` on a selected exception. Respect intentional pauses, review and approval.
3. On a send timeout check `aglit chats receipt --employee OWNER --request-id REQUEST_UUID --json` when a request ID exists. Otherwise inspect the original assignment and chat. Do not submit a replacement while acceptance is unknown. Answer one concrete question in the existing task if authorized.
4. If delivery is missing, stale or conflicting, preserve both versions and leave the output unverified. Pause affected admissions only when authorized. Do not retry the writer, release a hold or change access to improve the numbers.
5. Classify old assignments with the project coordinator. Preserve review work. Preview `aglit tasks park TASK_ID --employee OWNER --dry-run` for a capacity wait that should stay in Backlog. Cancel only confirmed obsolete work with an explicit reason. Check the original owner and run after any mutation. Never infer duplication from age, a pause, or missing sync.
6. Compare delivered outputs against the requested scope, then review quality independently and check integration. Reconcile one receipt per key. Count unresolved outcomes separately even when all runs succeeded.

This workflow adapts independent work partitioning and separate acceptance and quality checks from [Superpowers](https://github.com/obra/superpowers). Aglit owns placement, permission checks, queue state and recovery.
