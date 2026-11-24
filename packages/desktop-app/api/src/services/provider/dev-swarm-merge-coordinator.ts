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
    '2. Ask each chat to reach a mergeable state. Send this, adapted to the chat, with p1_chat (session_id and employee_id from the roster): queue_message for a running chat so its current step is not interrupted, send_message with completion_mode=finalized for an idle one:',
    '   "Merge coordinator: get your work for this project into a mergeable state now. Finish or park the current step, commit your own paths with node scripts/dev/commit-owned-paths.cjs (Guide block required) and push them to the integration branch. Leave nothing half-done in the working tree. Then reply READY with your commit SHAs, or BLOCKED with what stops you. After replying, make no further edits in this project until the coordinator tells you to continue."',
    '3. Collect replies. For queued requests, call list_project_chats again every few minutes (use the wait action between checks) and read a chat with p1_chat get once its state is completed or awaiting_input after your request. Give each chat up to 30 minutes; after that, list it as unresponsive.',
    '4. Check: call p1_system inspect_dev_swarm_checkout with this path. Note local_changes and unpublished commits, and which chats they likely belong to.',
    '5. Report to the user in one message: READY chats with their commits, BLOCKED and unresponsive chats with the reason, leftover local changes, and the next step: review and merge in the Projects page Review tab. Then wait for the user.',
    '6. When the user says the merge is done (or to resume without merging), tell every chat you asked, with queue_message: "Merge coordinator: the merge is done at <commit> (or: resuming without a merge). Sync from the base branch, then continue your work." Report which chats you resumed.',
    '',
    'Do not merge, push to the base branch, deploy or change pipelines yourself. Do not stop, pause or delete other chats.',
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
