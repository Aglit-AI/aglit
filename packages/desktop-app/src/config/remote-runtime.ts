import { isVanityWorkspaceHostname } from '@aglit-ai/types';

import { isRemoteAccessPagePath, REMOTE_API_PREFIX, resolveRemoteRuntimeApiBaseUrl } from './api';
import { isRemoteDevHostLocation, matchRemoteRoute } from './remote-route-paths';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';

export interface RemoteRuntimeState {
  enabled: boolean;
  workspaceId: string | null;
  pageBasePath: string | null;
  apiBasePath: string | null;
  authReady: boolean;
}

export interface ApplyRemoteRuntimeStateOptions {
  pageBasePath?: string | null;
  apiBasePath?: string | null;
  apiBaseUrl?: string | null;
  enabled?: boolean;
  authReady?: boolean;
}

const normalizeText = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const readInjectedRemoteApiBasePath = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const runtimeApiBasePath = normalizeText((window as any).__REMOTE_RUNTIME__?.apiBasePath);
  if (runtimeApiBasePath) {
    return runtimeApiBasePath;
  }

  return normalizeText((window as any).__REMOTE_CHAT_API_BASE_PATH__);
};

const readInjectedRemoteRuntime = (): Record<string, unknown> | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const runtime = (window as any).__REMOTE_RUNTIME__;
  return runtime && typeof runtime === 'object' ? (runtime as Record<string, unknown>) : null;
};

const readInjectedRemoteWorkspaceId = (): string | null => {
  const runtimeWorkspaceId = normalizeText(readInjectedRemoteRuntime()?.workspaceId);
  if (runtimeWorkspaceId) {
    return runtimeWorkspaceId;
  }
  if (typeof window === 'undefined') {
    return null;
  }
  const bootstrap = (window as any).__AGLIT_REMOTE_BOOTSTRAP__;
  if (bootstrap && typeof bootstrap === 'object') {
    return normalizeText((bootstrap as Record<string, unknown>).workspaceId);
  }
  return null;
};

const readRouteRemoteWorkspaceId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  return normalizeText(matchRemoteRoute(window.location.pathname || '').workspaceId);
};

const hasInjectedRemoteSurface = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  if (readInjectedRemoteApiBasePath()) {
    return true;
  }
  const runtime = readInjectedRemoteRuntime();
  if (runtime && runtime.enabled === true) {
    return true;
  }
  if (
    typeof document !== 'undefined' &&
    document
      .querySelector<HTMLMetaElement>('meta[name="aglit-app-surface"]')
      ?.getAttribute('content')
      ?.trim()
      .toLowerCase() === 'remote'
  ) {
    return true;
  }
  return false;
};

const derivePageBasePath = (apiBasePath: string | null): string | null => {
  if (apiBasePath) {
    return apiBasePath.replace(/\/api$/, '');
  }
  return null;
};

const hasRemoteSessionBootstrap = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  const windowSessionId = normalizeText((window as any).__AGLIT_REMOTE_SESSION_ID__);
  const windowSessionToken = normalizeText((window as any).__AGLIT_REMOTE_SESSION_TOKEN__);
  if (windowSessionId && windowSessionToken) {
    return true;
  }

  try {
    const storedSessionId = normalizeText(
      window.localStorage.getItem('aglit.remoteSession.sessionId')
    );
    const storedSessionToken = normalizeText(
      window.localStorage.getItem('aglit.remoteSession.token')
    );
    return Boolean(storedSessionId && storedSessionToken);
  } catch {
    return false;
  }
};

const deriveAuthReady = (): boolean => hasRemoteSessionBootstrap();

const inferRemoteApiBasePathFromLocation = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const pathname = window.location.pathname || '';
  const injectedApiBasePath = readInjectedRemoteApiBasePath();

  if (
    hasInjectedRemoteSurface() ||
    isRemoteDevHostLocation(window.location) ||
    isRemoteAccessPagePath(pathname) ||
    pathname.startsWith('/employees/') ||
    pathname.startsWith('/remote-access/') ||
    isVanityWorkspaceHostname(window.location.hostname || '')
  ) {
    if (injectedApiBasePath) {
      return injectedApiBasePath;
    }
    return REMOTE_API_PREFIX;
  }
  return null;
};

const isRemoteRuntimeRoute = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  const pathname = window.location.pathname || '';
  return (
    hasInjectedRemoteSurface() ||
    isRemoteDevHostLocation(window.location) ||
    isRemoteAccessPagePath(pathname) ||
    pathname === '/remote-access' ||
    pathname.startsWith('/remote-access/') ||
    pathname.startsWith('/employees/') ||
    isVanityWorkspaceHostname(window.location.hostname || '')
  );
};

export const isRemoteRuntimeScoped = (
  runtime: RemoteRuntimeState = getRemoteRuntime()
): boolean => {
  if (!runtime.enabled) {
    return false;
  }

  if (isRemoteRuntimeRoute()) {
    return true;
  }

  return false;
};

export const getRemoteRuntime = (): RemoteRuntimeState => {
  const remoteScopeState = useRemoteScopeStore.getState();
  const apiBasePath =
    normalizeText(remoteScopeState.apiBasePath) ?? inferRemoteApiBasePathFromLocation();
  const injectedRuntime = readInjectedRemoteRuntime();
  const injectedEnabled = injectedRuntime?.enabled === true;
  const enabled = remoteScopeState.enabled || injectedEnabled || Boolean(apiBasePath);
  const workspaceId =
    normalizeText(remoteScopeState.workspaceId) ??
    readInjectedRemoteWorkspaceId() ??
    readRouteRemoteWorkspaceId();
  const pageBasePath =
    normalizeText(remoteScopeState.pageBasePath) ?? derivePageBasePath(apiBasePath);

  return {
    enabled,
    workspaceId,
    apiBasePath,
    authReady:
      remoteScopeState.authReady ||
      ((typeof injectedRuntime?.authReady === 'boolean' ? injectedRuntime.authReady : false) &&
        hasRemoteSessionBootstrap()) ||
      // Scoped remote workspaces must become auth-ready through the bootstrap flow.
      // A stale session id/token in localStorage is not enough: the active
      // signing/encryption material may belong to an older device/session and can
      // otherwise trigger protected GET/SSE calls before repair commits.
      (!workspaceId && deriveAuthReady()),
    pageBasePath,
  };
};

export const isRemoteRuntimeEnabled = (): boolean => getRemoteRuntime().enabled;

export const hasRemoteWorkspaceContext = (
  runtime: RemoteRuntimeState = getRemoteRuntime()
): boolean =>
  runtime.enabled &&
  typeof runtime.workspaceId === 'string' &&
  runtime.workspaceId.trim().length > 0;

export const isUserRemoteRuntime = (runtime: RemoteRuntimeState = getRemoteRuntime()): boolean =>
  runtime.enabled && !hasRemoteWorkspaceContext(runtime) && runtime.authReady;

export const isPublicRemoteRuntime = (runtime: RemoteRuntimeState = getRemoteRuntime()): boolean =>
  runtime.enabled && !isUserRemoteRuntime(runtime);

export const applyRemoteRuntimeWindowState = (options: ApplyRemoteRuntimeStateOptions): void => {
  if (typeof window === 'undefined') {
    return;
  }

  const apiBasePath = normalizeText(options.apiBasePath) ?? inferRemoteApiBasePathFromLocation();
  const pageBasePath = normalizeText(options.pageBasePath) ?? derivePageBasePath(apiBasePath);
  const apiBaseUrl =
    typeof options.apiBaseUrl === 'string' && options.apiBaseUrl.trim().length > 0
      ? options.apiBaseUrl.trim()
      : apiBasePath
        ? resolveRemoteRuntimeApiBaseUrl(apiBasePath)
        : null;
  const runtime: RemoteRuntimeState = {
    enabled: options.enabled !== false && Boolean(apiBasePath),
    workspaceId: normalizeText(useRemoteScopeStore.getState().workspaceId),
    apiBasePath,
    pageBasePath,
    authReady: typeof options.authReady === 'boolean' ? options.authReady : deriveAuthReady(),
  };
  useRemoteScopeStore.getState().setRuntime({
    enabled: runtime.enabled,
    apiBasePath: runtime.apiBasePath,
    pageBasePath: runtime.pageBasePath,
    authReady: runtime.authReady,
  });

  if (apiBaseUrl) {
    (window as any).__API_BASE_URL__ = apiBaseUrl;
  }
};

export const clearRemoteRuntimeWindowState = (): void => {
  useRemoteScopeStore.getState().setRuntime({
    enabled: false,
    apiBasePath: null,
    pageBasePath: null,
    authReady: false,
  });
};
