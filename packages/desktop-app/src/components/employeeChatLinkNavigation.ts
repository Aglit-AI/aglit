import { matchRemoteRoute } from '../config/remote-route-paths';
import { useToastStore } from '../hooks/useToast';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useWebChatDockStore } from '../stores/webChatDockStore';
import { resolveChatRouteTarget } from '../utils/chatRouteTarget';
import { buildRemoteChatReturnRoute } from '../utils/remoteChatReturnRoute';
import type { MiniChatDescriptor } from '../stores/webChatDockStore';
import type { GetChatResponse } from '../api/runtime-api';

const openWindowedChat = (chat: MiniChatDescriptor): void => {
  useWebChatDockStore.getState().openChat(chat, { authenticatedOwner: true });
  const current = useRemoteRouteStore.getState();
  if (
    current.deviceId === chat.deviceId &&
    current.workspaceId === chat.workspaceId &&
    current.sessionId === chat.sessionId
  ) {
    // The expanded route excludes this identity from the dock. Return it to
    // the windowed layout before the dock consumes the reveal request.
    current.pushRoute(buildRemoteChatReturnRoute(chat, chat.returnView ?? 'new-chat'));
    current.setRemoteSurfaceChatOpen(false);
  }
};

const openLinkedChat = async (
  deviceId: string,
  sessionId: string,
  workspaceId: string | null,
  expectedSessionId?: string
): Promise<void> => {
  const dock = useWebChatDockStore.getState();
  const accountScopeKey = dock.accountScopeKey;
  if (!accountScopeKey) throw new Error('Sign in to open this chat.');
  const existing = dock.chats.find(
    chat =>
      chat.sessionId === sessionId &&
      chat.deviceId === deviceId &&
      (!workspaceId || chat.workspaceId === workspaceId) &&
      (!expectedSessionId || chat.sessionId === expectedSessionId)
  );
  if (existing) {
    openWindowedChat(existing);
    return;
  }
  const resolvedWorkspaceId = workspaceId ?? useRemoteRouteStore.getState().workspaceId;
  if (!resolvedWorkspaceId) throw new Error('Select the chat’s workspace to open it.');

  // Resolve owner metadata through the authenticated read path. A URL is not an
  // authorization grant, and opening history must never initialize or run a chat.
  const { getRuntimeAPI } = await import('../api/runtime-api');
  const { readChatRouteTasks } = await import('../utils/readChatRouteTasks');
  let result: GetChatResponse | undefined;
  const target = await resolveChatRouteTarget(
    sessionId,
    {
      workspaceId: resolvedWorkspaceId,
      deviceId,
      agentId: null,
    },
    {
      readSession: async (identifier, scope) => {
        try {
          result = await getRuntimeAPI().getChat(
            identifier,
            null,
            { includeMessages: false, includeToolExecutions: false },
            scope.workspaceId,
            scope.deviceId,
            { revalidateAuthorization: true }
          );
          if (result.success === false || !(result.conversation ?? result.chat))
            throw new Error('This chat could not be opened with the current account.');
          const conversation = result.conversation ?? result.chat;
          return (
            conversation?.id === identifier &&
            (!scope.agentId || conversation.agentId === scope.agentId)
          );
        } catch (error) {
          if ((error as { status?: number }).status === 404) return false;
          throw error;
        }
      },
      findTasks: readChatRouteTasks,
    }
  );
  if (!target || !result || (expectedSessionId && target.sessionId !== expectedSessionId))
    throw new Error('No matching existing task chat is available.');
  const conversation = result.conversation ?? result.chat;
  const agentId = conversation?.agentId?.trim();
  if (
    result.success === false ||
    !conversation ||
    conversation.id !== target.sessionId ||
    !agentId ||
    useWebChatDockStore.getState().accountScopeKey !== accountScopeKey
  )
    throw new Error('This chat could not be opened with the current account.');
  openWindowedChat({
    sessionId: target.sessionId,
    deviceId: target.deviceId,
    workspaceId: target.workspaceId,
    agentId,
    title: conversation.title,
    participants: [{ id: agentId, name: 'Assistant' }],
    returnView: useRemoteRouteStore.getState().view === 'tasks' ? 'tasks' : 'new-chat',
  });
};

type LinkClick = Pick<
  MouseEvent,
  'defaultPrevented' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'button' | 'preventDefault'
>;

export const navigateEmployeeChatLink = (
  href: string,
  event: LinkClick,
  target?: string
): boolean => {
  if (
    event.defaultPrevented ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    event.button !== 0 ||
    target ||
    typeof window === 'undefined'
  ) {
    return false;
  }

  let url: URL;
  try {
    url = new URL(href, window.location.href);
  } catch {
    return false;
  }

  const route = url.origin === window.location.origin ? matchRemoteRoute(url.pathname) : null;
  if (
    route?.page !== 'chat' ||
    !route.deviceId ||
    !route.sessionId ||
    url.hash ||
    [...url.searchParams.keys()].some(key => !['workspaceId', 'mode', 'taskId'].includes(key))
  ) {
    return false;
  }

  event.preventDefault();
  const taskId = url.searchParams.get('taskId')?.trim();
  const workspaceId = route.workspaceId ?? url.searchParams.get('workspaceId');
  // Every internal link uses the dock, including links to the current route.
  // openChat queues an identity-scoped reveal which the dock consumes after mount.
  void openLinkedChat(
    route.deviceId,
    taskId || route.sessionId,
    workspaceId,
    taskId && taskId !== route.sessionId ? route.sessionId : undefined
  ).catch(error => {
    useToastStore
      .getState()
      .addToast(error instanceof Error ? error.message : 'Unable to open this chat.', 'error');
  });
  return true;
};
