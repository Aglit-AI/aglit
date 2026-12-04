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
    readSession: (identifier: string, scope: ChatRouteScope) => Promise<boolean | ChatRouteTarget>;
    findTasks: (identifier: string, scope: ChatRouteScope) => Promise<ChatRouteTask[]>;
  }
): Promise<ChatRouteTarget | null> {
  const id = identifier.trim();
  if (!id || !scope.deviceId) return null;
  const follow = async (initial: ChatRouteTarget): Promise<ChatRouteTarget | null> => {
    let target = initial;
    const visited = new Set<string>();
    // Bound network work on stale links, while allowing long-lived chats to move repeatedly.
    for (let hop = 0; hop < 64; hop++) {
      const key = JSON.stringify(target);
      if (visited.has(key)) return null;
      visited.add(key);
      const authorized = await reads.readSession(target.sessionId, target);
      if (authorized === true) return target;
      if (!authorized || typeof authorized !== 'object' ||
          !authorized.sessionId?.trim() || !authorized.deviceId?.trim() || !authorized.employeeId?.trim())
        return null;
      // A forwarding record supplies routing only. Reauthorize the destination
      // independently before mounting or delivering any history.
      target = authorized;
    }
    return null;
  };
  const direct = await reads.readSession(id, scope);
  if (direct === true) return { ...scope, sessionId: id };
  if (direct && typeof direct === 'object') return follow(direct);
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
  return follow(resolved);
}
