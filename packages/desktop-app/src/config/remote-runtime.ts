import { getRemoteWorkspaceIdFromLocation, getResolvedRemoteAccessScope } from './api';

export type RemoteRuntimeScope = 'public' | 'workspace' | 'user' | null;

export interface RemoteRuntimeCapabilities {
  canBootstrapAgentStore: boolean;
  canReadSystemSettings: boolean;
  canReadUserSettings: boolean;
  canReadCliAuthStatus: boolean;
  canReadDependencySetup: boolean;
  canReadWorkspaceReferenceResources: boolean;
  canReadHomeWidgets: boolean;
  canListWorkspaceReferences: boolean;
}

export interface RemoteRuntimeState {
  enabled: boolean;
  scope: RemoteRuntimeScope;
  chatMode: string | null;
  workspaceId: string | null;
  pageBasePath: string | null;
  apiBasePath: string | null;
  capabilities: RemoteRuntimeCapabilities;
}

const defaultCapabilitiesForScope = (scope: RemoteRuntimeScope): RemoteRuntimeCapabilities => {
  if (scope === 'user') {
    return {
      canBootstrapAgentStore: true,
      canReadSystemSettings: true,
      canReadUserSettings: true,
      canReadCliAuthStatus: true,
      canReadDependencySetup: true,
      canReadWorkspaceReferenceResources: true,
      canReadHomeWidgets: true,
      canListWorkspaceReferences: true,
    };
  }

  if (scope === 'workspace') {
    return {
      canBootstrapAgentStore: false,
      canReadSystemSettings: false,
      canReadUserSettings: false,
      canReadCliAuthStatus: false,
      canReadDependencySetup: false,
      canReadWorkspaceReferenceResources: true,
      canReadHomeWidgets: true,
      canListWorkspaceReferences: true,
    };
  }

  if (scope === 'public') {
    return {
      canBootstrapAgentStore: false,
      canReadSystemSettings: false,
      canReadUserSettings: false,
      canReadCliAuthStatus: false,
      canReadDependencySetup: false,
      canReadWorkspaceReferenceResources: false,
      canReadHomeWidgets: false,
      canListWorkspaceReferences: false,
    };
  }

  return {
    canBootstrapAgentStore: false,
    canReadSystemSettings: false,
    canReadUserSettings: false,
    canReadCliAuthStatus: false,
    canReadDependencySetup: false,
    canReadWorkspaceReferenceResources: false,
    canReadHomeWidgets: false,
    canListWorkspaceReferences: false,
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const readInjectedRuntime = (): RemoteRuntimeState | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const injected = (window as any).__REMOTE_RUNTIME__;
  if (!isRecord(injected)) {
    return null;
  }

  const scope =
    injected.scope === 'public' || injected.scope === 'workspace' || injected.scope === 'user'
      ? injected.scope
      : null;
  const defaultCapabilities = defaultCapabilitiesForScope(scope);
  const rawCapabilities = isRecord(injected.capabilities) ? injected.capabilities : {};

  return {
    enabled: injected.enabled !== false && scope !== null,
    scope,
    chatMode: typeof injected.chatMode === 'string' ? injected.chatMode : null,
    workspaceId: typeof injected.workspaceId === 'string' ? injected.workspaceId : null,
    pageBasePath: typeof injected.pageBasePath === 'string' ? injected.pageBasePath : null,
    apiBasePath: typeof injected.apiBasePath === 'string' ? injected.apiBasePath : null,
    capabilities: {
      canBootstrapAgentStore:
        typeof rawCapabilities.canBootstrapAgentStore === 'boolean'
          ? rawCapabilities.canBootstrapAgentStore
          : defaultCapabilities.canBootstrapAgentStore,
      canReadSystemSettings:
        typeof rawCapabilities.canReadSystemSettings === 'boolean'
          ? rawCapabilities.canReadSystemSettings
          : defaultCapabilities.canReadSystemSettings,
      canReadUserSettings:
        typeof rawCapabilities.canReadUserSettings === 'boolean'
          ? rawCapabilities.canReadUserSettings
          : defaultCapabilities.canReadUserSettings,
      canReadCliAuthStatus:
        typeof rawCapabilities.canReadCliAuthStatus === 'boolean'
          ? rawCapabilities.canReadCliAuthStatus
          : defaultCapabilities.canReadCliAuthStatus,
      canReadDependencySetup:
        typeof rawCapabilities.canReadDependencySetup === 'boolean'
          ? rawCapabilities.canReadDependencySetup
          : defaultCapabilities.canReadDependencySetup,
      canReadWorkspaceReferenceResources:
        typeof rawCapabilities.canReadWorkspaceReferenceResources === 'boolean'
          ? rawCapabilities.canReadWorkspaceReferenceResources
          : defaultCapabilities.canReadWorkspaceReferenceResources,
      canReadHomeWidgets:
        typeof rawCapabilities.canReadHomeWidgets === 'boolean'
          ? rawCapabilities.canReadHomeWidgets
          : defaultCapabilities.canReadHomeWidgets,
      canListWorkspaceReferences:
        typeof rawCapabilities.canListWorkspaceReferences === 'boolean'
          ? rawCapabilities.canListWorkspaceReferences
          : defaultCapabilities.canListWorkspaceReferences,
    },
  };
};

export const getRemoteRuntime = (): RemoteRuntimeState => {
  const injected = readInjectedRuntime();
  if (injected) {
    return injected;
  }

  const scope = getResolvedRemoteAccessScope();
  return {
    enabled: scope !== null,
    scope,
    chatMode: typeof window !== 'undefined' ? ((window as any).__CHAT_MODE__ ?? null) : null,
    workspaceId: getRemoteWorkspaceIdFromLocation(),
    pageBasePath:
      typeof window !== 'undefined' && typeof (window as any).__REMOTE_CHAT_BASE_PATH__ === 'string'
        ? (window as any).__REMOTE_CHAT_BASE_PATH__
        : null,
    apiBasePath:
      typeof window !== 'undefined' &&
      typeof (window as any).__REMOTE_RUNTIME_API_BASE_PATH__ === 'string'
        ? (window as any).__REMOTE_RUNTIME_API_BASE_PATH__
        : null,
    capabilities: defaultCapabilitiesForScope(scope),
  };
};

export const isRemoteRuntimeEnabled = (): boolean => getRemoteRuntime().enabled;

export const hasRemoteRuntimeCapability = (capability: keyof RemoteRuntimeCapabilities): boolean =>
  getRemoteRuntime().capabilities[capability];
