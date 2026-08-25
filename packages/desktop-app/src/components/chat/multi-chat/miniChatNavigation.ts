import { usePageStore } from '../../../stores/pageStore';
import { useRemoteRouteStore } from '../../../stores/remoteRouteStore';
import {
  type MiniChatDescriptor,
  type MiniChatReturnView,
  useWebChatDockStore,
} from '../../../stores/webChatDockStore';
import { navigateToRemoteScopedChatSession } from '../../../utils/remoteScopedNavigation';
import { requestCloudflareRealtimeViewerHandoff } from '../live-stream/cloudflareRealtimeViewerHandoff';
import { runChatPresentationTransition } from './chatPresentationTransition';

const resolveReturnView = (chat: Pick<MiniChatDescriptor, 'returnView'>): MiniChatReturnView =>
  chat.returnView === 'tasks' ? 'tasks' : 'new-chat';

const requestDesktopStreamHandoff = (chat: Pick<MiniChatDescriptor, 'deviceId'>): void => {
  const deviceId = chat.deviceId?.trim();
  if (!deviceId) {
    return;
  }
  requestCloudflareRealtimeViewerHandoff({ deviceId, streamId: 'display-1' });
};

export function expandMiniChat(chat: MiniChatDescriptor): void {
  requestDesktopStreamHandoff(chat);
  runChatPresentationTransition(() => {
    navigateToRemoteScopedChatSession(chat.sessionId, {
      mode: 'text',
      agentId: chat.agentId,
      workspaceId: chat.workspaceId,
      deviceId: chat.deviceId,
    });
    usePageStore.getState().setCurrentView('new-chat');
  });
}

export function requestMiniChatStreamHandoff(chat: MiniChatDescriptor): void {
  requestDesktopStreamHandoff(chat);
}

export function leaveMiniChatSession(
  chat: Pick<MiniChatDescriptor, 'sessionId' | 'agentId' | 'returnView'>,
  options?: { close?: boolean }
): void {
  if (options?.close) {
    useWebChatDockStore.getState().closeChat(chat.sessionId);
  }
  const returnView = resolveReturnView(chat);
  useRemoteRouteStore.getState().pushRoute({
    view: returnView,
    sessionId: null,
    agentId: chat.agentId || null,
  });
  usePageStore.getState().setCurrentView(returnView);
}

export function minimizeMiniChatSession(chat: MiniChatDescriptor): void {
  requestDesktopStreamHandoff(chat);
  runChatPresentationTransition(() => {
    useWebChatDockStore.getState().openChat(chat);
    leaveMiniChatSession(chat);
  });
}

export function closeMiniChat(chat: MiniChatDescriptor): void {
  const currentSessionId = useRemoteRouteStore.getState().sessionId?.trim() || '';
  useWebChatDockStore.getState().closeChat(chat.sessionId);
  if (currentSessionId && currentSessionId === chat.sessionId) {
    leaveMiniChatSession(chat);
  }
}
