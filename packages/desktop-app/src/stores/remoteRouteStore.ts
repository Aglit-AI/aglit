import type { ChatUIMode } from '@aglit-ai/types';
import { create } from 'zustand';

import {
  buildCanonicalRemoteDevicePath,
  buildCanonicalRemoteDeviceViewPath,
  buildRemoteAccessViewPath,
  getRemoteDeviceId,
  getRemoteWorkspaceIdFromLocation,
  getRemoteRouteState,
} from '../config/api';
import { ROOT_AGENT_ID } from '../components/chat/dialog/types';
import { getRemoteRuntime } from '../config/remote-runtime';

export type RemoteRouteView = 'new-chat' | 'home' | 'chat' | 'container' | 'computer' | 'terminal';

export type RemoteRouteState = {
  deviceId: string | null;
  workspaceId: string | null;
  view: RemoteRouteView;
  sessionId: string | null;
  mode: ChatUIMode;
  agentId: string | null;
  hydrateFromLocation: () => void;
  replaceRoute: (
    patch: Partial<
      Pick<RemoteRouteState, 'deviceId' | 'workspaceId' | 'view' | 'sessionId' | 'mode' | 'agentId'>
    >
  ) => void;
  pushRoute: (
    patch: Partial<
      Pick<RemoteRouteState, 'deviceId' | 'workspaceId' | 'view' | 'sessionId' | 'mode' | 'agentId'>
    >
  ) => void;
};

const trimString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const normalizeRemoteRouteState = (
  nextState: Omit<RemoteRouteState, 'hydrateFromLocation' | 'replaceRoute' | 'pushRoute'>
): Omit<RemoteRouteState, 'hydrateFromLocation' | 'replaceRoute' | 'pushRoute'> => {
  if (
    nextState.deviceId &&
    !nextState.workspaceId &&
    (nextState.view === 'computer' || nextState.view === 'terminal')
  ) {
    return {
      ...nextState,
      sessionId: null,
      agentId: null,
    };
  }
  return nextState;
};

export const parseRemoteRouteFromWindow = (): Omit<
  RemoteRouteState,
  'hydrateFromLocation' | 'replaceRoute' | 'pushRoute'
> => {
  if (typeof window === 'undefined') {
    return {
      deviceId: null,
      workspaceId: null,
      view: 'new-chat',
      sessionId: null,
      mode: 'text',
      agentId: null,
    };
  }

  const url = new URL(window.location.href);
  const routeState = getRemoteRouteState(url.pathname);
  const deviceId = getRemoteDeviceId();
  const workspaceIdFromLocation = getRemoteWorkspaceIdFromLocation();
  const runtimeWorkspaceId = getRemoteRuntime().workspaceId;
  const isCanonicalDeviceSurface =
    Boolean(deviceId) &&
    !workspaceIdFromLocation &&
    (routeState.page === 'computer' || routeState.page === 'terminal');

  return normalizeRemoteRouteState({
    deviceId,
    workspaceId: isCanonicalDeviceSurface ? null : (workspaceIdFromLocation ?? runtimeWorkspaceId),
    view: routeState.page,
    sessionId: routeState.sessionId,
    mode: url.searchParams.get('mode')?.trim().toLowerCase() === 'voice' ? 'voice' : 'text',
    agentId: trimString(url.searchParams.get('agentId')),
  });
};

const writeRemoteRouteToHistory = (
  nextState: Omit<RemoteRouteState, 'hydrateFromLocation' | 'replaceRoute' | 'pushRoute'>,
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
  url.searchParams.delete('sessionId');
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

  if (workspaceId) {
    url.searchParams.set('workspaceId', workspaceId);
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

export const useRemoteRouteStore = create<RemoteRouteState>((set, get) => ({
  ...initialState,
  hydrateFromLocation: () => {
    set(normalizeRemoteRouteState(parseRemoteRouteFromWindow()));
  },
  replaceRoute: patch => {
    const nextState = normalizeRemoteRouteState({
      ...get(),
      ...patch,
    });
    writeRemoteRouteToHistory(nextState, true);
    set(nextState);
  },
  pushRoute: patch => {
    const nextState = normalizeRemoteRouteState({
      ...get(),
      ...patch,
    });
    writeRemoteRouteToHistory(nextState, false);
    set(nextState);
  },
}));

if (typeof window !== 'undefined') {
  const syncFromLocation = () => {
    useRemoteRouteStore.getState().hydrateFromLocation();
  };
  window.addEventListener('popstate', syncFromLocation);
  window.addEventListener('aglit:remote-url-changed', syncFromLocation as EventListener);
}
