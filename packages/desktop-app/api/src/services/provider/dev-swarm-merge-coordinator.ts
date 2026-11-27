// Merge Features: a coordinator chat that gets every chat working in the project
// into a mergeable state, hands the review to the user, and tells those chats
// when they can continue. Nothing is paused or locked; the chats cooperate.
import { randomUUID } from 'node:crypto';
import type { FileStorageManager } from '../core/file-storage-manager';
import { startProjectTaskChat } from './dev-swarm-autosync';

function coordinatorMessage(projectPath: string, note?: string) {
  return [
    `You coordinate a feature merge for the project checkout at ${projectPath}. Nothing is locked: the project's chats cooperate when you ask them.`,
    '',
    '1. Roster. Call p1_system list_project_chats with this path. Skip the entry with is_current. Chats in running or awaiting_input are active; completed ones may still hold unmerged work, so include them too.',
    '2. Ask each chat to reach a mergeable state. Send this, adapted to the chat, with p1_chat (session_id and employee_id from the roster): queue_message for a running chat so its current step is not interrupted, send_message with completion_mode=queued for an idle one. Never use a send that waits for the chat to finish (response or finalized): with many chats those calls fail, as all 26 idle sends did on 2026-11-24. A send that returned an error may still have been delivered, so check that chat\u2019s history before sending again:',
    '   "Merge coordinator: get your work for this project into a mergeable state now. Finish or park the current step, commit and push only your own paths to the integration branch with node scripts/dev/commit-owned-paths.cjs --branch <integration-branch>. Include a Guide block so Review can show the feature: start with Guide: <slug> | <title>, give a short overview, and add a * <path> entry describing what changed for each file. In your final freeze reply include the steps to see the feature working and a screenshot or recording showing the actual result; if proof is unavailable, say what you could not verify. Leave nothing half-done in the working tree. Then reply READY with your commit SHAs, or BLOCKED with what stops you. After replying, make no further edits in this project until the coordinator tells you to continue."',
    '   In the same freeze notice, ask each recipient to close only its own unused project browser tabs, terminals, live streams, background processes and temporary files. Preserve anything shared, unsaved or unattributable, and report what was kept and why. Keep a recipient list for this freeze, keyed by employee_id and session_id. Record a recipient only after its queue accepts the notice or its history confirms delivery. Ask each recipient to include any unfinished work in its reply, or explicitly say it has none.',
    '3. Collect replies. For queued requests, call list_project_chats again every few minutes (use the wait action between checks) and read a chat with p1_chat get once its state is completed or awaiting_input after your request. Give each chat up to 30 minutes; after that, list it as unresponsive.',
    '   New chats: every time you call list_project_chats, until the merge is done or the user resumes, compare it with your earlier rosters. A chat that was not there before started during the freeze: send it the step 2 request at once and add it to your roster.',
    '4. Check: call p1_system inspect_dev_swarm_checkout with this path. Note local_changes and unpublished commits, and which chats they likely belong to.',
    '   Audit open browser tabs, terminals, live streams and long-running processes on the project computer using supported inventory and control tools. Close only unused resources with verified creation or ownership records for a finished or stopped project chat after rechecking the chat state, exact resource identity, and that no running, queued or waiting chat uses them. Titles, URLs, paths and process names alone are not proof. Preserve shared resources, unsaved work, pending input and anything you cannot verify. Report before → after counts by type, what was preserved and measured memory reclaimed (or explicitly say unavailable) under Freeze resource audit in your freeze summary.',
    '5. Report to the user in one message: READY chats with their commits, BLOCKED and unresponsive chats with the reason, leftover local changes, and the next step: review and verify in the Projects page Review tab, then ask you to merge. Then wait for the user.',
    '6. When the user asks you to merge: call list_project_chats and inspect_dev_swarm_checkout again. If a chat is still BLOCKED, a new chat has not answered, or local changes or unpublished commits remain, say so and ask before going on. Otherwise merge the reviewed integration branch into the base branch with p1_system check_dev_swarm_range then merge_dev_swarm_range for this path. If either tool returns range_merge.reason=nothing_to_merge, nothing was pushed and there is no failure: go straight to step 7. If the merge or its checks fail, stop and report what failed.',
    '7. After the merge, when there is nothing to merge, or when the user says to resume, start from the recipient list for this freeze, never the full project roster. Keep only recipients with affirmative evidence of remaining project work, such as an open project task, pending project todos or a specific unfinished step in their reply. The fact that a chat answered the freeze or recently ran is not evidence of unfinished work. If unsure, omit it. Send in batches of at most five, confirming the queue accepted one batch before starting the next. Use queue_message for running chats or send_message with completion_mode=queued for idle ones. Say whether the merge succeeded at <commit> or work is resuming without a merge, and ask them to sync from the base branch and continue their unfinished work. Report the merge outcome and which chats you resumed.',
    '',
    'Do not merge or push to the base branch until the user asks you to. Never force-push or rewrite published history. Do not deploy or change pipelines. Do not stop, pause or delete other chats.',
    ...(note ? ['', `Note from the user: ${note}`] : []),
  ].join('\n');
}

export async function startMergeCoordinator(storage: FileStorageManager, projectPath: string,
  entry: { project_id: string; team_id?: string }, note?: string) {
  return startProjectTaskChat(storage, projectPath, entry, {
    name: 'Merge features: coordinate project chats',
    message: coordinatorMessage(projectPath, note),
    triggerKey: `dev-swarm-merge-coordinator:${randomUUID()}`,
    payload: { devSwarmMergeCoordinator: true },
    label: 'Coordinate feature merge',
  });
}
