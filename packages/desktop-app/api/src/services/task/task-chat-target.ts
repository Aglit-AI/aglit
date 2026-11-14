import type { Task } from '@aglit-ai/types';

type TaskChatTarget = NonNullable<Task['chatTarget']>;

const nonEmpty = (value: string | undefined): string | undefined => value?.trim() || undefined;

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
  const runPrefix = `task-${task.id}-`;
  const generatedRunId = taskSessionId?.startsWith(runPrefix)
    ? taskSessionId.slice(runPrefix.length)
    : undefined;
  const sessionId =
    nonEmpty(delegation?.sessionId) ??
    (configuredSessionId &&
    latestRunSessionId === configuredSessionId &&
    generatedRunId &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(generatedRunId)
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
  const { chatTarget: _storedChatTarget, workspaceId: _retiredWorkspaceId, ...persistedTask } = task;
  const chatTarget = resolveTaskChatTarget(task, localDeviceId, configuredEmployeeId);
  return {
    ...persistedTask,
    ...(chatTarget ? { chatTarget } : {}),
  } as Task;
}
