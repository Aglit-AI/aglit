import path from 'node:path';
import type { Task, TaskRun } from '@aglit-ai/types';
import { patchSessionConfigFile } from '../chat/session-config-utils';

/** Called only after authenticated canonical employee ticket adoption has persisted. */
export async function adoptEmployeeTaskSessionTicket(
  userDataPath: string,
  task: Task,
  runs: TaskRun[]
): Promise<string[]> {
  const execution = task.delegatedExecution;
  if (execution?.role !== 'employee' || !task.ticketId || !task.ticketNumber) return [];
  const safeSegment = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
  if (!safeSegment.test(execution.employeeAgentId)) throw new Error('Invalid employee agent scope');
  const updated = new Set<string>();
  for (const run of runs) {
    const sessionId = run.chatSessionId;
    if (run.taskId !== task.id || typeof sessionId !== 'string' || !sessionId) continue;
    if (!safeSegment.test(sessionId)) throw new Error('Invalid employee session scope');
    for (const configPath of [
      path.join(
        userDataPath,
        'agents',
        execution.employeeAgentId,
        'sessions',
        sessionId,
        'session-config.json'
      ),
      path.join(userDataPath, 'sessions', sessionId, 'session-config.json'),
    ]) {
      await patchSessionConfigFile(configPath, current => {
        // An existing native session may have moved to another task/run. Never rebind it.
        if (
          current.taskId !== task.id ||
          (current.sessionId !== undefined && current.sessionId !== sessionId) ||
          (current.agentId !== undefined && current.agentId !== execution.employeeAgentId) ||
          (current.workspaceId !== undefined && current.workspaceId !== task.workspaceId) ||
          (current.taskRunId !== undefined && current.taskRunId !== run.id)
        )
          return null;
        if (current.ticketId === task.ticketId && current.ticketNumber === task.ticketNumber)
          return null;
        updated.add(sessionId);
        return {
          ticketId: task.ticketId,
          ticketNumber: task.ticketNumber,
          updatedAt: new Date().toISOString(),
        };
      });
    }
  }
  return [...updated];
}
