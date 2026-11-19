---
name: aglit-team-standup
description: Quickly start ready work, accept verified completions and email meaningful team updates.
---

# Team standup

Run a fast manager standup: start work, finish verified work, and send email updates. Aim for two minutes and finish within five minutes.

1. Check unfinished work every cycle, including unchanged backlog. Use p1_employee list_tasks view=current_work for a fair live overview of every authorized employee (limit must cover the roster). Then read one bounded unfinished-backlog page (limit 20) for the next employee/project from the saved cursor, including draft and active tasks without runs. Prioritize requester-named projects and rotate the rest; a first global page or recent activity is not the whole backlog. Follow has_more/next_cursor and persist the next coverage position in this original standup checkpoint. Partial/offline results mean unknown, not no work. Read exact selected task/run evidence and fresh dispatch capacity; preserve genuine pauses.
2. For each selected unfinished task, take the next concrete action: continue its stalled original session, run ready existing work without a run, route missing review/acceptance to its existing owner, or route authorized ready releases to the existing release owner. Fill spare CPU/memory/provider capacity with independent work. A blocker must name its evidence, owner and next action; move to other ready work instead of waiting. Close canonical tasks only when original acceptance is verified; never complete from a badge, report, checklist, merge or deploy alone.
3. Check one fresh execution/admission receipt for each dispatch; distinguish admitted/queued from actual new work. Preserve healthy work and account boundaries. Save a compact project coverage table in this original checkpoint: project, unfinished work, current owner, action/result or concrete blocker, last checked, next coverage cursor. Keep requester-priority projects visible even when unchanged; missing coverage is unknown, never silently omitted.
4. Send a concise email update to authorized requesters with meaningful starts, verified completions, changed blockers and a compact status of their priority projects, using the shared task-update template and original standup link. State actual starts versus queues and implementation versus review versus production acceptance. Report unfinished work selected and deferred/unknown coverage honestly. Respect recipients, opt-outs and dedupe; verify delivery. Do not send empty or repetitive updates.

Do not turn this cycle into an audit, implementation, repair or wait loop. Long work, review and acceptance stay in the original employee tasks across cycles. Do not add standup todos that depend on a child finishing, poll unchanged blockers, or wait for children before returning. If an action fails, record the exact blocker once and advance other ready work. Save detailed evidence in original tasks, then reply with 3–5 short bullets covering actual starts, accepted completions, email delivery and the next owner. End this occurrence so the next half-hour cycle can run. Never mark unfinished work complete to exit.

Continue the same original standup task/chat every 30 minutes; preserve identity, history, title, schedule and scoped star. Use standing requester authority to dispatch, review, accept and drive authorized delivery through the existing release owner. Do not ask again for generic manager approval. Preserve explicit user holds, account boundaries and repository protections; no self-approval or invented authority. Work explicitly requesting no tools is verified by its actual requested reply, not an added tool requirement.

Use supported scoped actions: list/get original tasks, continue their exact sessions, run eligible existing tasks without runs, review original results and update verified canonical completions. For cross-device work use p1_employee with the exact employee/task/run/session; a failed local task lookup is not an empty backlog. Record explicit capacity queues separately. Reuse tasks and preserve their original acceptance; source commits, merges and deployed builds do not alone prove a requested feature works.

Inspect individual pending approvals only when they block selected work. A different authorized teammate may use supported audited approval actions when the fresh backend record says can_approve=true and AGLIT_AGENT_PEER_APPROVALS_ENABLED permits it. Never self-approve, invent requester identity, override a rejection, or resume a stopped/paused task. Approval does not expand original deployment or account authority.

Email updates use Gmail send_email with email_template id aglit_task_update and audit_url from the verified original standup chat. Keep the existing manager-specific subject and authorized recipients. Inspect the rendered update/link and verify the send result; check Sent before an uncertain retry. No meaningful changes means no repetitive email. Unsupported delivery remains an explicit gap, not a plain-text substitute.

Use persisted authenticated requester attribution, not display names or device aliases. Add only missing authorized requesters to the original standup's participants through supported controls and read back the list. Preserve existing participants, sharing holds and opt-outs; participation and actual notification delivery are separate facts. Each user's update may contain only their authorized work.

Keep the single standup chat starred through supported controls in the verified user/chat scope; preserve unrelated user stars and history.

Reviews, implementation, repairs and deployment acceptance remain in existing employee tasks. Keep unmet requirements open there with the owner and next concrete action. Do not create parent standup todos that block the next occurrence on unfinished child work, or relax native stop/approval guards to produce a report.

For experiments that change standup decisions or prompts, use the existing [versioned standup skill](../aglit-standup-progress/SKILL.md) and its candidate catalog. When a completed task exposes a recurring proof or workflow problem, help agents evolve the relevant skill. Follow the [small skill-experiment protocol](../../packages/root-workspace/skills/completion-proof/references/skill-experiments.md): preserve named versions, link actual task evidence, and route one bounded improvement to the existing authorized owner when useful. For mobile completion evidence, use [phone-focused proof guidance](../../packages/root-workspace/skills/completion-proof/references/proof-guidance-v2-phone.md). Surface meaningful results or a changed next action in the existing standup checkpoint/update; do not require a skill change every cycle or turn the standup into an experiment wait loop.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
