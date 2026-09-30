import { matchRemoteRoute } from '../config/remote-route-paths';
import { useToastStore } from '../hooks/useToast';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useWebChatDockStore } from '../stores/webChatDockStore';

const revealChat = (): void => {
  window.requestAnimationFrame(() => {
    document
      .querySelector<HTMLElement>('.aglit-new-chat-drawer')
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  });
};

const openLinkedChat = async (
  deviceId: string,
  sessionId: string,
  workspaceId: string | null
): Promise<void> => {
  const dock = useWebChatDockStore.getState();
  const accountScopeKey = dock.accountScopeKey;
  if (!accountScopeKey) throw new Error('Sign in to open this chat.');
  const existing = dock.chats.find(
    chat => chat.sessionId === sessionId && chat.deviceId === deviceId &&
      (!workspaceId || chat.workspaceId === workspaceId)
  );
  if (existing) {
    dock.openChat(existing, { authenticatedOwner: true });
    revealChat();
    return;
  }
  const resolvedWorkspaceId = workspaceId ?? useRemoteRouteStore.getState().workspaceId;
  if (!resolvedWorkspaceId) throw new Error('Select the chat’s workspace to open it.');

  // Resolve owner metadata through the authenticated read path. A URL is not an
  // authorization grant, and opening history must never initialize or run a chat.
  const { getRuntimeAPI } = await import('../api/runtime-api');
  const result = await getRuntimeAPI().getChat(
    sessionId,
    null,
    { includeMessages: false, includeToolExecutions: false },
    resolvedWorkspaceId,
    deviceId
  );
  const conversation = result.conversation ?? result.chat;
  const agentId = conversation?.agentId?.trim();
  if (
    result.success === false || !conversation || conversation.id !== sessionId || !agentId ||
    useWebChatDockStore.getState().accountScopeKey !== accountScopeKey
  ) throw new Error('This chat could not be opened with the current account.');
  useWebChatDockStore.getState().openChat({
    sessionId,
    deviceId,
    workspaceId: resolvedWorkspaceId,
    agentId,
    title: conversation.title,
    participants: [{ id: agentId, name: 'Assistant' }],
    returnView: useRemoteRouteStore.getState().view === 'tasks' ? 'tasks' : 'new-chat',
  }, { authenticatedOwner: true });
  revealChat();
};

type LinkClick = Pick<
  MouseEvent,
  | 'defaultPrevented'
  | 'metaKey'
  | 'ctrlKey'
  | 'shiftKey'
  | 'altKey'
  | 'button'
  | 'preventDefault'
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
    [...url.searchParams.keys()].some(key => key !== 'workspaceId' && key !== 'mode')
  ) {
    return false;
  }

  event.preventDefault();
  const current = useRemoteRouteStore.getState();
  if (current.deviceId === route.deviceId && current.sessionId === route.sessionId) {
    current.setRemoteSurfaceChatOpen(true);
    revealChat();
  } else {
    void openLinkedChat(
      route.deviceId,
      route.sessionId,
      route.workspaceId ?? url.searchParams.get('workspaceId')
    ).catch(error => {
      useToastStore.getState().addToast(
        error instanceof Error ? error.message : 'Unable to open this chat.', 'error'
      );
    });
  }
  return true;
};