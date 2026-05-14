import type { ChatUIMode } from '@aglit-ai/types';

import type { View } from '../stores/pageStore';
import { ROOT_AGENT_ID } from '../components/chat/dialog/types';
import { readMetaContent } from '../config/api-auth-storage';
import { isRemoteDevHostLocation, matchRemoteRoute } from '../config/remote-route-paths';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';

const REMOTE_SCOPED_VIEWS = new Set<View>([
  'new-chat',
  'home',
  'chat',
  'container',
  'computer',
  'terminal',
]);

export function isRemoteScopedLocation(): boolean {
  const routeState = useRemoteRouteStore.getState();
  const remoteScope = useRemoteScopeStore.getState();
  if (routeState.deviceId && routeState.workspaceId) {
    return true;
  }
  if (remoteScope.enabled) {
    return true;
  }
  if (typeof window === 'undefined') {
    return false;
  }
  if (readMetaContent('aglit-app-surface') === 'remote') {
    return true;
  }
  if (isRemoteDevHostLocation(window.location)) {
    return true;
  }
  return matchRemoteRoute(window.location.pathname).matched;
}

function toSurface(
  view: View
): 'home' | 'chat' | 'new-chat' | 'container' | 'computer' | 'terminal' | null {
  if (view === 'home') {
    return 'home';
  }
  if (view === 'new-chat') {
    return 'new-chat';
  }
  if (view === 'chat') {
    return 'chat';
  }
  if (view === 'container') {
    return 'terminal';
  }
  if (view === 'computer') {
    return 'computer';
  }
  if (view === 'terminal') {
    return 'terminal';
  }
  return null;
}

export function getRemoteScopedReferenceIdFromUrl(): string | null {
  return useRemoteRouteStore.getState().workspaceId;
}

export function syncRemoteScopedUrlForView(view: View): void {
  if (!isRemoteScopedLocation() || !REMOTE_SCOPED_VIEWS.has(view)) {
    return;
  }

  const surface = toSurface(view);
  if (!surface) {
    return;
  }

  const state = useRemoteRouteStore.getState();
  state.replaceRoute({
    view: surface,
    sessionId: view === 'chat' ? state.sessionId : null,
    agentId: view === 'chat' ? state.agentId : null,
  });
}

export function notifyRemoteChatSessionChanged(
  sessionId: string | null,
  agentId: string | null
): void {
  if (typeof window === 'undefined') {
    return;
  }

  const message = {
    type: 'remoteChatSessionChanged',
    sessionId,
    agentId,
  };
  try {
    const bridge = (
      window as Window & { ReactNativeWebView?: { postMessage?: (value: string) => void } }
    ).ReactNativeWebView;
    if (typeof bridge?.postMessage === 'function') {
      bridge.postMessage(JSON.stringify(message));
    }
  } catch (error) {
    console.warn('[remoteScopedNavigation] Failed to notify native chat session change', error);
  }
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(message, '*');
    }
  } catch (error) {
    console.warn('[remoteScopedNavigation] Failed to notify parent chat session change', error);
  }
}

export function navigateToRemoteScopedChatSession(
  sessionId: string,
  options?: {
    mode?: ChatUIMode;
    agentId?: string;
  }
): void {
  const state = useRemoteRouteStore.getState();
  if (!state.workspaceId) {
    return;
  }

  const trimmedSessionId = sessionId.trim();
  if (!trimmedSessionId) {
    return;
  }
  const trimmedAgentId = typeof options?.agentId === 'string' ? options.agentId.trim() : '';
  state.pushRoute({
    view: 'chat',
    sessionId: trimmedSessionId,
    mode: options?.mode === 'voice' ? 'voice' : 'text',
    agentId: state.workspaceId && trimmedAgentId === ROOT_AGENT_ID ? null : trimmedAgentId || null,
    sessionInitAgentId: trimmedAgentId || null,
  });
  notifyRemoteChatSessionChanged(
    trimmedSessionId,
    state.workspaceId && trimmedAgentId === ROOT_AGENT_ID ? null : trimmedAgentId || null
  );
}
