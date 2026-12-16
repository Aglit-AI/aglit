import { isFloatingChatViewport } from '../../../constants/responsiveLayout';
import { buildRemoteChatReturnRoute } from '../../../utils/remoteChatReturnRoute';
import { withNextHistoryDepth } from '../../../utils/appHistoryDepth';
import { buildAppChatUrl, navigateWithinApp } from '../../../utils/appNavigation';
import { hasNativeLocalChatRead } from '../../../utils/warmChatRead';
import { useChatCompanionPageStore } from '../../../stores/chatCompanionPageStore';
import { usePageStore } from '../../../stores/pageStore';
import { useRemoteRouteStore } from '../../../stores/remoteRouteStore';
import {
  isDesktopStream,
  isTerminalStream,
  isFileStream,
  useLiveStreamStore,
} from '../../../stores/liveStreamStore';
import { useFocusedLiveStreamStore } from '../../../stores/focusedLiveStreamStore';
import {
  type MiniChatDescriptor,
  type MiniChatReturnView,
  useWebChatDockStore,
} from '../../../stores/webChatDockStore';
import {
  navigateToRemoteScopedChatSession,
  readPreferredRemoteChatSurface,
  setPreferredRemoteChatDesktopSnapshot,
  setPreferredRemoteChatSurface,
} from '../../../utils/remoteScopedNavigation';
import { buildRemoteDesktopStreamSessionId } from '../remoteDesktopSessionIds';
import { requestCloudflareRealtimeViewerHandoff } from '../live-stream/cloudflareRealtimeViewerHandoff';
import { runChatPresentationTransition } from './chatPresentationTransition';

let expandedChat: MiniChatDescriptor | null = null;
let explicitLeaveSessionId: string | null = null;

/** The full-page chat reports which chat it shows, so leaving it for another page can window it. */
export function setExpandedMiniChat(chat: MiniChatDescriptor | null): void {
  expandedChat = chat;
}

export function clearExpandedMiniChat(chat: MiniChatDescriptor | null): void {
  if (expandedChat === chat) expandedChat = null;
}

export function minimizeExpandedChatForStream(): void {
  const chat = expandedChat;
  const route = useRemoteRouteStore.getState();
  if (!chat || route.view !== 'chat' || route.sessionId !== chat.sessionId ||
      (route.employeeId && route.employeeId !== chat.employeeId) ||
      (route.deviceId && route.deviceId !== chat.deviceId)) return;
  explicitLeaveSessionId = chat.sessionId;
  const dock = useWebChatDockStore.getState();
  dock.openChat({ ...chat, returnView: 'new-chat' });
  dock.updateChat(chat, { minimized: true });
}

/**
 * Navigating from an expanded chat to another page keeps the chat open as a
 * window: it joins the dock, scrolls into view and pulses blue.
 */
export function watchExpandedChatNavigation(): () => void {
  return useRemoteRouteStore.subscribe((route, previous) => {
    if (previous.view !== 'chat' || route.view === 'chat' || !previous.sessionId) return;
    // Back can arrive before the full-page chat has mounted. Match the
    // outgoing route by owner as well as session, even during that interval.
    const matchesPrevious = (item: MiniChatDescriptor) =>
      item.sessionId === previous.sessionId &&
      (!previous.employeeId || item.employeeId === previous.employeeId) &&
      (!previous.deviceId || item.deviceId === previous.deviceId);
    const chat = expandedChat && matchesPrevious(expandedChat) ? expandedChat : null;
    const explicitLeave = explicitLeaveSessionId === previous.sessionId;
    explicitLeaveSessionId = null;
    if (explicitLeave) return;
    if (typeof window === 'undefined' || !isFloatingChatViewport(window)) return;
    // An employee switch should leave the destination workspace clear. Only
    // collapse an existing card, without recreating a closed or linked chat.
    const outgoing = chat ?? (previous.employeeId && previous.deviceId
      ? useWebChatDockStore.getState().chats.find(matchesPrevious)
      : null);
    if (outgoing && route.view === 'new-chat' && (
      (route.employeeId && route.employeeId !== outgoing.employeeId) ||
      (route.deviceId && route.deviceId !== outgoing.deviceId)
    )) {
      useWebChatDockStore.getState().updateChat(outgoing, { minimized: true });
      return;
    }
    if (!chat) return;
    useWebChatDockStore.getState().openChat(
      { ...chat, returnView: route.view === 'tasks' ? 'tasks' : 'new-chat' },
      { highlight: true }
    );
  });
}

const resolveReturnView = (chat: Pick<MiniChatDescriptor, 'returnView'>): MiniChatReturnView =>
  chat.returnView === 'tasks' ? 'tasks' : 'new-chat';

const requestDesktopStreamHandoff = (
  chat: Pick<MiniChatDescriptor, 'employeeId' | 'deviceId' >,
  streamId = 'display-1'
): void => {
  const employeeId = chat.employeeId.trim();
  const deviceId = chat.deviceId?.trim();
  if (!employeeId || !deviceId) {
    return;
  }
  requestCloudflareRealtimeViewerHandoff({
    employeeId,
    deviceId,
    streamId,
  });
};

export function expandMiniChat(chat: MiniChatDescriptor): void {
  const dock = useWebChatDockStore.getState();
  void dock.viewChatUpdate(chat);
  // A verified local transcript belongs to the native shell. Sending that shell
  // to an employee Console URL switches its transport and starts web sign-in.
  if (hasNativeLocalChatRead(dock.accountScopeKey, chat.deviceId, chat.employeeId, chat.sessionId) &&
      navigateWithinApp(buildAppChatUrl(chat.employeeId, chat.sessionId))) {
    usePageStore.getState().setCurrentView('new-chat');
    return;
  }
  const desktopSessionId = buildRemoteDesktopStreamSessionId({
    deviceId: chat.deviceId,
    remoteScoped: true,
  });
  const { streams } = useLiveStreamStore.getState();
  const { selectedStreamIds } = useFocusedLiveStreamStore.getState();
  const sessionIds = [
    chat.sessionId,
    ...(chat.deviceId ? [desktopSessionId] : []),
  ];
  const selected = sessionIds
    .map(sessionId => streams[sessionId]?.[selectedStreamIds[sessionId]])
    .find(stream => stream && !isTerminalStream(stream) && !isFileStream(stream));
  const candidates = sessionIds.flatMap(sessionId => {
    const sessionStreams = streams[sessionId] ?? {};
    const selected = sessionStreams[selectedStreamIds[sessionId]];
    return selected && isDesktopStream(selected)
      ? [selected]
      : Object.values(sessionStreams).filter(isDesktopStream);
  });
  const desktopStream = selected ?? candidates.find(stream => stream.status === 'running');
  if (desktopStream) {
    if (chat.deviceId) setPreferredRemoteChatSurface(chat.sessionId, 'desktop');
    setPreferredRemoteChatDesktopSnapshot(chat.sessionId, desktopStream);
    useFocusedLiveStreamStore.getState().setSelectedStream({
      sessionId: chat.sessionId,
      streamId: desktopStream.streamId,
    });
    requestDesktopStreamHandoff(chat, desktopStream.streamId);
  } else if (readPreferredRemoteChatSurface(chat.sessionId) === 'desktop') {
    setPreferredRemoteChatSurface(chat.sessionId, null);
  }
  runChatPresentationTransition(() => {
    navigateToRemoteScopedChatSession(chat.sessionId, {
      fullScreen: true,
      mode: 'text',
      employeeId: chat.employeeId,
      deviceId: chat.deviceId,
    });
    usePageStore.getState().setCurrentView('new-chat');
  });
}

/** Select the outer desktop stage without opening the dock's conversation. */
export function selectMiniChatDesktop(
  chat: Pick<MiniChatDescriptor, 'employeeId' | 'deviceId'>
): void {
  if (!chat.employeeId?.trim() || !chat.deviceId?.trim()) return;
  const sessionId = buildRemoteDesktopStreamSessionId({ deviceId: chat.deviceId, remoteScoped: true });
  const desktops = Object.values(useLiveStreamStore.getState().streams[sessionId] ?? {})
    .filter(isDesktopStream);
  const desktop = desktops.find(stream => stream.status === 'running') ?? desktops[0];
  const streamId = desktop?.streamId || 'display-1';
  requestDesktopStreamHandoff(chat, streamId);
  const inline = typeof window !== 'undefined' && isFloatingChatViewport(window);
  const route = useRemoteRouteStore.getState();
  if (inline) minimizeExpandedChatForStream();
  const selectOwner = inline && route.view === 'new-chat' ? route.replaceRoute : route.pushRoute;
  selectOwner({
    view: 'new-chat',
    sessionId: null,
    employeeId: chat.employeeId,
    sessionInitEmployeeId: chat.employeeId,
    deviceId: chat.deviceId,
  });
  useFocusedLiveStreamStore.getState().focusStream({
    sessionId, streamId, source: 'mini-chat-thumbnail', fullscreen: !inline,
    employeeId: chat.employeeId, deviceId: chat.deviceId,
  });
  usePageStore.getState().setCurrentView('new-chat');
}

export function requestMiniChatStreamHandoff(chat: MiniChatDescriptor): void {
  requestDesktopStreamHandoff(chat);
}

function isRoutedChat(chat: MiniChatDescriptor): boolean {
  const route = useRemoteRouteStore.getState();
  return route.view === 'chat' && route.sessionId === chat.sessionId &&
    (!route.employeeId || route.employeeId === chat.employeeId) &&
    (!route.deviceId || route.deviceId === chat.deviceId);
}

export async function leaveMiniChatSession(
  chat: MiniChatDescriptor,
  options?: { close?: boolean }
): Promise<void> {
  if (!isRoutedChat(chat)) return;
  // Minimize, Close and Back leave on purpose; don't turn the chat into a window.
  explicitLeaveSessionId = chat.sessionId;
  const route = useRemoteRouteStore.getState();
  const companion = options?.close ? useChatCompanionPageStore.getState() : null;
  const companionPage = companion?.pages[chat.sessionId];
  if (options?.close) {
    // Fullscreen launches, including Ask Oncall, can have no dock entry to dismiss.
    await useWebChatDockStore.getState().closeChat(chat.sessionId, chat);
    const currentRoute = useRemoteRouteStore.getState();
    if (!isRoutedChat(chat) || currentRoute.deviceId !== route.deviceId ||
        currentRoute.employeeId !== route.employeeId) return;
  }
  if (companionPage === 'projects' && typeof window !== 'undefined') {
    const query = new URLSearchParams();
    const view = companion?.projectViews[chat.sessionId];
    if (view) query.set('view', view);
    const state = withNextHistoryDepth({
      aglitRemoteRouteScope: { deviceId: chat.deviceId, employeeId: chat.employeeId, sessionId: null },
    });
    window.history.pushState(state, '', query.size ? `/projects?${query}` : '/projects');
    window.dispatchEvent(new Event('aglit:remote-url-changed'));
    return;
  }
  const returnView = companionPage === 'tasks' ? 'tasks' : resolveReturnView(chat);
  useRemoteRouteStore.getState().pushRoute(buildRemoteChatReturnRoute(chat, returnView));
  usePageStore.getState().setCurrentView(returnView);
}

export function minimizeMiniChatSession(chat: MiniChatDescriptor): void {
  requestDesktopStreamHandoff(chat);
  runChatPresentationTransition(() => {
    const dockChat = { ...chat, returnView: 'new-chat' as const };
    useWebChatDockStore.getState().openChat(dockChat);
    leaveMiniChatSession(dockChat);
  });
}

export async function closeMiniChat(chat: MiniChatDescriptor): Promise<void> {
  const wasRouted = isRoutedChat(chat);
  if (!(await useWebChatDockStore.getState().closeChat(chat.sessionId, chat))) return;
  // A handoff or another open can change the active route during dismissal.
  if (wasRouted) await leaveMiniChatSession(chat);
}
