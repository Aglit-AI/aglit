import { buildRemoteBrowserRoutePath, type ChatUIMode } from '@aglit-ai/types';
import { create } from 'zustand';

import {
  buildCanonicalRemoteDevicePath,
  buildCanonicalRemoteDeviceViewPath,
  buildRemoteAccessViewPath,
} from '../config/api';
import { ROOT_AGENT_ID } from '../components/chat/dialog/types';
import { matchRemoteRoute } from '../config/remote-route-paths';
import { useRemoteScopeStore } from './remoteScopeStore';

export type RemoteRouteView = 'new-chat' | 'home' | 'chat' | 'container' | 'computer' | 'terminal';

export type RemoteRouteState = {
  deviceId: string | null;
  workspaceId: string | null;
  view: RemoteRouteView;
  sessionId: string | null;
  mode: ChatUIMode;
  agentId: string | null;
  sessionInitAgentId: string | null;
  hydrateFromLocation: () => void;
  setSessionInitAgentId: (agentId: string | null) => void;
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

type RemoteRouteSnapshot = Omit<
  RemoteRouteState,
  'hydrateFromLocation' | 'setSessionInitAgentId' | 'replaceRoute' | 'pushRoute'
>;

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
  return trimString(localReferenceMatch?.[1]) || trimmed;
};

const normalizeRemoteRouteState = (nextState: RemoteRouteSnapshot): RemoteRouteSnapshot => {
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
      sessionId: null,
      agentId: normalizedAgentId,
      sessionInitAgentId: normalizedSessionInitAgentId,
    };
  }
  return nextState;
};

const normalizeSessionInitAgentId = (value: unknown): string | null => {
  return trimString(value);
};

const normalizeRemoteRouteView = (value: unknown): RemoteRouteView | null => {
  const normalized = trimString(value)?.toLowerCase();
  if (
    normalized === 'new-chat' ||
    normalized === 'home' ||
    normalized === 'chat' ||
    normalized === 'container' ||
    normalized === 'computer' ||
    normalized === 'terminal'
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
  return normalizeRemoteRouteState({
    deviceId: routeState.deviceId ?? queryDeviceId,
    workspaceId: routeState.workspaceId ?? queryWorkspaceId,
    view: routeState.matched ? routeState.page : (queryView ?? routeState.page),
    sessionId: routeState.sessionId ?? trimString(url.searchParams.get('sessionId')),
    mode: url.searchParams.get('mode')?.trim().toLowerCase() === 'voice' ? 'voice' : 'text',
    agentId: null,
    sessionInitAgentId: null,
  });
};

const writeRemoteRouteToHistory = (nextState: RemoteRouteSnapshot, replace: boolean): void => {
  if (typeof window === 'undefined') {
    return;
  }

  const url = new URL(window.location.href);
  const workspaceId = nextState.workspaceId;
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
  } else if (deviceId && (nextState.view === 'computer' || nextState.view === 'terminal')) {
    url.pathname = buildCanonicalRemoteDeviceViewPath(deviceId, nextState.view);
  } else if (deviceId) {
    url.pathname = buildCanonicalRemoteDevicePath(deviceId);
  }
  url.searchParams.delete('workspaceId');
  url.searchParams.delete('deviceId');
  url.searchParams.delete('surface');
  url.searchParams.delete('session');
  url.searchParams.delete('sessionId');
  url.searchParams.delete('sessionOwnerToken');
  url.searchParams.delete('auditToken');
  url.searchParams.delete('scenarioId');
  url.searchParams.delete('scenario');
  url.searchParams.delete('sceenario');
  url.searchParams.delete('examplePhraseFilter');
  url.searchParams.delete('cacheBust');

  if (nextState.mode === 'voice') {
    url.searchParams.set('mode', 'voice');
  } else {
    url.searchParams.delete('mode');
  }

  const nextUrl = `${url.pathname}${url.search}${url.hash}`;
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
  window.dispatchEvent(
    new CustomEvent('aglit:remote-route-change', {
      detail: {
        nextState,
        nextUrl,
        replace,
      },
    })
  );
};

const initialState = parseRemoteRouteFromWindow();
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

export const useRemoteRouteStore = create<RemoteRouteState>((set, get) => ({
  ...initialState,
  hydrateFromLocation: () => {
    const parsed = parseRemoteRouteFromWindow();
    writeRemoteRouteDebug('hydrateFromLocation', {
      parsed,
      currentState: toRemoteRouteSnapshot(get()),
    });
    useRemoteScopeStore.getState().setRouteScope({
      workspaceId: parsed.workspaceId,
      deviceId: parsed.deviceId,
    });
    set(current =>
      normalizeRemoteRouteState({
        ...parsed,
        sessionInitAgentId:
          normalizeSessionInitAgentId(parsed.sessionInitAgentId) ??
          normalizeSessionInitAgentId(current.sessionInitAgentId),
      })
    );
  },
  setSessionInitAgentId: agentId => {
    set(current => ({
      ...current,
      sessionInitAgentId: normalizeSessionInitAgentId(agentId),
    }));
  },
  replaceRoute: patch => {
    const currentSnapshot = toRemoteRouteSnapshot(get());
    const nextState = normalizeRemoteRouteState({
      ...currentSnapshot,
      ...patch,
      sessionInitAgentId:
        normalizeSessionInitAgentId(patch.sessionInitAgentId) ??
        normalizeSessionInitAgentId(currentSnapshot.sessionInitAgentId),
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
    set(nextState);
    writeRemoteRouteToHistory(nextState, true);
  },
  pushRoute: patch => {
    const currentSnapshot = toRemoteRouteSnapshot(get());
    const nextState = normalizeRemoteRouteState({
      ...currentSnapshot,
      ...patch,
      sessionInitAgentId:
        normalizeSessionInitAgentId(patch.sessionInitAgentId) ??
        normalizeSessionInitAgentId(currentSnapshot.sessionInitAgentId),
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
    set(nextState);
    writeRemoteRouteToHistory(nextState, false);
  },
}));
