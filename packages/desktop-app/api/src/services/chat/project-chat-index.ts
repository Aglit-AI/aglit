import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { parseSessionConfigPayload } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { FileStorageManager } from '../core/file-storage-manager';
import { readReassignmentProject } from '../devices/task-reassignment-project';
import { projectTaskAttention } from '../task/task-attention';
import type { Task } from '@aglit-ai/types';

export type ProjectChat = {
  employee_id: string; session_id: string; state: string; title?: string;
  started_at: string; updated_at: string; is_current?: true; freeze_eligible: boolean;
};

type IndexRow = { employeeId: string; sessionId: string; sessionPath: string; state: string; startedAt: number; updatedAt: number };

type LiveInvocation = {
  taskId?: string | null; employeeId?: string | null; sessionId?: string | null; status?: string;
  providerProcessAlive?: boolean; prewarm?: boolean; awaitingUserMessage?: boolean;
  hasPendingApproval?: boolean; pausedAction?: unknown; pausedByUser?: boolean;
};

export function executingProjectTaskId(recipient: Pick<IndexRow, 'employeeId' | 'sessionId'>, invocations: LiveInvocation[]) {
  const matches = invocations.filter(invocation => invocation.employeeId === recipient.employeeId && invocation.sessionId === recipient.sessionId);
  if (matches.length !== 1) return;
  const invocation = matches[0];
  if (invocation.status === 'active' && invocation.providerProcessAlive === true && !invocation.prewarm &&
      !invocation.awaitingUserMessage && !invocation.hasPendingApproval && !invocation.pausedAction && !invocation.pausedByUser) {
    return invocation.taskId || undefined;
  }
}

export function isProjectFreezeTask(task: Task | null | undefined, run: {
  state: string; sessionId?: string | null; ownerId: string | null; leaseExpiresAt: number | null;
} | null,
  recipient: Pick<IndexRow, 'sessionId'>, blockedDependencyIds: string[]) {
  return task?.status === 'active' && !task.attentionReason && !task.waitingReason &&
    run?.state === 'running' && run.sessionId === recipient.sessionId && Boolean(run.ownerId) &&
    run.leaseExpiresAt !== null && run.leaseExpiresAt > Date.now() &&
    !projectTaskAttention(task, { blockedDependencyIds });
}

export async function isProjectFreezeRecipient(storage: FileStorageManager, projectId: string,
  recipient: Pick<IndexRow, 'employeeId' | 'sessionId' | 'sessionPath'>, currentSessionId?: string) {
  if (!recipient.sessionPath || recipient.sessionId === currentSessionId) return false;
  try {
    const [{ getActiveProviderInvocations }, { container }, { TaskService }, { DurableTaskRuntimeStore }] = await Promise.all([
      import('./chat-orchestrator-service'), import('tsyringe'), import('../task/task-service'),
      import('../../runtime/desktop-task-runtime'),
    ]);
    const liveTaskId = () => executingProjectTaskId(recipient, getActiveProviderInvocations(true, 'runtime'));
    const taskId = liveTaskId();
    if (!taskId) return false;
    const tasks = container.resolve(TaskService);
    const [binding, task] = await Promise.all([
      readReassignmentProject(storage, recipient.employeeId, recipient.sessionPath), tasks.getTask(taskId),
    ]);
    if (binding?.groupId !== projectId || task?.id !== taskId || task.status !== 'active') return false;
    const dependencyFields = task as Task & { blockedByTaskIds?: string[]; dependsOnTaskIds?: string[] };
    const blocked = await Promise.all((dependencyFields.blockedByTaskIds ?? dependencyFields.dependsOnTaskIds ?? []).map(async id =>
      (await tasks.getTask(id))?.status === 'completed' ? [] : [id]));
    const [currentTask, run] = await Promise.all([
      tasks.getTask(taskId), container.resolve(DurableTaskRuntimeStore).getActiveByTaskId(taskId),
    ]);
    return isProjectFreezeTask(currentTask, run, recipient, blocked.flat()) && liveTaskId() === taskId;
  } catch {
    return false;
  }
}

/** Tag chats that started a turn since `since` with their project (from session-config.json). */
async function refreshBindings(storage: FileStorageManager, since: number) {
  const unbound = await storage.taskRuntime<Array<{ employeeId: string; sessionId: string }>>(
    'chat.project.unbound', { since, limit: 500 });
  if (!unbound.length) return;
  const bindings = await Promise.all(unbound.map(async ({ employeeId, sessionId }) => {
    let sessionPath = '';
    let projectId = '';
    try {
      sessionPath = resolveSessionPath(storage, { sessionId, employeeId });
      projectId = (await readReassignmentProject(storage, employeeId, sessionPath))?.groupId ?? '';
    } catch { /* an unreadable or ambiguous chat is indexed as projectless until its next turn */ }
    return { employeeId, sessionId, sessionPath, projectId };
  }));
  await storage.taskRuntime<number>('chat.project.bind', { bindings });
}

async function readTitle(sessionPath: string) {
  if (!sessionPath) return;
  try {
    const { value } = parseSessionConfigPayload<{ title?: unknown }>(
      await readFile(path.join(sessionPath, 'session-config.json'), 'utf8'));
    return typeof value?.title === 'string' && value.title.trim() ? value.title.trim().slice(0, 200) : undefined;
  } catch { return; }
}

/**
 * Chats on this computer working in `projectId` whose latest turn is newer than `sinceMs`:
 * waiting for input first, then running, then recently finished (they may hold unmerged work).
 */
export async function listProjectChats(storage: FileStorageManager, projectId: string, options: {
  sinceMs: number; currentSessionId?: string; limit?: number;
}): Promise<ProjectChat[]> {
  await refreshBindings(storage, options.sinceMs);
  const rows = await storage.taskRuntime<IndexRow[]>('chat.project.active', {
    projectId, since: options.sinceMs, limit: options.limit ?? 200,
  });
  return Promise.all(rows.map(async row => {
    const [title, freezeEligible] = await Promise.all([
      readTitle(row.sessionPath),
      row.state === 'running' && isProjectFreezeRecipient(storage, projectId, row, options.currentSessionId),
    ]);
    return {
      employee_id: row.employeeId, session_id: row.sessionId, state: row.state,
      freeze_eligible: freezeEligible,
      ...(title ? { title } : {}),
      started_at: new Date(row.startedAt).toISOString(), updated_at: new Date(row.updatedAt).toISOString(),
      ...(row.sessionId === options.currentSessionId ? { is_current: true as const } : {}),
    };
  }));
}
