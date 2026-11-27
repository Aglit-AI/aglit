# Dev reliability: what runs where, how fast it updates, how to check and repair it

Dev is the place to test a change within minutes. It is served from the shared checkout on
Agle (`~/Projects/monorepo`, branch `dev-swarm`) and has a second Dev computer, Mike.
Console: `https://console.dev.aglit.ai`. Related: [live Dev checkout](live-dev-checkout.md).

## One command

```
node scripts/dev/dev-health.cjs            # on Agle: every check on Agle and Mike, with probe chats
node scripts/dev/dev-health.cjs --no-chat  # without the probe chats (they use model tokens)
node scripts/dev/dev-health.cjs --heal     # also repair what it can
```

It checks, per Dev computer: services running, Dev app answering, account signed in, which
code runs (watcher state; on Mike also the commit its folder is at versus `origin/dev-swarm`),
screen capture (what the desktop stream is made from), Console and account API answering, and
a probe chat that must reply. Exit code 1 when a check fails.

`bash scripts/dev/install-dev-health.sh` installs a LaunchAgent on Agle that runs
`--scheduled` every 5 minutes. It defers under high load and only starts stopped Dev
services. It does not send chats, change account settings, or restart a running watcher.
Probe chats and Staging notifications are separate manual operations. Last completed
result: `~/.aglit-ai/development/dev-health.json`; scheduled output:
`~/.aglit-ai/development/logs/ai.aglit.development.health.log`.

## What updates live, per layer

| Layer | Agle | Mike |
| --- | --- | --- |
| Web UI, shared runtime-ui (Console and the Dev window) | Vite, on save: seconds | loads Agle's, same seconds |
| Public API worker, web app, mobile JS | watchers on the checkout, on save: seconds | served by Agle |
| CLI (`aglit-dev`) | runs from the checkout: next command | runs from its folder: after the next commit arrives |
| Registered API routes and services | hot-swap inside the running app: seconds | after the commit arrives: seconds |
| Electron main, embedded API server, runtime-api, pipeline-app | rebuild and Dev app restart: about 75 s idle (49 s build, up to 15 s wait, 8 s start), several minutes when Agle is overloaded | commit arrives in up to 30 s, then build about 60 s and restart |
| Watcher script itself (`scripts/dev/watch-computer-use.cjs`) | needs `launchctl kickstart -k gui/$(id -u)/ai.aglit.development.runtime` | `…/ai.aglit.development.follower-runtime` |

Agle follows the working tree (uncommitted edits included; when the tree does not compile the
watcher serves the last commit instead). Mike compiles a local replica of the same working tree.
A Dev app restart keeps the account sign-in; chats that were mid-turn are interrupted and
resume when the new app starts.

## How it is kept current

- **Agle.** LaunchAgent `ai.aglit.development.runtime` runs the watcher. It compiles a candidate
  beside the running app and asks the app to restart. If the app keeps answering "deferred"
  the watcher quits it after 90 s (15 s when Dev's pipeline controller cannot answer) and starts
  the candidate. Before 2026-11-26 it waited forever, and Dev ran day-old code.
- **Mike.** `scripts/dev/push-dev-source.cjs` (LaunchAgent `ai.aglit.development.follow-mike` on
  Agle) copies an immutable snapshot of the working tree to `~/aglit-ai-dev/monorepo` on Mike.
  It syncs changed files, new source files and removals without a Git commit. The local
  dependencies and build caches stay on Mike. A lockfile change still runs `pnpm install`.
  Mike's LaunchAgent
  `ai.aglit.development.follower-runtime` runs the same watcher there. Install or reinstall both
  with `scripts/dev/install-dev-follower.sh`.
- **Other Macs (Brian, Milly, Miki)** have no Dev runtime. `scripts/dev/aglit-dev-remote.sh`,
  installed as `~/.local/bin/aglit-dev`, forwards commands to Agle's Dev runtime over Aglit SSH;
  `aglit-dev console` opens the Dev Console in that Mac's Chrome, which keeps its own Dev sign-in.

## Failures seen, cause, repair

| Symptom | Cause | Repair | Recurrence |
| --- | --- | --- | --- |
| Dev runs old electron/API code | Running app refused every restart ("running agent turns", then "pipeline owners to close") | none needed now | watcher bounds the wait (ff0a2f3416) |
| Runtime signed out, email form says "Unable to send code", a fresh Google sign-in is ignored | Dev's default server was stored as a company server in `profile/account-server.json` | `dev-health.cjs --heal` clears it (backup beside it) | `set_account_server` no longer stores the default (2174578c0a) |
| Runtime signed out for another reason | not established for 2026-11-26 06:00–06:22Z | an agent chat signs in with the email code from the team inbox; nobody types codes into scripts | health check reports it within 5 min |
| Mike: "Connecting to interactive desktop…" | macOS denies Screen Recording and Accessibility to "Aglit Screen Control (Dev)" on Mike | a person allows both in System Settings > Privacy & Security on Mike | health check names it |
| Mike: "Connected account model catalog unavailable", stale behaviour | Mike's folder and dependencies were from Nov 20–21; builds failed without Git | none needed now | pusher + watcher services (bc643f4625, ea84d08ac8) |
| Dev app down | crash or a restart outside the watcher | `--heal` restarts the watcher, which starts the app | automatic |
| Everything slow, `status` times out, account API 503 | Agle overloaded (load 95 on 10 cores seen) | reduce load on Agle | health check says "computer overloaded" |

Still open: Dev's own pipeline controller on Agle is stuck in phase `installing` (handoff from
2026-11-24); each reload waits 15 s for it. The Dev account API on Agle logs "Shared revoke
cache read failed" and answers 503 under load.

Never restart the Staging or Production apps or the pipeline worker to repair Dev.
