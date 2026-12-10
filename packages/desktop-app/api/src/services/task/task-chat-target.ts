import * as path from 'node:path';
import { readSessionConfigText } from '@aglit-ai/runtime-api/node/conversations/session-config-cache';
import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import type { Task } from '@aglit-ai/types';
import { PathManager } from '../../utils/path-manager';

type TaskChatTarget = NonNullable<Task['chatTarget']>;

const nonEmpty = (value: string | undefined): string | undefined => value?.trim() || undefined;

function isGeneratedRunSession(taskId: string, sessionId: unknown): sessionId is string {
  const prefix = `task-${taskId}-`;
  if (typeof sessionId !== 'string' ||
      !/^[a-zA-Z0-9_-]+$/.test(taskId) ||
      !sessionId.startsWith(prefix)) return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    sessionId.slice(prefix.length)
  );
}

function hasPersistedRunChat(employeeId: string, sessionId: string): boolean {
  if (!/^[a-zA-Z0-9_-]+$/.test(employeeId)) return false;
  const profileRoot = PathManager.getUserDataPath();
  return [
    employeeStoragePath(profileRoot, employeeId, 'sessions', sessionId, 'session-config.json'),
    path.join(profileRoot, 'sessions', sessionId, 'session-config.json'),
  ].some(configPath => {
    const text = readSessionConfigText(configPath);
    if (!text) return false;
    try {
      const config = JSON.parse(text);
      return config?.employeeId === employeeId && config.sessionId === sessionId;
    } catch {
      return false;
    }
  });
}

export function resolveTaskUsageChat(
  taskId: string,
  target: TaskChatTarget | undefined,
  localDeviceId: string | undefined,
): { employeeId: string; sessionId: string } | undefined {
  if (!target || !localDeviceId || target.deviceId !== localDeviceId ||
      !/^[a-zA-Z0-9_-]+$/.test(target.employeeId) || !/^[a-zA-Z0-9_-]+$/.test(target.sessionId)) return;
  const { employeeId, sessionId } = target;
  const profileRoot = PathManager.getUserDataPath();
  const scopedText = readSessionConfigText(
    employeeStoragePath(profileRoot, employeeId, 'sessions', sessionId, 'session-config.json'),
  );
  const text = scopedText ?? readSessionConfigText(path.join(profileRoot, 'sessions', sessionId, 'session-config.json'));
  if (!text) return;
  try {
    const config = JSON.parse(text);
    const sessionMatches = config?.sessionId === sessionId || (scopedText != null && config?.sessionId === undefined);
    if (config?.taskId === taskId && config.employeeId === employeeId &&
        sessionMatches && config.deviceId === localDeviceId) return { employeeId, sessionId };
  } catch {
    return;
  }
}

/** Resolve routing from persisted task state without mutating the task or trusting caller IDs. */
export function resolveTaskChatTarget(
  task: Task,
  localDeviceId: string,
  configuredEmployeeId: string | undefined
): TaskChatTarget | undefined {
  if (task.reassignment && ['committed', 'completed'].includes(task.reassignment.status))
    return task.reassignment.destination;
  const delegation = task.delegatedExecution;
  const taskSessionId = nonEmpty(task.chatSessionId);
  const config = task.sequence?.tool?.config;
  const args = config?.arguments;
  const configuredSessionId =
    !delegation &&
    config?.toolId === 'p1_chat' &&
    args?.action === 'send_message' &&
    args.create_session_id === undefined &&
    args.createSessionId === undefined &&
    nonEmpty(config.employeeId) === nonEmpty(configuredEmployeeId) &&
    (args.employee_id === undefined ||
      (typeof args.employee_id === 'string' &&
        nonEmpty(args.employee_id) === nonEmpty(configuredEmployeeId))) &&
    typeof args.session_id === 'string' &&
    !/\$\{|\{\{/.test(args.session_id)
      ? nonEmpty(args.session_id)
      : undefined;
  const persistedRunSessionId = (task as Record<string, unknown>).latestRunChatSessionId;
  const latestRunSessionId =
    typeof persistedRunSessionId === 'string' ? nonEmpty(persistedRunSessionId) : undefined;
  // A generated name alone does not make a canonical chat a placeholder. Prefer
  // the saved existing-chat selector only when the persisted run binding agrees;
  // missing or conflicting run evidence keeps the saved canonical route intact.
  const sessionId =
    nonEmpty(delegation?.sessionId) ??
    (configuredSessionId &&
    latestRunSessionId === configuredSessionId &&
    isGeneratedRunSession(task.id, taskSessionId)
      ? configuredSessionId
      : taskSessionId);
  const deviceId = nonEmpty(delegation?.employeeDeviceId) ?? nonEmpty(localDeviceId);
  const employeeId = nonEmpty(delegation?.employeeId) ?? nonEmpty(configuredEmployeeId);
  if (!sessionId || !deviceId || !employeeId) return undefined;
  return {
    sessionId,
    deviceId,
    employeeId,
  };
}

/** Task API projection: ignore any stored hint and expose only the freshly resolved target. */
export function withResolvedTaskChatTarget(
  task: Task,
  localDeviceId: string,
  configuredEmployeeId: string | undefined
): Task {
  const { chatTarget: _storedChatTarget, workspaceId: _retiredWorkspaceId, ...persistedTask } =
    task as Task & { latestRunChatSessionId?: string };
  let chatTarget = resolveTaskChatTarget(task, localDeviceId, configuredEmployeeId);

  // The scheduler reserves a run ID before the first send. A failed send can
  // leave that reservation in old run records without ever creating a chat.
  // Keep the run for status and recovery, but only expose a navigable chat.
  if (!task.delegatedExecution && !task.reassignment && configuredEmployeeId) {
    const sessionIds = new Set([persistedTask.chatSessionId, persistedTask.latestRunChatSessionId]);
    for (const sessionId of sessionIds) {
      if (!isGeneratedRunSession(task.id, sessionId) ||
          hasPersistedRunChat(configuredEmployeeId, sessionId)) continue;
      if (persistedTask.chatSessionId === sessionId) delete persistedTask.chatSessionId;
      if (persistedTask.latestRunChatSessionId === sessionId) delete persistedTask.latestRunChatSessionId;
      if (chatTarget?.sessionId === sessionId) chatTarget = undefined;
    }
  }
  return {
    ...persistedTask,
    ...(chatTarget ? { chatTarget } : {}),
  } as Task;
}
