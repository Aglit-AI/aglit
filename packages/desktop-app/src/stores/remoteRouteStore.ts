import type { ChatUIMode } from '@aglit-ai/types';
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
        'deviceId' | 'workspaceId' | 'view' | 'sessionId' | 'mode' | 'agentId' | 'sessionInitAgentId'
      >
    >
  ) => void;
  pushRoute: (
    patch: Partial<
      Pick<
        RemoteRouteState,
        'deviceId' | 'workspaceId' | 'view' | 'sessionId' | 'mode' | 'agentId' | 'sessionInitAgentId'
      >
    >
  ) => void;
};

type RemoteRouteSnapshot = Omit<
  RemoteRouteState,
  'hydrateFromLocation' | 'setSessionInitAgentId' | 'replaceRoute' | 'pushRoute'
>;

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
  return normalizeRemoteRouteState({
    deviceId: routeState.deviceId,
    workspaceId: routeState.workspaceId,
    view: routeState.page,
    sessionId: routeState.sessionId,
    mode: url.searchParams.get('mode')?.trim().toLowerCase() === 'voice' ? 'voice' : 'text',
    agentId: trimString(url.searchParams.get('agentId')),
    sessionInitAgentId: trimString(url.searchParams.get('agentId')),
  });
};

const writeRemoteRouteToHistory = (
  nextState: RemoteRouteSnapshot,
  replace: boolean
): void => {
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

  const normalizedAgentId = trimString(nextState.agentId);
  if (normalizedAgentId && normalizedAgentId !== ROOT_AGENT_ID) {
    url.searchParams.set('agentId', normalizedAgentId);
  } else {
    url.searchParams.delete('agentId');
  }

  const nextUrl = `${url.pathname}${url.search}${url.hash}`;
  if (replace) {
    window.history.replaceState({}, '', nextUrl);
  } else {
    window.history.pushState({}, '', nextUrl);
  }
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.dispatchEvent(
    new CustomEvent('aglit:remote-url-changed', {
      detail: {
        href: window.location.href,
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
    writeRemoteRouteToHistory(nextState, true);
    useRemoteScopeStore.getState().setRouteScope({
      workspaceId: nextState.workspaceId,
      deviceId: nextState.deviceId,
    });
    set(nextState);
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
    writeRemoteRouteToHistory(nextState, false);
    useRemoteScopeStore.getState().setRouteScope({
      workspaceId: nextState.workspaceId,
      deviceId: nextState.deviceId,
    });
    set(nextState);
  },
}));
