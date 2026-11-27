import { isFloatingChatViewport } from '../constants/responsiveLayout';
import { loadRemoteDeviceInventory } from '../stores/remoteDeviceInventory';
import { resolveEmployeeChatDevice } from '../utils/employeeChatDevice';
import { matchRemoteRoute } from '../config/remote-route-paths';
import { useToastStore } from '../hooks/useToast';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useWebChatDockStore } from '../stores/webChatDockStore';
import { resolveChatRouteTarget } from '../utils/chatRouteTarget';
import { buildRemoteChatReturnRoute } from '../utils/remoteChatReturnRoute';
import type { MiniChatDescriptor } from '../stores/webChatDockStore';
import type { GetChatResponse } from '../api/runtime-api';
import type { SessionConversation } from '@aglit-ai/types';

// A full-size route must switch the employee before any authenticated reads.
// The mounted chat resolves ownership and task bindings after scope bootstrap.
const openFullSizeEmployeeChat = (
  deviceId: string,
  sessionId: string,
  mode: 'text' | 'voice' = 'text',
  employeeId: string | null = null
): boolean => {
  if (typeof window === 'undefined' || isFloatingChatViewport(window)) return false;
  useRemoteRouteStore.getState().pushRoute({
    deviceId,
    view: 'chat',
    sessionId,
    mode,
    employeeId,
    sessionInitEmployeeId: employeeId,
  });
  return true;
};

export const openWindowedChat = (chat: MiniChatDescriptor): void => {
  const current = useRemoteRouteStore.getState();
  if (typeof window !== 'undefined' && !isFloatingChatViewport(window)) {
    current.pushRoute({
      deviceId: chat.deviceId,
      view: 'chat',
      sessionId: chat.sessionId,
      mode: 'text',
      employeeId: chat.employeeId,
      sessionInitEmployeeId: chat.employeeId,
    });
    return;
  }
  useWebChatDockStore.getState().openChat(chat, { authenticatedOwner: true, highlight: true });
  if (current.deviceId === chat.deviceId && current.sessionId === chat.sessionId) {
    // The expanded route excludes this identity from the dock. Return it to
    // the windowed layout before the dock consumes the reveal request.
    current.pushRoute(buildRemoteChatReturnRoute(chat, chat.returnView ?? 'new-chat'));
    current.setRemoteSurfaceChatOpen(false);
  }
};

// Task links name the task ID in the session slot, while the open card is keyed by
// its run session. Match either so the existing card is focused in place instead
// of mounting a second card (and a second desktop stream) for the same task.
const findOpenDockChat = (
  deviceId: string | null,
  identifier: string,
  employeeId?: string,
  expectedSessionId?: string
): MiniChatDescriptor | undefined =>
  useWebChatDockStore.getState().chats.find(
    chat =>
      (chat.sessionId === identifier || chat.taskId === identifier) &&
      (!deviceId || chat.deviceId === deviceId) &&
      (!expectedSessionId || chat.sessionId === expectedSessionId || chat.taskId === identifier) &&
      (!employeeId || chat.employeeId === employeeId)
  );

const openLinkedChat = async (
  deviceId: string,
  sessionId: string,
  expectedSessionId?: string,
  expectedEmployeeId?: string
): Promise<void> => {
  const dock = useWebChatDockStore.getState();
  const accountScopeKey = dock.accountScopeKey;
  if (!accountScopeKey) throw new Error('Sign in to open this chat.');
  const existing = findOpenDockChat(deviceId, sessionId, expectedEmployeeId, expectedSessionId);
  if (existing) {
    openWindowedChat(existing);
    return;
  }

  // Resolve owner metadata through the authenticated read path. A URL is not an
  // authorization grant, and opening history must never initialize or run a chat.
  const { getRuntimeAPI } = await import('../api/runtime-api');
  const { readChatRouteTasks } = await import('../utils/readChatRouteTasks');
  const { readChatForwardingTarget } = await import('../utils/chatRouteSessionRead');
  let result: GetChatResponse | undefined;
  let expectedSessionForwarded = false;
  const target = await resolveChatRouteTarget(
    sessionId,
    {
      deviceId,
      employeeId: expectedEmployeeId ?? null,
    },
    {
      readSession: async (identifier, scope) => {
        try {
          result = await getRuntimeAPI().getChat(
            identifier,
            scope.employeeId,
            { includeMessages: false, includeToolExecutions: false },
            scope.deviceId,
            { revalidateAuthorization: true }
          );
          if (result.success === false || !(result.conversation ?? result.chat))
            throw new Error('This chat could not be opened with the current account.');
          const conversation = (result.conversation ?? result.chat) as SessionConversation;
          const forwarding = readChatForwardingTarget(conversation, identifier, scope);
          if (forwarding) {
            if (identifier === expectedSessionId && scope.deviceId === deviceId &&
                scope.employeeId === (expectedEmployeeId ?? null)) expectedSessionForwarded = true;
            return forwarding;
          }
          return (
            conversation?.id === identifier &&
            (!scope.employeeId || conversation.employeeId === scope.employeeId)
          );
        } catch (error) {
          if ((error as { status?: number }).status === 404) return false;
          throw error;
        }
      },
      findTasks: readChatRouteTasks,
    }
  );
  if (!target || !result ||
      (expectedSessionId && target.sessionId !== expectedSessionId && !expectedSessionForwarded))
    throw new Error('This chat is closed or no longer available.');
  const conversation = result.conversation ?? result.chat;
  const employeeId = conversation?.employeeId?.trim();
  if (
    result.success === false ||
    !conversation ||
    conversation.id !== target.sessionId ||
    !employeeId ||
    useWebChatDockStore.getState().accountScopeKey !== accountScopeKey
  )
    throw new Error('This chat could not be opened with the current account.');
  const resolvedExisting = findOpenDockChat(target.deviceId, target.sessionId, employeeId) ??
    (target.sessionId !== sessionId ? findOpenDockChat(target.deviceId, sessionId, employeeId) : undefined);
  if (resolvedExisting) {
    openWindowedChat(resolvedExisting);
    return;
  }
  openWindowedChat({
    sessionId: target.sessionId,
    deviceId: target.deviceId,
    employeeId,
    title: conversation.title,
    participants: [{ id: employeeId, name: 'Assistant' }],
    returnView: useRemoteRouteStore.getState().view === 'tasks' ? 'tasks' : 'new-chat',
  });
};

type LinkClick = Pick<
  MouseEvent,
  'defaultPrevented' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'button' | 'preventDefault'
> & { target?: EventTarget | null };

// A link whose chat can no longer be opened (closed, removed or not shared)
// flickers so the click visibly registered, and a toast says why.
const flickerUnavailableLink = (event: LinkClick): void => {
  const anchor = event.target instanceof Element ? event.target.closest('a') : null;
  if (!anchor?.isConnected || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  anchor.animate?.(
    [{ opacity: 1 }, { opacity: 0.25 }, { opacity: 1 }, { opacity: 0.25 }, { opacity: 1 }],
    { duration: 600, easing: 'ease-in-out' }
  );
};

export const openWindowedEmployeeChat = (deviceId: string, sessionId: string): void => {
  if (openFullSizeEmployeeChat(deviceId, sessionId)) return;
  void openLinkedChat(deviceId, sessionId).catch(error => {
    useToastStore
      .getState()
      .addToast(error instanceof Error ? error.message : 'Unable to open this chat.', 'error');
  });
};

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
    (target && target !== '_self') ||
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

  const route = url.origin === window.location.origin ? matchRemoteRoute(url.pathname, url.search) : null;
  if (
    route?.page !== 'chat' ||
    !route.employeeId ||
    !route.sessionId ||
    url.hash ||
    url.searchParams.get('fullScreen') === 'true' ||
    [...url.searchParams.keys()].some(key => !['employeeId', 'sessionId', 'mode', 'deviceId', 'taskId', 'fullScreen'].includes(key))
  ) {
    return false;
  }

  event.preventDefault();
  const taskId = url.searchParams.get('taskId')?.trim();
  const { employeeId, sessionId } = route;
  // Already open in the dock: focus that card now. No route change, remount or
  // network round trip, so its live desktop stream keeps playing.
  const openCard = !isFloatingChatViewport(window) ? undefined : findOpenDockChat(
    url.searchParams.get('deviceId')?.trim() || null,
    taskId || sessionId,
    employeeId,
    taskId && taskId !== sessionId ? sessionId : undefined
  );
  if (openCard) {
    openWindowedChat(openCard);
    return true;
  }
  const account = useWebChatDockStore.getState().accountScopeKey;
  void (async () => {
    const inventory = await loadRemoteDeviceInventory();
    if (account !== useWebChatDockStore.getState().accountScopeKey) return;
    const target = resolveEmployeeChatDevice(inventory.devices, employeeId, url.searchParams.get('deviceId'), true);
    if (!target) throw new Error('This employee is not available to the current account.');
    if (openFullSizeEmployeeChat(target.deviceId, taskId || sessionId,
      url.searchParams.get('mode') === 'voice' ? 'voice' : 'text', employeeId)) return;
    await openLinkedChat(target.deviceId, taskId || sessionId,
      taskId && taskId !== sessionId ? sessionId : undefined, employeeId);
  })().catch(error => {
    flickerUnavailableLink(event);
    useToastStore
      .getState()
      .addToast(error instanceof Error ? error.message : 'This chat is closed or no longer available.', 'error');
  });
  return true;
};

/** Intercept in-app anchors before individual cards can replace the full-screen route. */
export const installEmployeeChatLinkInterceptor = (): (() => void) => {
  const handleClick = (event: MouseEvent): void => {
    const element = event.target instanceof Element ? event.target : null;
    const anchor = element?.closest<HTMLAnchorElement>('a[href]');
    if (!anchor || anchor.hasAttribute('download') || anchor.hasAttribute('data-managed-chat-link')) return;
    if (navigateEmployeeChatLink(anchor.href, event, anchor.target)) {
      event.stopPropagation();
    }
  };
  document.addEventListener('click', handleClick, true);
  return () => document.removeEventListener('click', handleClick, true);
};
