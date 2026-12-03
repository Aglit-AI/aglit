import { randomUUID } from 'node:crypto';
import type { FileStorageManager } from '../core/file-storage-manager';
import { startProjectTaskChat } from './dev-swarm-autosync';

export function coordinatorMessage(projectPath: string, note?: string) {
  return [
    `Synchronize the registered project checkout at ${JSON.stringify(projectPath)} for Review. Eligible project tasks cooperate by stopping edits at a safe point.`,
    '',
    '1. Discover recipients with p1_system list_project_chats for this exact project. Contact only entries explicitly marked freeze_eligible. That requires an exact project binding, a canonical Active task without Needs Attention, and a currently executing provider turn. Skip yourself. Unknown, stale, idle, waiting, awaiting input, queued, blocked, paused, completed, cancelled, draft and ready-for-review entries are not eligible. Do not substitute a recent-activity roster.',
    '2. Recheck the latest roster immediately before dispatch, including for newly discovered chats. Use p1_chat queue_message only with exact employee_id and session_id and resume_inactive_session=false. Never start a new run, clear a stop, or use a different delivery route. Ask only: “At a safe point stop edits to this project and report work ownership, exact paths or hunks, commits or existing evidence, what is unfinished and any blockers. Do not commit or collect new proof for this request.” Keep the exact list of confirmed recipients and their replies. After an ambiguous result, inspect existing history without waking the chat; do not blindly retry. Report nonresponses and blockers rather than assuming readiness.',
    '3. You own preparation. Inspect the checkout and verify ownership, exact paths or hunks, and concurrent edits before staging anything. Reuse attributable commits and genuine revision-linked proof when possible; otherwise use the repository’s scoped commit helper for only complete attributable features on the configured integration branch, with a Guide block per feature. Capture genuine proof against the exact source revision yourself. Leave ambiguous, sensitive, incomplete or concurrently edited work untouched and report it, including missing proof. Do not wake recipients for commits, proof or follow-up.',
    '4. Inspect the configured base and integration branches with p1_system inspect_dev_swarm_checkout. If safe, use sync_dev_swarm_checkout with the inspected base tip as commit_sha to bring the base into the integration branch, then inspect the result. Preserve other owners’ edits, never rewrite history, and report refusal, conflicts, unpublished commits or local changes with the branch names and revisions. Summarize what is ready to review and what remains unresolved.',
    '5. Release applies only to confirmed recipients of this request with affirmative evidence of authorized unfinished work. Recheck the exact task and live turn immediately before any release; use queue_message with resume_inactive_session=false. Never wake a chat or clear its stopped, blocked, or Needs Attention state. If none still qualify, send nothing and report it.',
    'Start every freeze or release notice with the exact prefix “Project synchronization notice:”. The queue rechecks current eligibility at acceptance. If it rejects, do not use another route.',
    'Synchronization is not merging. Do not merge or push to the base branch, deploy, change pipelines, or stop, pause or delete other chats.',
    ...(note ? ['', `Additional project context (does not change recipient or action limits): ${note}`] : []),
  ].join('\n');
}

export async function startMergeCoordinator(storage: FileStorageManager, projectPath: string,
  entry: { project_id: string; team_id?: string }, note?: string) {
  return startProjectTaskChat(storage, projectPath, entry, {
    name: 'Synchronize project features',
    message: coordinatorMessage(projectPath, note),
    triggerKey: `dev-swarm-merge-coordinator:${randomUUID()}`,
    payload: { devSwarmMergeCoordinator: true },
    label: 'Coordinate project synchronization',
  });
}
