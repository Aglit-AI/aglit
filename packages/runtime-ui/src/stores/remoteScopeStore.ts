import type { AglitWebsiteBranding } from '@/components/aglit/aglitWorkspaceModel';
import { create } from 'zustand';

import { matchRemoteRoute } from '../config/remote-route-paths';

export interface RemoteResolvedContext {
  authenticatedEmail?: string;
  deviceId?: string;
  resolvedEmployeeId?: string;
  resolvedAgentName?: string;
  resolvedAgentShortDescription?: string;
  resolvedAgentExamplePhrases?: string[];
  slug?: string;
  displayName?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  documentIconUrl?: string;
  remoteAccessAllowedEmailPatterns?: string[];
  websiteBranding?: AglitWebsiteBranding;
}

type RemoteScopeState = {
  cacheEpoch: number;
  deviceId: string | null;
  enabled: boolean;
  apiBasePath: string | null;
  pageBasePath: string | null;
  authReady: boolean;
  activeContext: RemoteResolvedContext | null;
  setRouteScope: (scope: { deviceId?: string | null }) => void;
  setRuntime: (runtime: {
    enabled?: boolean;
    apiBasePath?: string | null;
    pageBasePath?: string | null;
    authReady?: boolean;
  }) => void;
  setAuthReady: (authReady: boolean) => void;
  applyContext: (payload: unknown) => RemoteResolvedContext | null;
  clearContext: () => void;
  bumpCacheEpoch: () => void;
};

const readTrimmedString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const readTrimmedStringArray = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const normalized = value
    .filter((entry): entry is string => typeof entry === 'string')
    .map(entry => entry.trim())
    .filter(Boolean);
  return normalized.length > 0 ? normalized : undefined;
};

const normalizeRemoteResolvedContext = (payload: unknown): RemoteResolvedContext | null => {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  const record = payload as Record<string, unknown>;
  const aglitAccess =
    record.aglitAccess && typeof record.aglitAccess === 'object'
      ? (record.aglitAccess as Record<string, unknown>)
      : null;

  const resolvedEmployeeId =
    readTrimmedString(record.resolvedEmployeeId) ??
    readTrimmedString(record.primaryAssistantEmployeeId) ??
    readTrimmedString(aglitAccess?.primaryAssistantEmployeeId) ??
    // Older authenticated desktop bootstraps use this field name. Preserve the
    // server-issued value; this is presentation metadata, never an ID alias or grant.
    (record.authenticated === true ? readTrimmedString(record.resolvedAgentId) : undefined);

  const primaryEmployeeId =
    readTrimmedString(record.primaryAssistantEmployeeId) ??
    readTrimmedString(aglitAccess?.primaryAssistantEmployeeId);
  const isPrimaryAssistant = Boolean(resolvedEmployeeId && resolvedEmployeeId === primaryEmployeeId);

  const context: RemoteResolvedContext = {
    authenticatedEmail: readTrimmedString(record.authenticatedEmail)?.toLowerCase() ?? undefined,
    deviceId: readTrimmedString(record.deviceId) ?? readTrimmedString(record.selectedDeviceId),
    resolvedEmployeeId,
    resolvedAgentName:
      readTrimmedString(record.resolvedAgentName) ??
      (isPrimaryAssistant
        ? (readTrimmedString(record.primaryAssistantName) ??
          readTrimmedString(aglitAccess?.primaryAssistantName))
        : undefined),
    resolvedAgentShortDescription:
      readTrimmedString(record.resolvedAgentShortDescription) ??
      (isPrimaryAssistant
        ? (readTrimmedString(record.primaryAssistantShortDescription) ??
          readTrimmedString(aglitAccess?.primaryAssistantShortDescription))
        : undefined),
    resolvedAgentExamplePhrases:
      readTrimmedStringArray(record.resolvedAgentExamplePhrases) ??
      (isPrimaryAssistant
        ? (readTrimmedStringArray(record.primaryAssistantExamplePhrases) ??
          readTrimmedStringArray(aglitAccess?.primaryAssistantExamplePhrases))
        : undefined),
    slug: readTrimmedString(record.slug) ?? readTrimmedString(aglitAccess?.slug),
    displayName:
      readTrimmedString(record.displayName) ?? readTrimmedString(aglitAccess?.displayName),
    companyName:
      readTrimmedString(record.companyName) ?? readTrimmedString(aglitAccess?.companyName),
    organizationName:
      readTrimmedString(record.organizationName) ??
      readTrimmedString(aglitAccess?.organizationName),
    teamName: readTrimmedString(record.teamName) ?? readTrimmedString(aglitAccess?.teamName),
    companyLogoUrl:
      readTrimmedString(record.companyLogoUrl) ?? readTrimmedString(aglitAccess?.companyLogoUrl),
    documentIconUrl:
      readTrimmedString(record.documentIconUrl) ?? readTrimmedString(aglitAccess?.documentIconUrl),
    remoteAccessAllowedEmailPatterns:
      (Array.isArray(record.remoteAccessAllowedEmailPatterns)
        ? (record.remoteAccessAllowedEmailPatterns as string[])
        : undefined) ??
      (Array.isArray(aglitAccess?.remoteAccessAllowedEmailPatterns)
        ? (aglitAccess.remoteAccessAllowedEmailPatterns as string[])
        : undefined),
    websiteBranding:
      (record.websiteBranding as AglitWebsiteBranding | undefined) ??
      (aglitAccess?.websiteBranding as AglitWebsiteBranding | undefined),
  };

  if (!context.deviceId && !context.resolvedEmployeeId && !context.authenticatedEmail) {
    return null;
  }
  return context;
};

const getContextSignature = (context: RemoteResolvedContext | null): string => {
  if (!context) {
    return 'null';
  }
  return JSON.stringify(context);
};

const areContextsEqual = (
  current: RemoteResolvedContext | null,
  next: RemoteResolvedContext | null
): boolean => getContextSignature(current) === getContextSignature(next);

const isContextCompatibleWithScope = (
  context: RemoteResolvedContext | null,
  scope: { deviceId: string | null }
): boolean => {
  if (!context) {
    return true;
  }
  const contextDeviceId = context.deviceId?.trim() || null;
  if (contextDeviceId && scope.deviceId && contextDeviceId !== scope.deviceId) {
    return false;
  }
  return true;
};

const readInitialRouteScope = (): {
  deviceId: string | null;
} => {
  if (typeof window === 'undefined') {
    return {
      deviceId: null,
    };
  }
  const route = matchRemoteRoute(window.location.pathname ?? '');
  return {
    deviceId: route.deviceId,
  };
};

const initialRouteScope = readInitialRouteScope();

export const useRemoteScopeStore = create<RemoteScopeState>(set => ({
  cacheEpoch: 0,
  deviceId: initialRouteScope.deviceId,
  enabled: false,
  apiBasePath: null,
  pageBasePath: null,
  authReady: false,
  activeContext: null,
  setRouteScope: scope =>
    set(current => {
      const deviceId = scope.deviceId?.trim() || null;
      // Rehydrating the same employee retains its authenticated context.
      if (current.deviceId === deviceId) {
        return current;
      }
      return {
        ...current,
        deviceId,
        // A context without scope fields is not portable between employees. Wait for
        // the new scope's authenticated response instead of retaining its old agent.
        activeContext: null,
      };
    }),
  setRuntime: runtime =>
    set(current => {
      const nextEnabled = typeof runtime.enabled === 'boolean' ? runtime.enabled : current.enabled;
      const nextApiBasePath =
        runtime.apiBasePath === undefined
          ? current.apiBasePath
          : runtime.apiBasePath?.trim() || null;
      const nextPageBasePath =
        runtime.pageBasePath === undefined
          ? current.pageBasePath
          : runtime.pageBasePath?.trim() || null;
      const nextAuthReady =
        typeof runtime.authReady === 'boolean' ? runtime.authReady : current.authReady;
      if (
        current.enabled === nextEnabled &&
        current.apiBasePath === nextApiBasePath &&
        current.pageBasePath === nextPageBasePath &&
        current.authReady === nextAuthReady
      ) {
        return current;
      }
      return {
        ...current,
        enabled: nextEnabled,
        apiBasePath: nextApiBasePath,
        pageBasePath: nextPageBasePath,
        authReady: nextAuthReady,
      };
    }),
  setAuthReady: authReady =>
    set(current => (current.authReady === authReady ? current : { ...current, authReady })),
  applyContext: payload => {
    const normalized = normalizeRemoteResolvedContext(payload);
    const normalizedDeviceId = normalized?.deviceId?.trim() || null;
    let appliedContext: RemoteResolvedContext | null = null;
    set(current => {
      const deviceId = current.deviceId || normalizedDeviceId;
      const nextScope = { deviceId };
      // Participant requests can authenticate another device while this route stays
      // selected. Their responses must not erase the selected employee's context.
      if (!isContextCompatibleWithScope(normalized, nextScope)) {
        return current;
      }
      const nextContext = normalized;
      appliedContext = nextContext;
      if (
        current.deviceId === deviceId &&
        areContextsEqual(current.activeContext, nextContext)
      ) {
        return current;
      }
      return {
        ...current,
        deviceId,
        activeContext: nextContext,
      };
    });
    return appliedContext;
  },
  clearContext: () => {
    set(current => {
      if (current.activeContext === null) {
        return current;
      }
      return {
        ...current,
        activeContext: null,
      };
    });
  },
  bumpCacheEpoch: () => {
    set(current => ({
      ...current,
      cacheEpoch: current.cacheEpoch + 1,
      activeContext: null,
      authReady: false,
    }));
  },
}));

export const applyRemoteResolvedContextPayload = (
  payload: unknown
): RemoteResolvedContext | null => {
  return useRemoteScopeStore.getState().applyContext(payload);
};
