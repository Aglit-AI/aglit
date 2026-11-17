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

type Destination = NonNullable<SessionContext['reassignmentTarget']>;

/** Follow a committed handoff only while the original dock slot or route still owns the view. */
export async function followOpenTaskReassignment(
  source: MiniChatIdentity,
  target: Destination,
  taskId: string,
  signal: AbortSignal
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
  const destination = await resolveChatRouteTarget(target.sessionId, target, {
    findTasks: async () => [],
    readSession: async (sessionId, scope) => {
      const result = await getRuntimeAPI().getChat(sessionId, scope.employeeId,
        { includeMessages: false, includeToolExecutions: false }, scope.deviceId,
        { revalidateAuthorization: true, signal });
      const read = (result.conversation ?? result.chat) as SessionConversation | undefined;
      if (signal.aborted || result.success === false || !read || read.id !== sessionId ||
          read.employeeId !== scope.employeeId || resolveSessionTaskId(read) !== taskId ||
          !customerHostChatDeviceMatches(scope.deviceId, read.sessionContext?.deviceId,
            read.employeeId)) return false;
      conversation = read;
      return readChatForwardingTarget(read, sessionId, scope) ?? true;
    },
  });
  if (signal.aborted || account !== useWebChatDockStore.getState().accountScopeKey ||
      !conversation || !destination?.employeeId ||
      sourceKey === miniChatIdentityKey({ ...destination, employeeId: destination.employeeId }))
    return false;
  const replaceRoute = isSourceRoute();
  const replaceDock = hasDockSlot();
  if (replaceDock) {
    const title = resolveMiniChatTitle(conversation.title, conversation.sessionContext, { taskId });
    useWebChatDockStore.getState().replaceChat(source, {
      ...destination,
      employeeId: destination.employeeId,
      ...title,
      taskId,
      participants: [{ id: destination.employeeId, name: conversation.agentName || 'Assistant' }],
    });
  }
  if (replaceRoute) useRemoteRouteStore.getState().replaceRoute({
    ...destination, sessionInitEmployeeId: destination.employeeId,
  });
  return replaceDock || replaceRoute;
}
