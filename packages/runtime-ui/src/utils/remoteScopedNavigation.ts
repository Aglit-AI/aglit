import type { ChatUIMode, LiveStream } from '@aglit-ai/types';

import { isPrivateNativeRuntimeView } from '../api/private-native-runtime';
import type { View } from '../stores/pageStore';
import { isFloatingChatViewport } from '../constants/responsiveLayout';
import { ROOT_EMPLOYEE_ID } from '../components/chat/dialog/types';
import { openWindowedEmployeeChat } from '../components/employeeChatLinkNavigation';
import { readMetaContent } from '../config/api-auth-storage';
import { isLocalDesktopRoute, isRemoteDevHostLocation, matchRemoteRoute } from '../config/remote-route-paths';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { useRemoteWorkspaceSelectionStore } from '../stores/remoteWorkspaceSelectionStore';

const REMOTE_SCOPED_VIEWS = new Set<View>([
  'new-chat',
  'home',
  'chat',
  'tasks',
  'container',
  'computer',
  'terminal',
]);

export function isRemoteScopedLocation(): boolean {
  if (isPrivateNativeRuntimeView()) return false;
  // A saved remote scope must not turn the original native entry into a remote
  // page. Explicit /devices routes continue to select a remote computer.
  if (typeof window !== 'undefined' && isLocalDesktopRoute(window.location.pathname)) return false;
  const routeState = useRemoteRouteStore.getState();
  const remoteScope = useRemoteScopeStore.getState();
  if (routeState.deviceId) {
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
): 'home' | 'chat' | 'new-chat' | 'tasks' | 'container' | 'computer' | 'terminal' | null {
  if (view === 'home') {
    return 'home';
  }
  if (view === 'new-chat') {
    return 'new-chat';
  }
  if (view === 'chat') {
    return 'chat';
  }
  if (view === 'tasks') {
    return 'tasks';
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
  return null;
}

export function syncRemoteScopedUrlForView(
  view: View,
  options: { history?: 'push' | 'replace' } = {}
): void {
  if (!isRemoteScopedLocation() || !REMOTE_SCOPED_VIEWS.has(view)) {
    return;
  }

  const surface = toSurface(view);
  if (!surface) {
    return;
  }

  const state = useRemoteRouteStore.getState();
  const routeFromLocation =
    typeof window !== 'undefined' ? matchRemoteRoute(window.location.pathname ?? '') : null;
  const routeMatchesCurrentScope =
    routeFromLocation?.matched &&
    routeFromLocation.deviceId &&
    (!state.deviceId || state.deviceId === routeFromLocation.deviceId);
  if (
    options.history !== 'push' &&
    surface === 'new-chat' &&
    routeMatchesCurrentScope &&
    routeFromLocation.page === 'chat' &&
    routeFromLocation.sessionId
  ) {
    state.replaceRoute({
      deviceId: routeFromLocation.deviceId,
      view: 'chat',
      sessionId: routeFromLocation.sessionId,
      employeeId: state.employeeId,
    });
    return;
  }
  const shouldKeepSessionContext =
    surface === 'chat' || surface === 'computer' || surface === 'terminal';
  const updateRoute = options.history === 'push' ? state.pushRoute : state.replaceRoute;
  updateRoute({
    view: surface,
    sessionId: shouldKeepSessionContext ? state.sessionId : null,
    employeeId: shouldKeepSessionContext ? state.employeeId : null,
  });
}

export function notifyRemoteChatSessionChanged(
  sessionId: string | null,
  employeeId: string | null
): void {
  if (typeof window === 'undefined') {
    return;
  }

  const message = {
    type: 'remoteChatSessionChanged',
    sessionId,
    employeeId,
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

export type RemoteChatPreferredSurface = 'desktop' | 'terminal';

export interface RemoteChatTerminalSessionDescriptor {
  sessionId: string;
  streamId: string;
  terminalSessionId?: string | null;
  employeeId?: string | null;
}

const REMOTE_CHAT_PREFERRED_SURFACE_PREFIX = 'aglit.remoteChat.preferredSurface:';
const REMOTE_CHAT_TERMINAL_SESSION_PREFIX = 'aglit.remoteChat.terminalSession:';
const REMOTE_CHAT_DESKTOP_SNAPSHOT_PREFIX = 'aglit.remoteChat.desktopSnapshot:';
const REMOTE_CHAT_DESKTOP_SNAPSHOT_FRAME_LIMIT = 120;

export function setPreferredRemoteChatSurface(
  sessionId: string | null,
  surface: RemoteChatPreferredSurface | null
): void {
  const trimmedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!trimmedSessionId || typeof window === 'undefined') {
    return;
  }
  try {
    if (surface === null) {
      window.sessionStorage.removeItem(
        `${REMOTE_CHAT_PREFERRED_SURFACE_PREFIX}${trimmedSessionId}`
      );
      return;
    }
    window.sessionStorage.setItem(
      `${REMOTE_CHAT_PREFERRED_SURFACE_PREFIX}${trimmedSessionId}`,
      surface
    );
  } catch {
    // Best effort; the chat page still falls back to its default stream preferences.
  }
}

export function readPreferredRemoteChatSurface(
  sessionId: string | null
): RemoteChatPreferredSurface | null {
  const trimmedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!trimmedSessionId || typeof window === 'undefined') {
    return null;
  }
  try {
    const value = window.sessionStorage.getItem(
      `${REMOTE_CHAT_PREFERRED_SURFACE_PREFIX}${trimmedSessionId}`
    );
    return value === 'desktop' || value === 'terminal' ? value : null;
  } catch {
    return null;
  }
}

export function setPreferredRemoteChatDesktopSnapshot(
  sessionId: string | null,
  snapshot: LiveStream | null
): void {
  const trimmedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!trimmedSessionId || !snapshot || typeof window === 'undefined') {
    return;
  }
  const streamId = snapshot.streamId?.trim();
  if (!streamId) {
    return;
  }
  const frames = Array.isArray(snapshot.frames)
    ? snapshot.frames.slice(-REMOTE_CHAT_DESKTOP_SNAPSHOT_FRAME_LIMIT)
    : [];
  const payload: LiveStream = {
    ...snapshot,
    sessionId: snapshot.sessionId?.trim() || trimmedSessionId,
    streamId,
    frames,
  };
  try {
    window.sessionStorage.setItem(
      `${REMOTE_CHAT_DESKTOP_SNAPSHOT_PREFIX}${trimmedSessionId}`,
      JSON.stringify(payload)
    );
  } catch {
    // Best effort; chat can still attach live WebRTC without a transition frame.
  }
}

export function readPreferredRemoteChatDesktopSnapshot(
  sessionId: string | null
): LiveStream | null {
  const trimmedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!trimmedSessionId || typeof window === 'undefined') {
    return null;
  }
  try {
    const raw = window.sessionStorage.getItem(
      `${REMOTE_CHAT_DESKTOP_SNAPSHOT_PREFIX}${trimmedSessionId}`
    );
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<LiveStream>;
    const streamId = typeof parsed.streamId === 'string' ? parsed.streamId.trim() : '';
    const appId = typeof parsed.appId === 'string' ? parsed.appId.trim() : '';
    const appName = typeof parsed.appName === 'string' ? parsed.appName.trim() : '';
    if (!streamId || !appId || !appName) {
      return null;
    }
    return {
      ...(parsed as LiveStream),
      sessionId:
        typeof parsed.sessionId === 'string' && parsed.sessionId.trim()
          ? parsed.sessionId.trim()
          : trimmedSessionId,
      streamId,
      appId,
      appName,
      frames: Array.isArray(parsed.frames) ? parsed.frames : [],
    };
  } catch {
    return null;
  }
}

export function setPreferredRemoteChatTerminalSession(
  sessionId: string | null,
  descriptor: RemoteChatTerminalSessionDescriptor | null
): void {
  const trimmedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!trimmedSessionId || !descriptor || typeof window === 'undefined') {
    return;
  }
  const streamId = descriptor.streamId?.trim();
  if (!streamId) {
    return;
  }
  const payload: RemoteChatTerminalSessionDescriptor = {
    sessionId: descriptor.sessionId?.trim() || trimmedSessionId,
    streamId,
    terminalSessionId: descriptor.terminalSessionId?.trim() || streamId,
    employeeId: descriptor.employeeId?.trim() || null,
  };
  try {
    window.sessionStorage.setItem(
      `${REMOTE_CHAT_TERMINAL_SESSION_PREFIX}${trimmedSessionId}`,
      JSON.stringify(payload)
    );
  } catch {
    // Best effort; chat can still open a fresh terminal stream.
  }
}

export function readPreferredRemoteChatTerminalSession(
  sessionId: string | null
): RemoteChatTerminalSessionDescriptor | null {
  const trimmedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!trimmedSessionId || typeof window === 'undefined') {
    return null;
  }
  try {
    const raw = window.sessionStorage.getItem(
      `${REMOTE_CHAT_TERMINAL_SESSION_PREFIX}${trimmedSessionId}`
    );
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<RemoteChatTerminalSessionDescriptor>;
    const streamId = typeof parsed.streamId === 'string' ? parsed.streamId.trim() : '';
    if (!streamId) {
      return null;
    }
    return {
      sessionId:
        typeof parsed.sessionId === 'string' && parsed.sessionId.trim()
          ? parsed.sessionId.trim()
          : trimmedSessionId,
      streamId,
      terminalSessionId:
        typeof parsed.terminalSessionId === 'string' && parsed.terminalSessionId.trim()
          ? parsed.terminalSessionId.trim()
          : streamId,
      employeeId:
        typeof parsed.employeeId === 'string' && parsed.employeeId.trim() ? parsed.employeeId.trim() : null,
    };
  } catch {
    return null;
  }
}

export function navigateToRemoteScopedChatSession(
  sessionId: string,
  options?: {
    mode?: ChatUIMode;
    employeeId?: string;
    deviceId?: string | null;
    fullScreen?: boolean;
  }
): void {
  const state = useRemoteRouteStore.getState();
  if (isPrivateNativeRuntimeView()) {
    const trimmedSessionId = sessionId.trim();
    if (!trimmedSessionId) return;
    const trimmedEmployeeId = typeof options?.employeeId === 'string' ? options.employeeId.trim() : '';
    // The native bridge owns the guest; its employee alias stays in chat state,
    // while in-app navigation must not start remote device bootstrap.
    state.pushRoute({
      deviceId: null,
      view: 'chat',
      sessionId: trimmedSessionId,
      mode: options?.mode === 'voice' ? 'voice' : 'text',
      employeeId: trimmedEmployeeId === ROOT_EMPLOYEE_ID ? null : trimmedEmployeeId || null,
      sessionInitEmployeeId: trimmedEmployeeId || null,
    });
    return;
  }
  const selection = useRemoteWorkspaceSelectionStore.getState();
  const optionDeviceId = typeof options?.deviceId === 'string' ? options.deviceId.trim() : '';
  const deviceId = optionDeviceId || state.deviceId || selection.deviceId;
  // Employee routes are device-centric. The authenticated bootstrap can resolve a
  // missing workspace; never drop a recent click or borrow another device's team.
  if (!deviceId) {
    return;
  }

  const trimmedSessionId = sessionId.trim();
  if (!trimmedSessionId) {
    return;
  }
  const trimmedEmployeeId = typeof options?.employeeId === 'string' ? options.employeeId.trim() : '';
  // Dock cards currently mount in text mode. Keep an explicit Voice launch on
  // the scoped chat route so the requested mode and microphone owner survive.
  if (!options?.fullScreen && options?.mode !== 'voice' && typeof window !== 'undefined' && isFloatingChatViewport(window)) {
    openWindowedEmployeeChat(deviceId, trimmedSessionId);
    return;
  }
  state.pushRoute({
    deviceId,
    view: 'chat',
    sessionId: trimmedSessionId,
    mode: options?.mode === 'voice' ? 'voice' : 'text',
    employeeId: trimmedEmployeeId === ROOT_EMPLOYEE_ID ? null : trimmedEmployeeId || null,
    sessionInitEmployeeId: trimmedEmployeeId || null,
  });
  notifyRemoteChatSessionChanged(
    trimmedSessionId,
    trimmedEmployeeId === ROOT_EMPLOYEE_ID ? null : trimmedEmployeeId || null
  );
}
