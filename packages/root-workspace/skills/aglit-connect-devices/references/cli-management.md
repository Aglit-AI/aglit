# Manage access and employee work from the CLI

Run the CLI on the original enrolled computer with its matching running Computer Use runtime. Select Staging with `aglit-staging`, source Dev with `aglit-dev`, or use the installed `--environment` selector. These commands require compatible versions; check `--help` before use. Source validation does not establish adoption by an older published package.

## Anywhere Access

```sh
aglit access status --json
aglit access enable
aglit access disable
```

The existing `aglit enable` and `aglit disable` aliases remain supported. Changes affect the selected local installation. Sign-in, local approval, OS permissions, security codes, and existing device authorization still apply. Do not disable a shared control computer merely to test this command.

## Find employees and their tasks

```sh
aglit employees list --json
aglit employees list --capacity --json
aglit tasks list --limit 20 --json
aglit tasks list --employee EMPLOYEE_ID --status active --search 'review' --json
aglit tasks get TASK_ID --employee EMPLOYEE_ID --json
```

Use fresh exact employee IDs from the authorized roster. `self`, `teammates`, partial results, and unavailable devices retain distinct meanings; missing capacity is unknown. Capacity reads do not reserve a device. Task reads default to the original local computer; an explicit other employee uses the signed private-device task channel. `tasks get` reads canonical details without starting work. Continue pagination with the returned cursor and identical filters; local pages use `nextCursor`, remote pages use `next_cursor`.

## Read or replace an employee’s soul

An employee’s **soul** is its saved system prompt: the standing instructions that guide its behavior.

```sh
aglit soul get > soul.md
aglit soul set --file soul.md
aglit soul get --employee LOCAL_AGENT_ID --json
```

Without `--employee`, the installed local employee is selected. `get` emits exact saved text unless `--json` is supplied. Review the regular UTF-8 file before replacing the prompt: at most 16,000 characters, including newlines; an empty file explicitly clears it. `set` performs a fresh persisted readback and returns the selected employee and character count rather than echoing private prompt contents.

This edits the saved agent prompt through the same canonical settings tool as Agent Settings. It does not edit AGENTS.md, skills, provider instructions, or an already running invocation’s composed prompt. To manage another computer, run its own matching CLI through an existing authenticated connection; do not copy its configuration or credentials.

## Send a task follow-up to another employee

First find and read the intended unfinished task. Then:

```sh
aglit messages send --employee EMPLOYEE_ID --task TASK_ID --message 'Please review the saved result.' --json
aglit messages send --employee EMPLOYEE_ID --task TASK_ID --file follow-up.txt --source-session CALLER_SESSION_ID --json
```

Choose exactly one of `--message` or `--file`, up to 20,000 characters. The destination must be an existing exact task on that employee. The CLI reads it before forwarding the follow-up through canonical continuation; it never substitutes a new task or chat when the target is missing. Existing owner scope, signed sender identity, approvals, capacity, and user stops remain enforced. Sending does not focus the recipient’s app.

When invoked from an agent, supply its actual caller-owned local `--source-session` so the message retains its origin. A normal operator invocation without that option creates a background source audit chat and returns `source_session_id`; this is distinct from the destination task’s chat. Never invent a session ID or use another environment’s history. A response with `queued: true` means accepted for delivery, not that the recipient has read it or completed work. A non-queued result exits unsuccessfully and preserves the canonical response. Do not replay an uncertain send; inspect the original task/chat first.

The CLI invokes the same canonical tools over its explicitly selected authenticated native SDK channel. It adds no account/device grants and does not change network policy. Keep secrets out of command arguments and shared prompt/message files.
