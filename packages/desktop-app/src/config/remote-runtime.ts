import {
  getRemoteWorkspaceIdFromLocation,
  isRemoteWorkspacePagePath,
  REMOTE_WORKSPACE_RUNTIME_API_PREFIX,
  resolveRemoteRuntimeApiBaseUrl,
} from './api';

export interface RemoteRuntimeState {
  enabled: boolean;
  workspaceId: string | null;
  pageBasePath: string | null;
  apiBasePath: string | null;
  authReady: boolean;
}

export interface ApplyRemoteRuntimeStateOptions {
  workspaceId?: string | null;
  pageBasePath?: string | null;
  apiBasePath?: string | null;
  apiBaseUrl?: string | null;
  enabled?: boolean;
  authReady?: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const normalizeText = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const getInjectedWorkspaceId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const injected = (window as any).__AGLIT_ACCESS__;
  if (!isRecord(injected)) {
    return null;
  }
  return normalizeText(injected.workspaceId);
};

const derivePageBasePath = (
  apiBasePath: string | null,
  workspaceId: string | null
): string | null => {
  if (apiBasePath) {
    return apiBasePath.replace(/\/api$/, '');
  }
  if (workspaceId) {
    return REMOTE_WORKSPACE_RUNTIME_API_PREFIX.replace(/\/api$/, '');
  }
  return null;
};

const deriveAuthReady = (workspaceId: string | null): boolean => {
  void workspaceId;
  return true;
};

const inferRemoteApiBasePathFromLocation = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const pathname = window.location.pathname || '';
  const workspaceId = getRemoteWorkspaceIdFromLocation() ?? getInjectedWorkspaceId();

  if (workspaceId || isRemoteWorkspacePagePath(pathname) || pathname.startsWith('/devices/')) {
    return REMOTE_WORKSPACE_RUNTIME_API_PREFIX;
  }
  return null;
};

const readInjectedRuntime = (): RemoteRuntimeState | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const injected = (window as any).__REMOTE_RUNTIME__;
  if (!isRecord(injected)) {
    return null;
  }

  const workspaceId = normalizeText(injected.workspaceId);
  const apiBasePath = normalizeText(injected.apiBasePath);
  const pageBasePath = normalizeText(injected.pageBasePath);
  const rawAuthReady = injected.authReady;

  return {
    enabled: injected.enabled !== false,
    workspaceId,
    pageBasePath,
    apiBasePath,
    authReady: typeof rawAuthReady === 'boolean' ? rawAuthReady : deriveAuthReady(workspaceId),
  };
};

export const getRemoteRuntime = (): RemoteRuntimeState => {
  const injected = readInjectedRuntime();
  if (injected) {
    return injected;
  }

  const workspaceId = getRemoteWorkspaceIdFromLocation() ?? getInjectedWorkspaceId();
  const apiBasePath =
    typeof window !== 'undefined'
      ? (normalizeText((window as any).__REMOTE_RUNTIME_API_BASE_PATH__) ??
        inferRemoteApiBasePathFromLocation())
      : null;
  const enabled = Boolean(apiBasePath);

  return {
    enabled,
    workspaceId,
    apiBasePath,
    authReady: deriveAuthReady(workspaceId),
    pageBasePath:
      typeof window !== 'undefined'
        ? (normalizeText((window as any).__REMOTE_CHAT_BASE_PATH__) ??
          derivePageBasePath(apiBasePath, workspaceId))
        : null,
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
  runtime.enabled && runtime.authReady && !hasRemoteWorkspaceContext(runtime);

export const isPublicRemoteRuntime = (runtime: RemoteRuntimeState = getRemoteRuntime()): boolean =>
  runtime.enabled && !isUserRemoteRuntime(runtime);

export const applyRemoteRuntimeWindowState = (options: ApplyRemoteRuntimeStateOptions): void => {
  if (typeof window === 'undefined') {
    return;
  }

  const workspaceId = normalizeText(options.workspaceId);
  const apiBasePath = normalizeText(options.apiBasePath) ?? inferRemoteApiBasePathFromLocation();
  const pageBasePath =
    normalizeText(options.pageBasePath) ?? derivePageBasePath(apiBasePath, workspaceId);
  const apiBaseUrl =
    typeof options.apiBaseUrl === 'string' && options.apiBaseUrl.trim().length > 0
      ? options.apiBaseUrl.trim()
      : apiBasePath
        ? resolveRemoteRuntimeApiBaseUrl(apiBasePath)
        : null;
  const runtime: RemoteRuntimeState = {
    enabled: options.enabled !== false && Boolean(apiBasePath),
    workspaceId,
    apiBasePath,
    pageBasePath,
    authReady:
      typeof options.authReady === 'boolean' ? options.authReady : deriveAuthReady(workspaceId),
  };

  (window as any).__REMOTE_CHAT_BASE_PATH__ = pageBasePath;
  (window as any).__REMOTE_RUNTIME_API_BASE_PATH__ = apiBasePath;
  if (apiBaseUrl) {
    (window as any).__API_BASE_URL__ = apiBaseUrl;
  }
  (window as any).__REMOTE_RUNTIME__ = runtime;

  if (workspaceId) {
    (window as any).__AGLIT_ACCESS__ = {
      ...(((window as any).__AGLIT_ACCESS__ as Record<string, unknown> | undefined) ?? {}),
      workspaceId,
    };
  } else if (isRecord((window as any).__AGLIT_ACCESS__)) {
    const nextAccess = { ...((window as any).__AGLIT_ACCESS__ as Record<string, unknown>) };
    delete nextAccess.workspaceId;
    (window as any).__AGLIT_ACCESS__ = nextAccess;
  }
};
