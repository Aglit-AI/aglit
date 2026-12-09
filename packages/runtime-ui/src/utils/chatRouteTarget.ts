import type { Task } from '@aglit-ai/types';
import { handoffRelayCode, isUnreachableChatRead } from './handoffChatRelay';

export type ChatRouteScope = {
  deviceId: string;
  employeeId: string | null;
  /** Team hand-off view: read this hop through a reachable computer that held an earlier one. */
  via?: ChatRouteTarget;
};
export type ChatRouteTarget = { deviceId: string; employeeId: string | null; sessionId: string };
/** A forwarding record. `from` is the chat that forwarded, as read from its own computer. */
export type ChatRouteForwarding = ChatRouteTarget & { from?: ChatRouteTarget; name?: string };
export type ChatRouteTask = Pick<Task, 'id' | 'ticketId'> & {
  chatTarget?: unknown;
};

/** The chat moved to a computer this browser cannot read, directly or through a teammate. */
export class HandoffUnreachableError extends Error {
  constructor(
    readonly holder: ChatRouteTarget & { name?: string },
    readonly via: ChatRouteTarget | null,
    readonly code: string | null,
    readonly status: number | undefined,
  ) {
    super('The computer holding this task cannot be reached from this browser');
    this.name = 'HandoffUnreachableError';
  }
}

/** Inputs and returned IDs are selectors only; each read must enforce authenticated scope. */
export async function resolveChatRouteTarget(
  identifier: string,
  scope: ChatRouteScope,
  reads: {
    readSession: (identifier: string, scope: ChatRouteScope) => Promise<boolean | ChatRouteForwarding>;
    findTasks: (identifier: string, scope: ChatRouteScope) => Promise<ChatRouteTask[]>;
  }
): Promise<(ChatRouteTarget & { via?: ChatRouteTarget }) | null> {
  const id = identifier.trim();
  if (!id || !scope.deviceId) return null;
  const follow = async (initial: ChatRouteForwarding, reached: ChatRouteTarget | null) => {
    let target: ChatRouteForwarding = initial;
    // The last chat in the chain this browser read directly. It can relay later hops.
    let via = reached;
    const visited = new Set<string>();
    // Bound network work on stale links, while allowing long-lived chats to move repeatedly.
    for (let hop = 0; hop < 64; hop++) {
      const key = JSON.stringify([target.deviceId, target.employeeId, target.sessionId]);
      if (visited.has(key)) return null;
      visited.add(key);
      let relayed = false;
      let authorized: boolean | ChatRouteForwarding;
      try {
        authorized = await reads.readSession(target.sessionId, { deviceId: target.deviceId, employeeId: target.employeeId });
      } catch (error) {
        if (!via || via.deviceId === target.deviceId || !isUnreachableChatRead(error)) {
          if (!isUnreachableChatRead(error)) throw error;
          throw new HandoffUnreachableError(target, null, null, (error as { status?: number }).status);
        }
        try {
          authorized = await reads.readSession(target.sessionId, {
            deviceId: target.deviceId, employeeId: target.employeeId, via,
          });
          relayed = true;
        } catch (relayError) {
          if ((relayError as { name?: string }).name === 'AbortError') throw relayError;
          throw new HandoffUnreachableError(target, via, handoffRelayCode(relayError),
            (relayError as { status?: number }).status);
        }
      }
      if (authorized === true) return relayed && via ? { ...target, via } : target;
      if (!authorized || typeof authorized !== 'object' ||
          !authorized.sessionId?.trim() || !authorized.deviceId?.trim() || !authorized.employeeId?.trim())
        return null;
      if (!relayed && authorized.from?.employeeId) via = authorized.from;
      // A forwarding record supplies routing only. Reauthorize the destination
      // independently before mounting or delivering any history.
      target = authorized;
    }
    return null;
  };
  const direct = await reads.readSession(id, scope);
  if (direct === true) return { deviceId: scope.deviceId, employeeId: scope.employeeId, sessionId: id };
  if (direct && typeof direct === 'object') return follow(direct, direct.from?.employeeId ? direct.from : null);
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
  return follow(resolved, null);
}
