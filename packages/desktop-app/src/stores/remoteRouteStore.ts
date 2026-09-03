import {
  buildRemoteBrowserRoutePath,
  REMOTE_ROUTE_CHANGED_EVENT,
  type ChatUIMode,
  type RemoteRouteChangedEventDetail,
  type RemoteRouteIdentity,
  type RemoteRouteView,
} from '@aglit-ai/types';
import { create } from 'zustand';

import {
  buildCanonicalRemoteDevicePath,
  buildCanonicalRemoteDeviceViewPath,
  buildRemoteAccessViewPath,
} from '../config/api';
import { ROOT_AGENT_ID } from '../components/chat/dialog/types';
import { matchRemoteRoute } from '../config/remote-route-paths';
import { detectMobileEmbed } from '../utils/mobileEmbed';
import { useRemoteScopeStore } from './remoteScopeStore';

export type { RemoteRouteView } from '@aglit-ai/types';

export type RemoteRouteState = {
  deviceId: string | null;
  workspaceId: string | null;
  view: RemoteRouteView;
  sessionId: string | null;
  mode: ChatUIMode;
  agentId: string | null;
  sessionInitAgentId: string | null;
  remoteSurfaceChatOpen: boolean;
  hydrateFromLocation: () => void;
  setSessionInitAgentId: (agentId: string | null) => void;
  setRemoteSurfaceChatOpen: (open: boolean) => void;
  toggleRemoteSurfaceChatOpen: () => void;
  replaceRoute: (
    patch: Partial<
      Pick<
        RemoteRouteState,
        | 'deviceId'
        | 'workspaceId'
        | 'view'
        | 'sessionId'
        | 'mode'
        | 'agentId'
        | 'sessionInitAgentId'
      >
    >
  ) => void;
  pushRoute: (
    patch: Partial<
      Pick<
        RemoteRouteState,
        | 'deviceId'
        | 'workspaceId'
        | 'view'
        | 'sessionId'
        | 'mode'
        | 'agentId'
        | 'sessionInitAgentId'
      >
    >
  ) => void;
};

type RemoteRouteSnapshot = RemoteRouteIdentity;

const MOBILE_REMOTE_ROUTE_STORAGE_KEY = 'aglit.mobile.remote-route.v1';

const dispatchRemoteRouteChanged = (
  route: RemoteRouteSnapshot,
  navigation: RemoteRouteChangedEventDetail['navigation']
): void => {
  if (typeof window === 'undefined') {
    return;
  }
  const detail: RemoteRouteChangedEventDetail = { route, navigation };
  window.dispatchEvent(new CustomEvent(REMOTE_ROUTE_CHANGED_EVENT, { detail }));
};

const writeRemoteRouteDebug = (action: string, payload: Record<string, unknown>): void => {
  if (typeof window === 'undefined') {
    return;
  }
  const debugEnabled =
    window.localStorage?.getItem('aglit.remoteRouteDebug') === '1' ||
    new URL(window.location.href).searchParams.get('remoteRouteDebug') === '1';
  if (!debugEnabled) {
    return;
  }
  const callerStack =
    new Error().stack
      ?.split('\n')
      .slice(2, 9)
      .map(line => line.trim()) ?? [];
  const nextEntry = {
    action,
    payload,
    callerStack,
    href: window.location.href,
    timestamp: Date.now(),
  };
  (
    window as Window & {
      __AGLIT_REMOTE_ROUTE_DEBUG__?: typeof nextEntry;
      __AGLIT_REMOTE_ROUTE_DEBUG_HISTORY__?: (typeof nextEntry)[];
    }
  ).__AGLIT_REMOTE_ROUTE_DEBUG__ = nextEntry;
  const history =
    (
      window as Window & {
        __AGLIT_REMOTE_ROUTE_DEBUG_HISTORY__?: (typeof nextEntry)[];
      }
    ).__AGLIT_REMOTE_ROUTE_DEBUG_HISTORY__ ?? [];
  history.push(nextEntry);
  if (history.length > 20) {
    history.splice(0, history.length - 20);
  }
  (
    window as Window & {
      __AGLIT_REMOTE_ROUTE_DEBUG_HISTORY__?: (typeof nextEntry)[];
    }
  ).__AGLIT_REMOTE_ROUTE_DEBUG_HISTORY__ = history;
};

export const isCanonicalRemoteDeviceSurface = (
  route: Pick<RemoteRouteSnapshot, 'deviceId' | 'view'>
): boolean => Boolean(route.deviceId && (route.view === 'computer' || route.view === 'terminal'));

const trimString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const normalizeWorkspaceId = (value: unknown): string | null => {
  const trimmed = trimString(value);
  if (!trimmed) {
    return null;
  }
  const localReferenceMatch = /^aglref_(.+)$/i.exec(trimmed);
  const normalized = trimString(localReferenceMatch?.[1]) || trimmed;
  if (normalized.toLowerCase() === 'default') {
    return null;
  }
  return normalized;
};

export const normalizeRemoteRouteState = (nextState: RemoteRouteSnapshot): RemoteRouteSnapshot => {
  // A concrete chat view is only valid with a durable session id. During runtime
  // generation recovery bootstrap can briefly rehydrate `/chats` without one;
  // normalize that transient state back to new-chat so the active stream/retry
  // surface remains mounted instead of swapping to an impossible chat route.
  if (nextState.view === 'chat' && !trimString(nextState.sessionId)) {
    return {
      ...nextState,
      view: 'new-chat',
      sessionId: null,
    };
  }
  if (
    nextState.deviceId &&
    !nextState.workspaceId &&
    (nextState.view === 'computer' || nextState.view === 'terminal')
  ) {
    const normalizedAgentId = trimString(nextState.agentId) || ROOT_AGENT_ID;
    const normalizedSessionInitAgentId =
      trimString(nextState.sessionInitAgentId) || normalizedAgentId;
    return {
      ...nextState,
      sessionId: trimString(nextState.sessionId),
      agentId: normalizedAgentId,
      sessionInitAgentId: normalizedSessionInitAgentId,
    };
  }
  return nextState;
};

const persistMobileRemoteRoute = (route: RemoteRouteSnapshot): void => {
  if (typeof window === 'undefined' || !detectMobileEmbed()) {
    return;
  }
  try {
    window.localStorage.setItem(
      MOBILE_REMOTE_ROUTE_STORAGE_KEY,
      JSON.stringify({ version: 1, route: normalizeRemoteRouteState(route), updatedAt: Date.now() })
    );
  } catch {
    // Route persistence is best effort; navigation must remain usable when storage is unavailable.
  }
};

const restoreMobileRemoteRoute = (parsed: RemoteRouteSnapshot): RemoteRouteSnapshot => {
  if (
    typeof window === 'undefined' ||
    !detectMobileEmbed() ||
    parsed.view !== 'new-chat' ||
    parsed.sessionId
  ) {
    return parsed;
  }
  try {
    const raw = window.localStorage.getItem(MOBILE_REMOTE_ROUTE_STORAGE_KEY);
    if (!raw) {
      return parsed;
    }
    const stored = JSON.parse(raw) as { version?: unknown; route?: Partial<RemoteRouteSnapshot> };
    if (stored.version !== 1 || !stored.route) {
      return parsed;
    }
    const restored = normalizeRemoteRouteState({
      deviceId: trimString(stored.route.deviceId),
      workspaceId: normalizeWorkspaceId(stored.route.workspaceId),
      view: normalizeRemoteRouteView(stored.route.view) ?? 'new-chat',
      sessionId: trimString(stored.route.sessionId),
      mode: stored.route.mode === 'voice' ? 'voice' : 'text',
      agentId: trimString(stored.route.agentId),
      sessionInitAgentId: trimString(stored.route.sessionInitAgentId),
    });
    const sameScope =
      restored.deviceId === parsed.deviceId && restored.workspaceId === parsed.workspaceId;
    if (!sameScope || restored.view === 'new-chat') {
      return parsed;
    }
    return restored;
  } catch {
    return parsed;
  }
};

const normalizeSessionInitAgentId = (value: unknown): string | null => {
  return trimString(value);
};

const resolvePatchedSessionInitAgentId = (
  patch: { sessionInitAgentId?: string | null },
  currentSessionInitAgentId: string | null
): string | null =>
  Object.prototype.hasOwnProperty.call(patch, 'sessionInitAgentId')
    ? normalizeSessionInitAgentId(patch.sessionInitAgentId)
    : normalizeSessionInitAgentId(currentSessionInitAgentId);

const areRemoteRouteSnapshotsEqual = (
  left: RemoteRouteSnapshot,
  right: RemoteRouteSnapshot
): boolean =>
  left.deviceId === right.deviceId &&
  left.workspaceId === right.workspaceId &&
  left.view === right.view &&
  left.sessionId === right.sessionId &&
  left.mode === right.mode &&
  left.agentId === right.agentId &&
  left.sessionInitAgentId === right.sessionInitAgentId;

const mergeHydratedRemoteRouteState = (
  parsed: RemoteRouteSnapshot,
  current: RemoteRouteSnapshot
): RemoteRouteSnapshot => {
  if (
    !parsed.sessionId &&
    current.sessionId &&
    parsed.deviceId === current.deviceId &&
    parsed.workspaceId === current.workspaceId &&
    (parsed.view === 'computer' || parsed.view === 'terminal')
  ) {
    return { ...parsed, sessionId: current.sessionId, agentId: current.agentId };
  }
  return parsed;
};

const shouldPreserveSessionInitAgentId = (
  parsed: RemoteRouteSnapshot,
  current: RemoteRouteSnapshot
): boolean =>
  parsed.deviceId === current.deviceId &&
  parsed.workspaceId === current.workspaceId &&
  parsed.view === current.view &&
  !trimString(parsed.agentId);

const normalizeRemoteRouteView = (value: unknown): RemoteRouteView | null => {
  const normalized = trimString(value)?.toLowerCase();
  if (
    normalized === 'new-chat' ||
    normalized === 'home' ||
    normalized === 'chat' ||
    normalized === 'tasks' ||
    normalized === 'container' ||
    normalized === 'computer' ||
    normalized === 'terminal' ||
    normalized === 'file-editor'
  ) {
    return normalized;
  }
  return null;
};

export const parseRemoteRouteFromWindow = (): RemoteRouteSnapshot => {
  if (typeof window === 'undefined') {
    return {
      deviceId: null,
      workspaceId: null,
      view: 'new-chat',
      sessionId: null,
      mode: 'text',
      agentId: null,
      sessionInitAgentId: null,
    };
  }

  const url = new URL(window.location.href);
  const routeState = matchRemoteRoute(url.pathname);
  const queryWorkspaceId = normalizeWorkspaceId(url.searchParams.get('workspaceId'));
  const queryDeviceId = trimString(url.searchParams.get('deviceId'));
  const queryView =
    normalizeRemoteRouteView(url.searchParams.get('surface')) ??
    normalizeRemoteRouteView(url.searchParams.get('view'));
  const parsed = normalizeRemoteRouteState({
    deviceId: routeState.deviceId ?? queryDeviceId,
    workspaceId: normalizeWorkspaceId(routeState.workspaceId) ?? queryWorkspaceId,
    view: routeState.matched ? routeState.page : (queryView ?? routeState.page),
    sessionId:
      routeState.sessionId ??
      trimString(url.searchParams.get('sessionId')) ??
      trimString(url.searchParams.get('session')),
    mode: url.searchParams.get('mode')?.trim().toLowerCase() === 'voice' ? 'voice' : 'text',
    agentId:
      trimString(url.searchParams.get('agentId')) ?? trimString(url.searchParams.get('agent')),
    sessionInitAgentId: trimString(url.searchParams.get('sessionInitAgentId')),
  });
  return restoreMobileRemoteRoute(parsed);
};

const writeRemoteRouteToHistory = (nextState: RemoteRouteSnapshot, replace: boolean): void => {
  if (typeof window === 'undefined') {
    return;
  }

  persistMobileRemoteRoute(nextState);

  const sourceUrl = new URL(window.location.href);
  const url = new URL(sourceUrl.origin);
  url.hash = sourceUrl.hash;
  const workspaceId = normalizeWorkspaceId(nextState.workspaceId);
  const deviceId = nextState.deviceId;
  if (workspaceId && deviceId) {
    url.pathname = buildRemoteAccessViewPath(deviceId, workspaceId, {
      page: nextState.view,
      sessionId: nextState.sessionId,
    });
  } else if (deviceId && nextState.view === 'chat' && nextState.sessionId) {
    url.pathname = buildRemoteBrowserRoutePath('deviceChatSession', {
      deviceId,
      sessionId: nextState.sessionId,
    });
  } else if (deviceId && (nextState.view === 'chat' || nextState.view === 'new-chat')) {
    url.pathname = buildRemoteBrowserRoutePath('deviceChat', {
      deviceId,
    });
  } else if (
    deviceId &&
    (nextState.view === 'computer' || nextState.view === 'terminal' || nextState.view === 'tasks')
  ) {
    url.pathname = buildCanonicalRemoteDeviceViewPath(deviceId, nextState.view);
  } else if (deviceId) {
    url.pathname = buildCanonicalRemoteDevicePath(deviceId);
  } else if (nextState.view === 'tasks') {
    url.pathname = '/tasks';
  }
  const currentViewParam = sourceUrl.searchParams.get('view');
  if (nextState.view === 'tasks' && currentViewParam === 'board') {
    url.searchParams.set('view', 'board');
  }

  if (
    nextState.sessionId &&
    nextState.deviceId &&
    (nextState.view === 'computer' || nextState.view === 'terminal')
  ) {
    url.searchParams.set('sessionId', nextState.sessionId);
  }

  if (nextState.mode === 'voice') {
    url.searchParams.set('mode', 'voice');
  } else {
    url.searchParams.delete('mode');
  }

  // Agent identity belongs to typed route state, not the scoped browser URL. The concrete
  // device/workspace/session path is sufficient routing context, while the in-memory state keeps
  // the resolved agent available to the mounted chat. Parsing legacy query parameters above stays
  // supported so old links can recover without continuing to emit metadata-bearing URLs.

  const nextUrl = `${url.pathname}${url.search}${url.hash}`;
  const currentPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (nextUrl === currentPath) {
    writeRemoteRouteDebug('writeHistorySkipped', { replace, nextUrl, nextState });
    return;
  }
  writeRemoteRouteDebug('writeHistory', {
    replace,
    nextUrl,
    nextState,
  });
  const currentHistoryState = window.history.state;
  if (replace) {
    window.history.replaceState(currentHistoryState, '', nextUrl);
  } else {
    window.history.pushState(currentHistoryState, '', nextUrl);
  }
};

const initialState = parseRemoteRouteFromWindow();
if (detectMobileEmbed()) {
  writeRemoteRouteToHistory(initialState, true);
}
useRemoteScopeStore.getState().setRouteScope({
  workspaceId: initialState.workspaceId,
  deviceId: initialState.deviceId,
});

const toRemoteRouteSnapshot = (state: RemoteRouteState): RemoteRouteSnapshot => ({
  deviceId: state.deviceId,
  workspaceId: state.workspaceId,
  view: state.view,
  sessionId: state.sessionId,
  mode: state.mode,
  agentId: state.agentId,
  sessionInitAgentId: state.sessionInitAgentId,
});

const isRemoteSurfaceView = (view: RemoteRouteView): boolean =>
  view === 'computer' || view === 'terminal';

const shouldPreserveRemoteSurfaceChatOpen = (
  current: RemoteRouteSnapshot,
  next: RemoteRouteSnapshot
): boolean =>
  isRemoteSurfaceView(current.view) &&
  isRemoteSurfaceView(next.view) &&
  current.view === next.view &&
  current.deviceId === next.deviceId &&
  current.workspaceId === next.workspaceId;

export const useRemoteRouteStore = create<RemoteRouteState>((set, get) => ({
  ...initialState,
  remoteSurfaceChatOpen: false,
  hydrateFromLocation: () => {
    const parsed = parseRemoteRouteFromWindow();
    const currentSnapshot = toRemoteRouteSnapshot(get());
    const nextState = normalizeRemoteRouteState({
      ...mergeHydratedRemoteRouteState(parsed, currentSnapshot),
      sessionInitAgentId:
        normalizeSessionInitAgentId(parsed.sessionInitAgentId) ??
        normalizeSessionInitAgentId(parsed.agentId) ??
        (shouldPreserveSessionInitAgentId(parsed, currentSnapshot)
          ? normalizeSessionInitAgentId(currentSnapshot.sessionInitAgentId)
          : null),
    });
    writeRemoteRouteDebug('hydrateFromLocation', {
      parsed,
      currentState: currentSnapshot,
      nextState,
    });
    useRemoteScopeStore.getState().setRouteScope({
      workspaceId: nextState.workspaceId,
      deviceId: nextState.deviceId,
    });
    if (areRemoteRouteSnapshotsEqual(currentSnapshot, nextState)) {
      return;
    }
    set(current => ({
      ...nextState,
      remoteSurfaceChatOpen:
        shouldPreserveRemoteSurfaceChatOpen(current, nextState) && current.remoteSurfaceChatOpen,
    }));
    dispatchRemoteRouteChanged(nextState, 'hydrate');
  },
  setSessionInitAgentId: agentId => {
    const normalizedAgentId = normalizeSessionInitAgentId(agentId);
    set(current => {
      if (current.sessionInitAgentId === normalizedAgentId) {
        return current;
      }
      return {
        ...current,
        sessionInitAgentId: normalizedAgentId,
      };
    });
  },
  setRemoteSurfaceChatOpen: open => {
    set(current => {
      const nextOpen = isRemoteSurfaceView(current.view) ? open : false;
      if (current.remoteSurfaceChatOpen === nextOpen) {
        return current;
      }
      return {
        ...current,
        remoteSurfaceChatOpen: nextOpen,
      };
    });
  },
  toggleRemoteSurfaceChatOpen: () => {
    set(current => {
      if (!isRemoteSurfaceView(current.view)) {
        return current.remoteSurfaceChatOpen
          ? { ...current, remoteSurfaceChatOpen: false }
          : current;
      }
      return {
        ...current,
        remoteSurfaceChatOpen: !current.remoteSurfaceChatOpen,
      };
    });
  },
  replaceRoute: patch => {
    const currentSnapshot = toRemoteRouteSnapshot(get());
    const nextState = normalizeRemoteRouteState({
      ...currentSnapshot,
      ...patch,
      sessionInitAgentId: resolvePatchedSessionInitAgentId(
        patch,
        currentSnapshot.sessionInitAgentId
      ),
    });
    writeRemoteRouteDebug('replaceRoute', {
      patch,
      currentSnapshot,
      nextState,
    });
    useRemoteScopeStore.getState().setRouteScope({
      workspaceId: nextState.workspaceId,
      deviceId: nextState.deviceId,
    });
    if (!areRemoteRouteSnapshotsEqual(currentSnapshot, nextState)) {
      set(current => ({
        ...nextState,
        remoteSurfaceChatOpen:
          shouldPreserveRemoteSurfaceChatOpen(current, nextState) && current.remoteSurfaceChatOpen,
      }));
    }
    writeRemoteRouteToHistory(nextState, true);
    if (!areRemoteRouteSnapshotsEqual(currentSnapshot, nextState)) {
      dispatchRemoteRouteChanged(nextState, 'replace');
    }
  },
  pushRoute: patch => {
    const currentSnapshot = toRemoteRouteSnapshot(get());
    const nextState = normalizeRemoteRouteState({
      ...currentSnapshot,
      ...patch,
      sessionInitAgentId: resolvePatchedSessionInitAgentId(
        patch,
        currentSnapshot.sessionInitAgentId
      ),
    });
    writeRemoteRouteDebug('pushRoute', {
      patch,
      currentSnapshot,
      nextState,
    });
    useRemoteScopeStore.getState().setRouteScope({
      workspaceId: nextState.workspaceId,
      deviceId: nextState.deviceId,
    });
    if (!areRemoteRouteSnapshotsEqual(currentSnapshot, nextState)) {
      set(current => ({
        ...nextState,
        remoteSurfaceChatOpen:
          shouldPreserveRemoteSurfaceChatOpen(current, nextState) && current.remoteSurfaceChatOpen,
      }));
    }
    writeRemoteRouteToHistory(nextState, false);
    if (!areRemoteRouteSnapshotsEqual(currentSnapshot, nextState)) {
      dispatchRemoteRouteChanged(nextState, 'push');
    }
  },
}));

if (typeof window !== 'undefined') {
  const mobileRouteWindow = window as Window & {
    __AGLIT_MOBILE_ROUTE_RESTORE_LISTENER__?: () => void;
  };
  const previousListener = mobileRouteWindow.__AGLIT_MOBILE_ROUTE_RESTORE_LISTENER__;
  if (previousListener) {
    window.removeEventListener('aglitMobileBridgeReady', previousListener);
    window.removeEventListener('aglitMobileBridgeRuntimeUpdated', previousListener);
  }
  const restoreRouteAfterMobileBridgeReady = (): void => {
    if (!detectMobileEmbed()) {
      return;
    }
    useRemoteRouteStore.getState().hydrateFromLocation();
    writeRemoteRouteToHistory(toRemoteRouteSnapshot(useRemoteRouteStore.getState()), true);
  };
  mobileRouteWindow.__AGLIT_MOBILE_ROUTE_RESTORE_LISTENER__ =
    restoreRouteAfterMobileBridgeReady;
  window.addEventListener('aglitMobileBridgeReady', restoreRouteAfterMobileBridgeReady);
  window.addEventListener('aglitMobileBridgeRuntimeUpdated', restoreRouteAfterMobileBridgeReady);
  window.setTimeout(restoreRouteAfterMobileBridgeReady, 0);
}
