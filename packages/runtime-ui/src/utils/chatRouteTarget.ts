import type { Task } from '@aglit-ai/types';

export type ChatRouteScope = { deviceId: string; employeeId: string | null };
export type ChatRouteTarget = ChatRouteScope & { sessionId: string };
export type ChatRouteTask = Pick<Task, 'id' | 'ticketId'> & {
  chatTarget?: unknown;
};

/** Inputs and returned IDs are selectors only; each read must enforce authenticated scope. */
export async function resolveChatRouteTarget(
  identifier: string,
  scope: ChatRouteScope,
  reads: {
    readSession: (identifier: string, scope: ChatRouteScope) => Promise<boolean>;
    findTasks: (identifier: string, scope: ChatRouteScope) => Promise<ChatRouteTask[]>;
  }
): Promise<ChatRouteTarget | null> {
  const id = identifier.trim();
  if (!id || !scope.deviceId) return null;
  if (await reads.readSession(id, scope)) {
    return { ...scope, sessionId: id };
  }
  const matches = (await reads.findTasks(id, scope)).filter(
    task =>
      (task.id === id || task.ticketId?.toUpperCase() === id.toUpperCase())
  );
  if (matches.length !== 1) return null;
  const binding = matches[0].chatTarget;
  if (!binding || typeof binding !== 'object') return null;
  const target = binding as Record<string, unknown>;
  if (
    typeof target.sessionId !== 'string' ||
    !target.sessionId.trim() ||
    typeof target.deviceId !== 'string' ||
    !target.deviceId.trim() ||
    typeof target.employeeId !== 'string' ||
    !target.employeeId.trim()
  )
    return null;
  // Confirm the bound conversation itself is readable; never create or launch a chat.
  const resolved = {
    sessionId: target.sessionId,
    deviceId: target.deviceId,
    employeeId: target.employeeId,
  };
  if (!(await reads.readSession(resolved.sessionId, resolved))) return null;
  return resolved;
}
