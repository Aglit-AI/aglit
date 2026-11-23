# Why agents get blocked verifying in Dev, and what we do about it

Evidence comes from Agle's private-web logs (`~/.aglit-ai/pipelines/development/mobile-client/logs/private-web*.log`),
about 80 agent transcripts from 2026-11-18 to 2026-11-22, and `scripts/dev`.

## What blocks verification

| Cause | Evidence | Effect on an agent |
| --- | --- | --- |
| The whole private-web process recycles | 59 process starts in the log; 11 were the 4-generation Vite budget recycle. Each Vite reload is a new generation, and closed generations stay pinned in memory. | All three surfaces (58884, 58888, 58889) go down together and cold-start with `503 Aglit Dev is starting`. Every open page reloads. |
| Graph reloads from linked CommonJS | 9 desktop graph reloads; 8 came from `runtime-api/provider/prompt.cjs`, which is prebundled through `codex-voice`. | Full reload of every desktop page, and one more generation used up toward the recycle. |
| Full page reloads from shared types | 39 page reloads, triggered by `types/src/generated/*`, `public-api-client/src/*` and `crypto/*`. The website and app graphs have no accept boundary for these, unlike the desktop `main.tsx` fix. | The page reloads mid-check and its in-memory state is lost. |
| Half-edited shared tree | Hundreds of `Failed to resolve import` errors (`RemoteEmployeeUnavailable`, `useEscapeToClose`, `SecureMedia`…) while another agent moved or added files. | Error overlay, or a broken page, for every agent, not only the one editing. |
| Sign-in and device verification | Transcripts: "Dev Console reached sign-in", "separate Dev Console tab reached device verification", "chat subscription returned 403". | `aglit-dev console` hands the session to the OS default browser through `shell.openExternal`. An agent verifying in its own browser (the Claude pane, or another Chrome profile) never receives that 120 s handoff. |
| Shared Console ownership and native approvals | "Another chat currently owns the Dev Console…", "blocked on Agle's native approval…". | The agent waits for another chat, or for a human. |
| Host contention | Load average 137–225 on 10 cores during this investigation. Dozens of agent `git diff`/`git log` processes sit open in `less` pagers for hours. | The first module transforms after a reload take more than 60 s, and agents time out. |

## Options

1. **Blue-green private-web (shipped).** A small supervisor owns the public loopback ports and never closes them. Vite runs in a backend child process on ephemeral ports. When a backend reaches its generation budget, or on `kill -USR2 <supervisor pid>`, a replacement backend starts and warms up. The warm-up loads every surface that has been used and gets its config and dependency optimizer done. Only then does new traffic flip to it, and the old backend is retired. Pages reconnect once to a warm server, and the 503 window and the three-surface outage are gone. Memory stays bounded because old backends exit. Escape hatch: `AGLIT_DEV_WEB_SINGLE_PROCESS=1` restores the old single-process mode.
2. **Session handoff into the agent's own browser.** Add an `aglit-dev console --print-handoff-to <fd|file>` (or a loopback-only one-shot redeem URL) so the 120 s encrypted handoff reaches the browser the agent drives, without printing the ticket or key into transcripts or logs. Handoffs stay one-time, short-lived and E2E-encrypted, and nothing about device verification gets relaxed. **Recommended next.** Sign-in loss is the most common blocker in the transcripts.
3. **Accept boundaries for the website and app graphs, and no graph reload for `prompt.cjs`.** Extend the desktop `main.tsx` accept pattern to the other entries, and keep `prompt.cjs` out of the `codex-voice` prebundle so prompt edits hot-update instead of rebuilding the graph. This removes most of the full reloads and slows down recycles.
4. **Per-agent isolated ports and profiles.** This gives strong isolation, but it multiplies Vite memory (about 400 MB per backend) and CPU on an already overloaded host, and every agent needs its own sign-in. Not recommended while Agle is CPU-bound.
5. **Last-good snapshot ("verify against stable").** Serve agents a graph pinned to a commit while others edit the shared tree. This fixes the half-edited-tree problem, but it is a larger change (a separate checkout per snapshot). Revisit after 1–3.
6. **Host hygiene.** Run agents with `GIT_PAGER=cat` (or `git --no-pager`) so `git diff`/`git log` never block in `less`. Watch the Staging Computer Use app, which used 137% CPU here.

## Recommendation

Ship 1 now, since it removes the outage class with no security surface. Then do 2, and 3 alongside it. Do not do 4 on Agle. Restart private-web through the supervisor
(`kill -USR2 $(pgrep -f 'start-private-dev-web.cjs$')`), not with `launchctl kickstart -k`, which drops every surface.
