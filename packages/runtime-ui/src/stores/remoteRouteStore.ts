import { withNextHistoryDepth } from '../utils/appHistoryDepth';
import { mobileNativeRuntimeBridge } from '../api/private-native-runtime';
import {
  buildEmployeeChatPath,
  readChatSessionTarget,
  REMOTE_ROUTE_PATTERNS,
  REMOTE_ROUTE_CHANGED_EVENT,
  type ChatUIMode,
  type RemoteRouteChangedEventDetail,
  type RemoteRouteIdentity,
  type RemoteRouteView,
} from '@aglit-ai/types';
import { getNativeRemoteDeviceId } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { create } from 'zustand';

import {
  buildCanonicalRemoteDeviceViewPath,
} from '../config/api';
import { matchRemoteRoute } from '../config/remote-route-paths';
import { detectMobileEmbed } from '../utils/mobileEmbed';
import { useRemoteScopeStore } from './remoteScopeStore';
import { peekRemoteDeviceInventory } from './remoteDeviceInventory';

export type { RemoteRouteView } from '@aglit-ai/types';

export type RemoteRouteState = {
  deviceId: string | null;
  view: RemoteRouteView;
  sessionId: string | null;
  mode: ChatUIMode;
  employeeId: string | null;
  sessionInitEmployeeId: string | null;
  remoteSurfaceChatOpen: boolean;
  hydrateFromLocation: () => void;
  setSessionInitEmployeeId: (employeeId: string | null) => void;
  setRemoteSurfaceChatOpen: (open: boolean) => void;
  toggleRemoteSurfaceChatOpen: () => void;
  replaceRoute: (
    patch: Partial<
      Pick<
        RemoteRouteState,
        | 'deviceId'
        | 'view'
        | 'sessionId'
        | 'mode'
        | 'employeeId'
        | 'sessionInitEmployeeId'
      >
    >
  ) => void;
  pushRoute: (
    patch: Partial<
      Pick<
        RemoteRouteState,
        | 'deviceId'
        | 'view'
        | 'sessionId'
        | 'mode'
        | 'employeeId'
        | 'sessionInitEmployeeId'
      >
    >
  ) => void;
};

type RemoteRouteSnapshot = RemoteRouteIdentity;

const MOBILE_REMOTE_ROUTE_STORAGE_KEY = 'aglit.mobile.remote-route.v1';
const dispatchingRemoteRoutes = new Set<string>();

const dispatchRemoteRouteChanged = (
  route: RemoteRouteSnapshot,
  navigation: RemoteRouteChangedEventDetail['navigation']
): void => {
  if (typeof window === 'undefined') {
    return;
  }
  const detail: RemoteRouteChangedEventDetail = { route, navigation };
  // Bridge listeners may synchronously rehydrate before native acknowledges the
  // route. Do not redispatch that same pending notification recursively.
  const key = JSON.stringify(detail);
  if (dispatchingRemoteRoutes.has(key)) return;
  dispatchingRemoteRoutes.add(key);
  try {
    window.dispatchEvent(new CustomEvent(REMOTE_ROUTE_CHANGED_EVENT, { detail }));
  } finally {
    dispatchingRemoteRoutes.delete(key);
  }
};

// TEMPORARY (2026-12-01, notification deep-link investigation): inside the phone
// app the page cannot be inspected, so mirror a compact route trace into one
// accessibility label that device automation can read. Remove once fixed.
const mobileRouteTrace: string[] = [];
const recordMobileRouteTrace = (action: string, payload: Record<string, unknown>): void => {
  try {
    const short = (value: unknown) => (typeof value === 'string' && value ? value.slice(0, 8) : '-');
    const state = (payload.nextState ?? payload.parsed ?? {}) as Partial<RemoteRouteSnapshot>;
    const query = new URLSearchParams(window.location.search);
    const scope = window.history.state?.aglitRemoteRouteScope;
    const frames = (new Error().stack ?? '').split('\n').slice(3, 6)
      .map(line => line.trim().replace(/^at /, '').replace(/https?:\/\/[^/]+\//, '').slice(0, 44)).join('<');
    mobileRouteTrace.push([
      Math.round(performance.now()), action, state.view ?? '-', short(state.sessionId), short(state.employeeId),
      short(state.deviceId), `url=${window.location.pathname}:${short(query.get('sessionId'))}:${short(query.get('employeeId'))}`,
      `scope=${short(scope?.sessionId)}:${short(scope?.deviceId)}`, frames,
    ].join('|'));
    if (mobileRouteTrace.length > 14) mobileRouteTrace.splice(0, mobileRouteTrace.length - 14);
    let element = document.getElementById('aglit-route-trace');
    if (!element && document.body) {
      element = document.createElement('div');
      element.id = 'aglit-route-trace';
      element.setAttribute('role', 'img');
      element.style.cssText = 'position:fixed;left:0;bottom:0;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:2147483647';
      document.body.appendChild(element);
    }
    element?.setAttribute('aria-label', `RTRACE ${mobileRouteTrace.join(' ;; ')}`);
  } catch {
    // Diagnostics must never affect navigation.
  }
};

const writeRemoteRouteDebug = (action: string, payload: Record<string, unknown>): void => {
  if (typeof window === 'undefined') {
    return;
  }
  if (detectMobileEmbed()) recordMobileRouteTrace(action, payload);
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
): boolean => Boolean(route.deviceId);

const trimString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export const normalizeRemoteRouteState = (nextState: RemoteRouteSnapshot): RemoteRouteSnapshot => {
  nextState = {
    deviceId: nextState.deviceId,
    view: nextState.view,
    sessionId: nextState.sessionId,
    mode: nextState.mode,
    employeeId: nextState.employeeId,
    sessionInitEmployeeId: nextState.sessionInitEmployeeId,
  };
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
    (nextState.view === 'computer' || nextState.view === 'terminal')
  ) {
    const normalizedEmployeeId = trimString(nextState.employeeId);
    const normalizedSessionInitEmployeeId =
      trimString(nextState.sessionInitEmployeeId) || normalizedEmployeeId;
    return {
      ...nextState,
      sessionId: trimString(nextState.sessionId),
      employeeId: normalizedEmployeeId,
      sessionInitEmployeeId: normalizedSessionInitEmployeeId,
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
  // Do not overlay the last stored chat onto an explicit new-chat landing.
  // That made mobile cold start open a previous/random session instead of
  // the blank new-chat surface. Concrete `/chats/:sessionId` URLs still win
  // because they already carry a session id.
  return parsed;
};

const normalizeSessionInitEmployeeId = (value: unknown): string | null => {
  return trimString(value);
};

const resolvePatchedSessionInitEmployeeId = (
  patch: { sessionInitEmployeeId?: string | null },
  currentSessionInitEmployeeId: string | null
): string | null =>
  Object.prototype.hasOwnProperty.call(patch, 'sessionInitEmployeeId')
    ? normalizeSessionInitEmployeeId(patch.sessionInitEmployeeId)
    : normalizeSessionInitEmployeeId(currentSessionInitEmployeeId);

const areRemoteRouteSnapshotsEqual = (
  left: RemoteRouteSnapshot,
  right: RemoteRouteSnapshot
): boolean =>
  left.deviceId === right.deviceId &&
  left.view === right.view &&
  left.sessionId === right.sessionId &&
  left.mode === right.mode &&
  left.employeeId === right.employeeId &&
  left.sessionInitEmployeeId === right.sessionInitEmployeeId;

const mergeHydratedRemoteRouteState = (
  parsed: RemoteRouteSnapshot,
  current: RemoteRouteSnapshot
): RemoteRouteSnapshot => {
  if (
    !parsed.sessionId &&
    current.sessionId &&
    parsed.deviceId === current.deviceId &&
    (parsed.view === 'computer' || parsed.view === 'terminal')
  ) {
    return { ...parsed, sessionId: current.sessionId, employeeId: current.employeeId };
  }
  return parsed;
};

const shouldPreserveSessionInitEmployeeId = (
  parsed: RemoteRouteSnapshot,
  current: RemoteRouteSnapshot
): boolean =>
  parsed.deviceId === current.deviceId &&
  parsed.view === current.view &&
  !trimString(parsed.employeeId);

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
      view: 'new-chat',
      sessionId: null,
      mode: 'text',
      employeeId: null,
      sessionInitEmployeeId: null,
    };
  }

  const url = new URL(window.location.href);
  const routeState = matchRemoteRoute(url.pathname, url.search);
  const isProjectsPage = /^\/projects\/*$/.test(url.pathname);
  const queryDeviceId = isProjectsPage ? null : trimString(url.searchParams.get('deviceId'));
  const queryView =
    normalizeRemoteRouteView(url.searchParams.get('surface')) ??
    normalizeRemoteRouteView(url.searchParams.get('view'));
  const historyScope = window.history.state?.aglitRemoteRouteScope;
  const urlEmployeeId = routeState.employeeId ??
    trimString(url.searchParams.get('employeeId')) ?? trimString(url.searchParams.get('agent'));
  const projectScope = isProjectsPage && (!urlEmployeeId || urlEmployeeId === trimString(historyScope?.employeeId))
    ? historyScope : null;
  const defaultPageScope = (routeState.routeId === 'employeeChat' || routeState.routeId === 'tasks' ||
    /^\/(?:new-chat\/*)?$/.test(url.pathname)) && !urlEmployeeId &&
    !routeState.sessionId && !queryDeviceId && historyScope?.sessionId === null ? historyScope : null;
  const employeeRouteDevice = routeState.employeeId &&
    historyScope?.employeeId === routeState.employeeId &&
    historyScope.sessionId === (routeState.sessionId ?? trimString(url.searchParams.get('sessionId')))
    ? trimString(historyScope.deviceId) : null;
  const linkedPipelineDeviceId = isProjectsPage && url.searchParams.get('view') === 'pipelines' &&
    url.searchParams.has('pipelineNodeKey') ? trimString(url.searchParams.get('pipelineDeviceId')) : null;
  // An employee route's query may select a peripheral, so it cannot bootstrap
  // the runtime. A new document resolves the employee through the account roster.
  const deviceId = routeState.employeeId ? employeeRouteDevice
    : (isProjectsPage ? trimString(projectScope?.deviceId) ?? linkedPipelineDeviceId : routeState.deviceId ?? queryDeviceId) ??
      trimString(defaultPageScope?.deviceId) ?? getNativeRemoteDeviceId();
  // The private local chat keeps its selection in this exact history entry,
  // without putting native employee metadata in the public URL. Reloading the
  // document must not discard that presentation pointer. Native reads still
  // authorize the selected session, and explicit New chat writes a null pointer.
  const localLanding = ['/', '/setup/local-employee'].includes(url.pathname) &&
    [...url.searchParams.keys()].every(key => key === 'client');
  const localHistory = mobileNativeRuntimeBridge() && localLanding ? window.history.state?.aglitRemoteRouteScope : null;
  const localSessionId = !deviceId && localHistory?.deviceId === null &&
    typeof localHistory.sessionId === 'string' && localHistory.sessionId.length <= 512
    ? trimString(localHistory.sessionId) : null;
  const sessionId =
    routeState.sessionId ??
    trimString(url.searchParams.get('sessionId')) ??
    trimString(url.searchParams.get('session')) ?? localSessionId;
  const parsed = normalizeRemoteRouteState({
    deviceId,
    view: localSessionId && sessionId === localSessionId && !queryView && routeState.page === 'new-chat'
      ? 'chat' : routeState.matched ? routeState.page : (queryView ?? routeState.page),
    sessionId,
    mode: url.searchParams.get('mode')?.trim().toLowerCase() === 'voice' ? 'voice' : 'text',
    employeeId: urlEmployeeId ?? trimString(projectScope?.employeeId) ??
      trimString(defaultPageScope?.employeeId),
    sessionInitEmployeeId: trimString(url.searchParams.get('sessionInitEmployeeId')),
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
  const deviceId = nextState.deviceId;
  const sourceRoute = matchRemoteRoute(sourceUrl.pathname, sourceUrl.search);
  const sourceScope = window.history.state?.aglitRemoteRouteScope;
  const roster = deviceId ? peekRemoteDeviceInventory()?.devices : undefined;
  const rosterEmployeeId = roster?.find(device => device.deviceId === deviceId)?.employeeId;
  const employeeId = nextState.employeeId ?? rosterEmployeeId ??
    (deviceId && sourceScope?.deviceId === deviceId ? sourceRoute.employeeId : null);
  const sameEmployee = Boolean(employeeId && employeeId === sourceRoute.employeeId &&
    (!sourceScope?.deviceId || sourceScope.deviceId === deviceId));
  if (deviceId && nextState.view === 'tasks' && sourceRoute.routeId === 'tasks' && sourceRoute.deviceId) {
    const tasksUrl = new URL(buildCanonicalRemoteDeviceViewPath(deviceId, 'tasks'), sourceUrl.origin);
    url.pathname = tasksUrl.pathname;
    url.search = tasksUrl.search;
  } else if (nextState.view === 'tasks') {
    url.pathname = REMOTE_ROUTE_PATTERNS.tasks;
  } else if (nextState.view === 'file-editor') {
    url.pathname = REMOTE_ROUTE_PATTERNS.deviceFileEditor;
    if (deviceId) url.searchParams.set('deviceId', deviceId);
  } else if (replace && /^\/projects\/*$/.test(sourceUrl.pathname) && nextState.view === 'new-chat') {
    url.pathname = '/projects';
    const pinnedEmployeeId = trimString(sourceUrl.searchParams.get('employeeId')) ??
      trimString(sourceUrl.searchParams.get('agent'));
    if (pinnedEmployeeId && pinnedEmployeeId === employeeId) url.searchParams.set('employeeId', pinnedEmployeeId);
    if (sourceUrl.searchParams.get('view') === 'pipelines') {
      url.searchParams.set('view', 'pipelines');
      for (const key of ['pipelineDeviceId', 'pipelineId', 'pipelineRunId', 'pipelineAttemptId']) {
        const value = sourceUrl.searchParams.get(key);
        if (value && /^[A-Za-z0-9._:-]{1,200}$/.test(value)) url.searchParams.set(key, value);
      }
      const nodeKey = sourceUrl.searchParams.get('pipelineNodeKey');
      if (nodeKey && nodeKey.length <= 200 && /^[A-Za-z0-9._:-]+(?:\/[A-Za-z0-9._:-]+)*$/.test(nodeKey)) {
        url.searchParams.set('pipelineNodeKey', nodeKey);
        const project = sourceUrl.searchParams.get('project');
        if (project && project.length <= 4096) url.searchParams.set('project', project);
      }
      url.hash = sourceUrl.hash;
    }
  } else if (replace && deviceId && sourceRoute.routeId === 'deviceHome' && nextState.view === 'new-chat') {
    url.pathname = REMOTE_ROUTE_PATTERNS.deviceHome;
    url.searchParams.set('deviceId', deviceId);
    if (sourceUrl.searchParams.get('desktopFullscreen') === '1') url.searchParams.set('desktopFullscreen', '1');
  } else if (replace && sourceRoute.routeId === 'employeeChat' && !sourceRoute.employeeId &&
      !sourceRoute.sessionId && !sourceUrl.searchParams.has('deviceId') && nextState.view === 'new-chat') {
    url.pathname = sourceUrl.pathname;
  } else if (employeeId && (deviceId || sourceRoute.employeeId === employeeId)) {
    const sessionId = nextState.view === 'chat' ? nextState.sessionId : null;
    const chatUrl = new URL(buildEmployeeChatPath(employeeId, { sessionId }), sourceUrl.origin);
    url.pathname = chatUrl.pathname;
    url.search = chatUrl.search;
    // The employee's transport can be unresolved during bootstrap. Its query
    // may select an attached phone, so retain that presentation target until
    // the owner resolves instead of silently replacing it with the desktop.
    const preserveSelectedDevice = sameEmployee ||
      (replace && !deviceId && sourceRoute.employeeId === employeeId);
    const selectedDeviceId = preserveSelectedDevice
      ? trimString(sourceUrl.searchParams.get('deviceId')) : null;
    const usesDefaultDevice = employeeId === rosterEmployeeId &&
      roster?.filter(device => device.employeeId === employeeId).length === 1;
    if (selectedDeviceId && (selectedDeviceId !== deviceId || !usesDefaultDevice)) {
      url.searchParams.set('deviceId', selectedDeviceId);
    } else if (deviceId && !usesDefaultDevice && !sameEmployee) {
      url.searchParams.set('deviceId', deviceId);
    }
    if (preserveSelectedDevice && sourceUrl.searchParams.get('desktopFullscreen') === '1') {
      url.searchParams.set('desktopFullscreen', '1');
    }
  } else if (deviceId) {
    const desktopUrl = new URL(buildCanonicalRemoteDeviceViewPath(deviceId), sourceUrl.origin);
    url.pathname = desktopUrl.pathname;
    url.search = desktopUrl.search;
  }

  const currentViewParam = sourceUrl.searchParams.get('view');
  const squadTeamSelectors = sourceUrl.searchParams.getAll('squadTeamId');
  const sourceDeviceId = sourceRoute.deviceId ?? sourceScope?.deviceId;
  if (replace && nextState.view === 'new-chat' && deviceId && deviceId === sourceDeviceId &&
      squadTeamSelectors.length === 1 && squadTeamSelectors[0]) {
    url.searchParams.set('squadTeamId', squadTeamSelectors[0]);
  }
  if (nextState.view === 'tasks' && currentViewParam === 'board') {
    url.searchParams.set('view', 'board');
  }

  const sourceSessionId =
    sourceRoute.sessionId ??
    trimString(sourceUrl.searchParams.get('sessionId'));
  const auditMode = sourceUrl.searchParams.get('audit')?.trim();
  if (
    nextState.view === 'chat' &&
    nextState.sessionId &&
    nextState.sessionId === sourceSessionId &&
    (auditMode === '1' || auditMode === 'full')
  ) {
    url.searchParams.set('audit', auditMode);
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

  // Bootstrap canonicalization must retain a notification's exact Pipeline
  // target until its settings panel mounts. A user navigation or scope change
  // clears it through the ordinary route writer.
  const pipelineKeys = ['pipelineId', 'pipelineRunId', 'pipelineAttemptId'];
  if (url.pathname !== '/projects' && replace && deviceId && sourceUrl.searchParams.get('deviceId') === deviceId &&
      (!sourceRoute.employeeId || sourceRoute.employeeId === employeeId) &&
      sourceUrl.searchParams.get('settings') === 'pipelines' &&
      pipelineKeys.every(key => /^[A-Za-z0-9._:-]{1,200}$/.test(sourceUrl.searchParams.get(key) || ''))) {
    url.searchParams.set('deviceId', deviceId);
    url.searchParams.set('settings', 'pipelines');
    for (const key of pipelineKeys) url.searchParams.set(key, sourceUrl.searchParams.get(key)!);
  }

  // The mobile app's document marker selects the Console on hosts that also
  // serve the website (hosted Dev/Staging). Dropping it here makes the next
  // reload of this document open the website home page instead.
  if (sourceUrl.searchParams.get('client') === 'mobile') url.searchParams.set('client', 'mobile');

  const nextUrl = `${url.pathname}${url.search}${url.hash}`;
  const currentPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const destinationRoute = matchRemoteRoute(url.pathname, url.search);
  const currentHistoryState = {
    ...window.history.state,
    aglitRemoteRouteScope: {
      deviceId,
      employeeId: destinationRoute.employeeId ?? (destinationRoute.routeId === 'employeeChat' || url.pathname === '/projects' ? employeeId : null),
      sessionId: nextState.sessionId,
    },
  };
  if (nextUrl === currentPath) {
    // Native bridge refreshes can repeat rapidly. WebKit rate-limits even
    // same-URL history writes, so only replace when the stored scope changes.
    const storedScope = window.history.state?.aglitRemoteRouteScope;
    if (storedScope?.deviceId !== deviceId || storedScope?.sessionId !== nextState.sessionId ||
        storedScope?.employeeId !== currentHistoryState.aglitRemoteRouteScope.employeeId) {
      window.history.replaceState(currentHistoryState, '', nextUrl);
    }
    writeRemoteRouteDebug('writeHistorySkipped', { replace, nextUrl, nextState });
    return;
  }
  writeRemoteRouteDebug('writeHistory', {
    replace,
    nextUrl,
    nextState,
  });
  if (replace) {
    window.history.replaceState(currentHistoryState, '', nextUrl);
  } else {
    window.history.pushState(withNextHistoryDepth(currentHistoryState), '', nextUrl);
  }
};

const initialState = parseRemoteRouteFromWindow();
if (detectMobileEmbed()) {
  writeRemoteRouteToHistory(initialState, true);
}
useRemoteScopeStore.getState().setRouteScope({
  deviceId: initialState.deviceId,
});

const toRemoteRouteSnapshot = (state: RemoteRouteState): RemoteRouteSnapshot => ({
  deviceId: state.deviceId,
  view: state.view,
  sessionId: state.sessionId,
  mode: state.mode,
  employeeId: state.employeeId,
  sessionInitEmployeeId: state.sessionInitEmployeeId,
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
  current.deviceId === next.deviceId;

export const useRemoteRouteStore = create<RemoteRouteState>((set, get) => ({
  ...initialState,
  remoteSurfaceChatOpen: false,
  hydrateFromLocation: () => {
    const parsed = parseRemoteRouteFromWindow();
    const currentSnapshot = toRemoteRouteSnapshot(get());
    const nextState = normalizeRemoteRouteState({
      ...mergeHydratedRemoteRouteState(parsed, currentSnapshot),
      sessionInitEmployeeId:
        normalizeSessionInitEmployeeId(parsed.sessionInitEmployeeId) ??
        normalizeSessionInitEmployeeId(parsed.employeeId) ??
        (shouldPreserveSessionInitEmployeeId(parsed, currentSnapshot)
          ? normalizeSessionInitEmployeeId(currentSnapshot.sessionInitEmployeeId)
          : null),
    });
    writeRemoteRouteDebug('hydrateFromLocation', {
      parsed,
      currentState: currentSnapshot,
      nextState,
    });
    useRemoteScopeStore.getState().setRouteScope({
      deviceId: nextState.deviceId,
    });
    if (areRemoteRouteSnapshotsEqual(currentSnapshot, nextState)) {
      // The store can initialize before the native bridge. Resend its route
      // only until native confirms the same employee; confirmation rehydrates.
      const nativeDeviceId = getNativeRemoteDeviceId();
      if (nativeDeviceId && nextState.deviceId && nativeDeviceId !== nextState.deviceId) {
        dispatchRemoteRouteChanged(nextState, 'hydrate');
      }
      return;
    }
    set(current => ({
      ...nextState,
      remoteSurfaceChatOpen:
        shouldPreserveRemoteSurfaceChatOpen(current, nextState) && current.remoteSurfaceChatOpen,
    }));
    dispatchRemoteRouteChanged(nextState, 'hydrate');
  },
  setSessionInitEmployeeId: employeeId => {
    const normalizedEmployeeId = normalizeSessionInitEmployeeId(employeeId);
    set(current => {
      if (current.sessionInitEmployeeId === normalizedEmployeeId) {
        return current;
      }
      return {
        ...current,
        sessionInitEmployeeId: normalizedEmployeeId,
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
      sessionInitEmployeeId: resolvePatchedSessionInitEmployeeId(
        patch,
        currentSnapshot.sessionInitEmployeeId
      ),
    });
    writeRemoteRouteDebug('replaceRoute', {
      patch,
      currentSnapshot,
      nextState,
    });
    // Synchronous subscribers resolve /chats from location.search.
    // Publish the new URL before notifying them about the selection.
    writeRemoteRouteToHistory(nextState, true);
    useRemoteScopeStore.getState().setRouteScope({
      deviceId: nextState.deviceId,
    });
    if (!areRemoteRouteSnapshotsEqual(currentSnapshot, nextState)) {
      set(current => ({
        ...nextState,
        remoteSurfaceChatOpen:
          shouldPreserveRemoteSurfaceChatOpen(current, nextState) && current.remoteSurfaceChatOpen,
      }));
    }
    if (!areRemoteRouteSnapshotsEqual(currentSnapshot, nextState)) {
      dispatchRemoteRouteChanged(nextState, 'replace');
    }
  },
  pushRoute: patch => {
    const currentSnapshot = toRemoteRouteSnapshot(get());
    const previousPathname = typeof window === 'undefined' ? undefined : window.location.pathname;
    const nextState = normalizeRemoteRouteState({
      ...currentSnapshot,
      ...patch,
      sessionInitEmployeeId: resolvePatchedSessionInitEmployeeId(
        patch,
        currentSnapshot.sessionInitEmployeeId
      ),
    });
    writeRemoteRouteDebug('pushRoute', {
      patch,
      currentSnapshot,
      nextState,
    });
    // Synchronous subscribers resolve /chats from location.search.
    // Publish the new URL before notifying them about the selection.
    writeRemoteRouteToHistory(nextState, false);
    useRemoteScopeStore.getState().setRouteScope({
      deviceId: nextState.deviceId,
    });
    if (!areRemoteRouteSnapshotsEqual(currentSnapshot, nextState)) {
      set(current => ({
        ...nextState,
        remoteSurfaceChatOpen:
          shouldPreserveRemoteSurfaceChatOpen(current, nextState) && current.remoteSurfaceChatOpen,
      }));
    }
    if (!areRemoteRouteSnapshotsEqual(currentSnapshot, nextState) ||
      (previousPathname !== undefined && previousPathname !== window.location.pathname)) {
      dispatchRemoteRouteChanged(nextState, 'push');
    }
  },
}));

if (typeof window !== 'undefined') {
  const mobileRouteWindow = window as Window & {
    __AGLIT_MOBILE_ROUTE_RESTORE_LISTENER__?: (event?: Event) => void;
    __AGLIT_EMBEDDED_CHAT_TARGET__?: Parameters<typeof readChatSessionTarget>[0];
  };
  const previousListener = mobileRouteWindow.__AGLIT_MOBILE_ROUTE_RESTORE_LISTENER__;
  if (previousListener) {
    window.removeEventListener('aglitMobileBridgeReady', previousListener);
    window.removeEventListener('aglitMobileBridgeRuntimeUpdated', previousListener);
    window.removeEventListener('popstate', previousListener, true);
  }

  const recoverLegacyNativeChatRoute = (event?: PopStateEvent): boolean => {
    const url = new URL(window.location.href);
    const state = window.history.state;
    const scope = (event ? event.state : state)?.aglitRemoteRouteScope;
    if (url.pathname !== REMOTE_ROUTE_PATTERNS.employeeChat ||
        url.searchParams.get('client') !== 'mobile' ||
        ['employeeId', 'agent', 'sessionId', 'session', 'deviceId'].some(key => url.searchParams.has(key)) ||
        scope?.employeeId !== null || scope.sessionId !== null ||
        state?.aglitRemoteRouteScope?.deviceId !== scope.deviceId) return false;

    const target = readChatSessionTarget(mobileRouteWindow.__AGLIT_EMBEDDED_CHAT_TARGET__ ?? {});
    if (!target || target.deviceId !== scope.deviceId || target.deviceId !== getNativeRemoteDeviceId()) return false;

    url.searchParams.set('employeeId', target.employeeId);
    url.searchParams.set('sessionId', target.sessionId);
    window.history.replaceState({ ...state, aglitRemoteRouteScope: target }, '', url);
    return true;
  };

  const restoreRouteAfterMobileBridgeReady = (event?: Event): void => {
    if (!detectMobileEmbed()) return;

    // Older native builds can omit both chat query IDs when pushing an external
    // route. Recover from their scoped bridge target before ordinary popstate
    // listeners hydrate New Chat. The native retry also emits synthetic popstate.
    if (event?.type === 'popstate') {
      // Console-generated events can also be synthetic. The native launch
      // includes its raw device-scoped history entry in the event state.
      if (event.isTrusted || !recoverLegacyNativeChatRoute(event as PopStateEvent)) return;
    } else if ((event as CustomEvent | undefined)?.detail?.reason === 'initial-auth-material-injected') {
      recoverLegacyNativeChatRoute();
    }
    useRemoteRouteStore.getState().hydrateFromLocation();
    writeRemoteRouteToHistory(toRemoteRouteSnapshot(useRemoteRouteStore.getState()), true);
  };
  mobileRouteWindow.__AGLIT_MOBILE_ROUTE_RESTORE_LISTENER__ = restoreRouteAfterMobileBridgeReady;
  window.addEventListener('aglitMobileBridgeReady', restoreRouteAfterMobileBridgeReady);
  window.addEventListener('aglitMobileBridgeRuntimeUpdated', restoreRouteAfterMobileBridgeReady);
  window.addEventListener('popstate', restoreRouteAfterMobileBridgeReady, true);
  window.setTimeout(restoreRouteAfterMobileBridgeReady, 0);
}
