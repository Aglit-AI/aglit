import { create } from 'zustand';

import { matchRemoteRoute } from '../config/remote-route-paths';

export interface RemoteResolvedContext {
  authenticatedEmail?: string;
  deviceId?: string;
  resolvedEmployeeId?: string;
  resolvedAgentName?: string;
  resolvedAgentShortDescription?: string;
  resolvedAgentExamplePhrases?: string[];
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
  clearContext: (forget?: boolean) => void;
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
  const context: RemoteResolvedContext = {
    authenticatedEmail: readTrimmedString(record.authenticatedEmail)?.toLowerCase(),
    deviceId: readTrimmedString(record.deviceId) ?? readTrimmedString(record.selectedDeviceId),
    resolvedEmployeeId: readTrimmedString(record.resolvedEmployeeId),
    resolvedAgentName: readTrimmedString(record.resolvedAgentName),
    resolvedAgentShortDescription: readTrimmedString(record.resolvedAgentShortDescription),
    resolvedAgentExamplePhrases: readTrimmedStringArray(record.resolvedAgentExamplePhrases),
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

// Each computer's last authenticated context for this account. Switching back to an
// employee restores it at once, so its cached models, stream frame and lists show
// while the new connection authenticates. Cleared with the account cache epoch.
const contextByDevice = new Map<string, RemoteResolvedContext>();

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
        // Readiness belongs to the old device until this device authenticates.
        authReady: false,
        // A context without scope fields is not portable between employees. Restore
        // only this device's own last context; otherwise wait for its response.
        activeContext: (deviceId && contextByDevice.get(deviceId)) || null,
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
      // A failed or partial auth response carries no account. It must not erase this
      // device's remembered context; sign-out clears it through the cache epoch.
      const remembered = deviceId ? contextByDevice.get(deviceId) : undefined;
      const nextContext = remembered && !normalized?.authenticatedEmail
        ? { ...remembered, ...Object.fromEntries(Object.entries(normalized ?? {}).filter(([, value]) => value !== undefined)),
          authenticatedEmail: remembered.authenticatedEmail }
        : normalized;
      appliedContext = nextContext;
      const contextDeviceId = nextContext?.deviceId?.trim() || deviceId;
      if (nextContext && contextDeviceId && nextContext.authenticatedEmail) contextByDevice.set(contextDeviceId, nextContext);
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
  clearContext: (forget = false) => {
    if (forget) contextByDevice.clear();
    set(current => {
      // Switching employees clears the context while the route changes. The
      // selected device's own remembered context (same account; account changes
      // clear it through the cache epoch) stays shown until its refresh lands.
      const restored = (current.deviceId && contextByDevice.get(current.deviceId)) || null;
      if (current.activeContext === restored) {
        return current;
      }
      return {
        ...current,
        activeContext: restored,
      };
    });
  },
  bumpCacheEpoch: () => {
    contextByDevice.clear();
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
