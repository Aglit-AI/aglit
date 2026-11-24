import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { parseSessionConfigPayload } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { FileStorageManager } from '../core/file-storage-manager';
import { readReassignmentProject } from '../devices/task-reassignment-project';

export type ProjectChat = {
  employee_id: string; session_id: string; state: string; title?: string;
  started_at: string; updated_at: string; is_current?: true;
};

type IndexRow = { employeeId: string; sessionId: string; sessionPath: string; state: string; startedAt: number; updatedAt: number };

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
    const title = await readTitle(row.sessionPath);
    return {
      employee_id: row.employeeId, session_id: row.sessionId, state: row.state,
      ...(title ? { title } : {}),
      started_at: new Date(row.startedAt).toISOString(), updated_at: new Date(row.updatedAt).toISOString(),
      ...(row.sessionId === options.currentSessionId ? { is_current: true as const } : {}),
    };
  }));
}
