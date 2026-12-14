import type { SessionContext, SessionConversation } from '@aglit-ai/types';
import { customerHostChatDeviceMatches } from '../api/customer-host-transport';
import { getRuntimeAPI } from '../api/runtime-api';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import {
  miniChatIdentityKey,
  resolveMiniChatTitle,
  useWebChatDockStore,
  type MiniChatIdentity,
} from '../stores/webChatDockStore';
import { resolveSessionTaskId } from './persistedTaskTitle';
import { readChatForwardingTarget } from './chatRouteSessionRead';
import { resolveChatRouteTarget } from './chatRouteTarget';
import { forgetHandoffRelay, rememberHandoffRelay } from './handoffChatRelay';

type Destination = NonNullable<SessionContext['reassignmentTarget']>;

/** Follow a committed handoff only while the original dock slot or route still owns the view. */
export async function followOpenTaskReassignment(
  source: MiniChatIdentity,
  target: Destination,
  taskId: string,
  signal: AbortSignal,
  receipt?: 'completed-task'
): Promise<boolean> {
  if (![target.sessionId, target.employeeId, target.deviceId].every(
    value => typeof value === 'string' && value.trim()
  ) || miniChatIdentityKey(source) === miniChatIdentityKey(target)) return false;
  const account = useWebChatDockStore.getState().accountScopeKey;
  const sourceKey = miniChatIdentityKey(source);
  const isSourceRoute = () => {
    const route = useRemoteRouteStore.getState();
    return route.view === 'chat' && route.deviceId === source.deviceId &&
      route.employeeId === source.employeeId && route.sessionId === source.sessionId;
  };
  const hasDockSlot = () => useWebChatDockStore.getState().chats.some(
    chat => miniChatIdentityKey(chat) === sourceKey
  );
  if (!account || (!isSourceRoute() && !hasDockSlot())) return false;
  let conversation: SessionConversation | undefined;
  // Start from the source chat this view already reads, so a computer this browser
  // cannot reach is read through it (team-wide hand-off view). Failures throw
  // HandoffUnreachableError: callers show where the task went instead of the stale source.
  if (!source.deviceId) return false;
  const destination = await resolveChatRouteTarget(source.sessionId,
    { deviceId: source.deviceId, employeeId: source.employeeId ?? null }, {
    findTasks: async () => [],
    readSession: async (sessionId, scope) => {
      if (scope.via && scope.employeeId)
        rememberHandoffRelay({ deviceId: scope.deviceId, employeeId: scope.employeeId, sessionId },
          { deviceId: scope.via.deviceId, employeeId: scope.via.employeeId ?? '', sessionId: scope.via.sessionId });
      try {
        const result = await getRuntimeAPI().getChat(sessionId, scope.employeeId,
          { includeMessages: false, includeToolExecutions: false }, scope.deviceId,
          { revalidateAuthorization: true, signal });
        const read = (result.conversation ?? result.chat) as SessionConversation | undefined;
        if (signal.aborted || result.success === false || !read || read.id !== sessionId ||
            read.employeeId !== scope.employeeId || resolveSessionTaskId(read) !== taskId ||
            !customerHostChatDeviceMatches(scope.deviceId, read.sessionContext?.deviceId,
              read.employeeId)) return false;
        conversation = read;
        const forwarding = readChatForwardingTarget(read, sessionId, scope);
        if (forwarding) return forwarding;
        // The completed task can arrive before the source chat's forwarding record.
        // Use its destination only as a selector for a fresh authorized read.
        // No relay through the source without an actual forwarding record.
        if (receipt === 'completed-task' && sessionId === source.sessionId &&
            scope.deviceId === source.deviceId && scope.employeeId === source.employeeId) {
          return { sessionId: target.sessionId, deviceId: target.deviceId, employeeId: target.employeeId };
        }
        return true;
      } catch (error) {
        if (scope.via) forgetHandoffRelay(scope.deviceId, sessionId);
        throw error;
      }
    },
  });
  if (signal.aborted || account !== useWebChatDockStore.getState().accountScopeKey ||
      !conversation || !destination?.employeeId || conversation.id === source.sessionId ||
      sourceKey === miniChatIdentityKey({ ...destination, employeeId: destination.employeeId }))
    return false;
  const replaceRoute = isSourceRoute();
  const replaceDock = hasDockSlot();
  if (replaceDock) {
    const title = resolveMiniChatTitle(conversation.title, conversation.sessionContext, { taskId });
    useWebChatDockStore.getState().replaceChat(source, {
      sessionId: destination.sessionId, deviceId: destination.deviceId,
      employeeId: destination.employeeId,
      ...title,
      taskId,
      participants: [{ id: destination.employeeId, name: conversation.agentName || 'Assistant' }],
    });
  }
  if (replaceRoute) useRemoteRouteStore.getState().replaceRoute({
    sessionId: destination.sessionId, deviceId: destination.deviceId, employeeId: destination.employeeId,
    sessionInitEmployeeId: destination.employeeId,
  });
  return replaceDock || replaceRoute;
}
