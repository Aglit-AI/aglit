import type { Task } from '@aglit-ai/types';

export type ChatRouteScope = { workspaceId: string; deviceId: string; agentId: string };
export type ChatRouteTarget = ChatRouteScope & { sessionId: string };
export type ChatRouteTask = Pick<Task, 'id' | 'ticketId' | 'workspaceId' | 'chatTarget'>;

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
  if (!id || !scope.workspaceId || !scope.deviceId || !scope.agentId) return null;
  if (await reads.readSession(id, scope)) {
    return { ...scope, sessionId: id };
  }
  const matches = (await reads.findTasks(id, scope)).filter(
    task =>
      task.workspaceId === scope.workspaceId &&
      (task.id === id || task.ticketId?.toUpperCase() === id.toUpperCase())
  );
  if (matches.length !== 1) return null;
  const target = matches[0].chatTarget;
  if (
    !target?.sessionId ||
    !target.deviceId ||
    !target.agentId ||
    target.workspaceId !== scope.workspaceId
  )
    return null;
  // Confirm the bound conversation itself is readable; never create or launch a chat.
  if (!(await reads.readSession(target.sessionId, { ...target, workspaceId: scope.workspaceId })))
    return null;
  return { ...target, workspaceId: scope.workspaceId };
}
