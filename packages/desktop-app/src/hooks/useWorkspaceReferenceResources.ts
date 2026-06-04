import { typedApi } from '@/api/desktop-api';
import { runtimeAPI } from '@/api/runtime-api';
import { getRemoteDeviceId } from '@/config/api';
import { getRemoteRuntime } from '@/config/remote-runtime';
import { useRemoteScopeStore } from '@/stores/remoteScopeStore';
import { useWorkspaceAccessStore } from '@/stores/workspaceAccessStore';
import { useEffect, useMemo, useState } from 'react';
import { RuntimeApiEndpoint, buildWorkspaceReferenceResourcesPath } from '@aglit-ai/types';

export type WorkspaceReferenceResource = {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  examplePhrases?: string[];
  readOnly: true;
  selected?: boolean;
};

export type WorkspaceReferenceResources = {
  agents: WorkspaceReferenceResource[];
  tasks: WorkspaceReferenceResource[];
  customTools: WorkspaceReferenceResource[];
  skills: WorkspaceReferenceResource[];
  browserProfiles: WorkspaceReferenceResource[];
  containerProfiles: WorkspaceReferenceResource[];
  desktopAppProfiles: WorkspaceReferenceResource[];
};

type ReferenceResourcesResponse = {
  success?: boolean;
  resources?: Partial<WorkspaceReferenceResources>;
};

const EMPTY_RESOURCES: WorkspaceReferenceResources = {
  agents: [],
  tasks: [],
  customTools: [],
  skills: [],
  browserProfiles: [],
  containerProfiles: [],
  desktopAppProfiles: [],
};

const normalizeReferenceWorkspaceId = (workspaceId: string | null | undefined): string | null => {
  const trimmed = workspaceId?.trim() || '';
  if (!trimmed) {
    return null;
  }
  const localReferenceMatch = /^aglref_(.+)$/i.exec(trimmed);
  return localReferenceMatch?.[1]?.trim() || trimmed;
};

const workspaceResourcesCache = new Map<string, WorkspaceReferenceResources>();
const workspaceResourcesInflight = new Map<string, Promise<WorkspaceReferenceResources>>();

const getTimingNow = (): number =>
  typeof performance !== 'undefined' ? performance.now() : Date.now();

const getElapsedMs = (startedAt: number): number => Math.round(getTimingNow() - startedAt);

const toTrimmedString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const normalizeResourceList = (value: unknown): WorkspaceReferenceResource[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map(entry => {
      if (!entry || typeof entry !== 'object') {
        return null;
      }
      const record = entry as Record<string, unknown>;
      const id = typeof record.id === 'string' ? record.id.trim() : '';
      const name = typeof record.name === 'string' ? record.name.trim() : '';
      if (!id || !name) {
        return null;
      }
      const description =
        typeof record.description === 'string' && record.description.trim().length > 0
          ? record.description.trim()
          : undefined;
      const icon =
        typeof record.icon === 'string' && record.icon.trim().length > 0
          ? record.icon.trim()
          : undefined;
      const examplePhrases = Array.isArray(record.examplePhrases)
        ? record.examplePhrases
            .map(entry => (typeof entry === 'string' ? entry.trim() : ''))
            .filter(Boolean)
        : undefined;
      return {
        id,
        name,
        ...(description ? { description } : {}),
        ...(icon ? { icon } : {}),
        ...(examplePhrases && examplePhrases.length > 0 ? { examplePhrases } : {}),
        readOnly: true as const,
        ...(typeof record.selected === 'boolean' ? { selected: record.selected } : {}),
      };
    })
    .filter((entry): entry is WorkspaceReferenceResource => entry !== null);
};

const normalizeResources = (
  resources?: Partial<WorkspaceReferenceResources>
): WorkspaceReferenceResources => ({
  agents: normalizeResourceList(resources?.agents),
  tasks: normalizeResourceList(resources?.tasks),
  customTools: normalizeResourceList(resources?.customTools),
  skills: normalizeResourceList(resources?.skills),
  browserProfiles: normalizeResourceList(resources?.browserProfiles),
  containerProfiles: normalizeResourceList(resources?.containerProfiles),
  desktopAppProfiles: normalizeResourceList(resources?.desktopAppProfiles),
});

export const useWorkspaceReferenceResources = (workspaceId: string | null | undefined) => {
  const normalizedWorkspaceId = normalizeReferenceWorkspaceId(workspaceId);
  const remoteRuntime = getRemoteRuntime();
  const remoteScopeWorkspaceId = useRemoteScopeStore(state => state.workspaceId);
  const activeAccess = useWorkspaceAccessStore(state => state.activeAccess);
  const bootstrapResources = useMemo(
    () =>
      normalizedWorkspaceId &&
      activeAccess?.workspaceId?.trim() === normalizedWorkspaceId &&
      activeAccess?.bootstrapResources
        ? normalizeResources(
            activeAccess.bootstrapResources as Partial<WorkspaceReferenceResources> | undefined
          )
        : EMPTY_RESOURCES,
    [activeAccess?.bootstrapResources, activeAccess?.workspaceId, normalizedWorkspaceId]
  );
  const shouldApplyScopeFilters = getRemoteRuntime().enabled;
  const shouldUseBootstrapOnly =
    remoteRuntime.enabled &&
    normalizedWorkspaceId !== null &&
    activeAccess?.workspaceId?.trim() === normalizedWorkspaceId;
  const accessActivationToken =
    shouldApplyScopeFilters && typeof activeAccess?.activatedAt === 'number'
      ? String(activeAccess.activatedAt)
      : '';
  const hasResolvedRemoteWorkspaceAccess = shouldApplyScopeFilters
    ? Boolean(normalizedWorkspaceId && (!remoteScopeWorkspaceId || remoteRuntime.authReady))
    : true;
  const companyId = shouldApplyScopeFilters ? toTrimmedString(activeAccess?.companyId) : undefined;
  const organizationId = shouldApplyScopeFilters
    ? toTrimmedString(activeAccess?.organizationId)
    : undefined;
  const teamId = shouldApplyScopeFilters ? toTrimmedString(activeAccess?.teamId) : undefined;
  const deviceId = shouldApplyScopeFilters ? toTrimmedString(getRemoteDeviceId()) : undefined;
  const cacheKey = normalizedWorkspaceId
    ? [
        normalizedWorkspaceId,
        companyId || '',
        organizationId || '',
        teamId || '',
        deviceId || '',
        accessActivationToken,
      ].join('|')
    : null;
  const [resources, setResources] = useState<WorkspaceReferenceResources>(() =>
    cacheKey ? (workspaceResourcesCache.get(cacheKey) ?? bootstrapResources) : bootstrapResources
  );

  useEffect(() => {
    let cancelled = false;
    const requestStartedAt = getTimingNow();
    const shouldLogResourceTiming = process.env.NODE_ENV !== 'production' || remoteRuntime.enabled;
    const logResourceTiming = (phase: string, details: Record<string, unknown> = {}) => {
      if (!shouldLogResourceTiming) {
        return;
      }
      console.info('[useWorkspaceReferenceResources] timing', {
        phase,
        elapsedMs: getElapsedMs(requestStartedAt),
        workspaceId: normalizedWorkspaceId,
        remoteRuntimeEnabled: remoteRuntime.enabled,
        remoteScopeWorkspaceId,
        authReady: remoteRuntime.authReady,
        cacheKey,
        ...details,
      });
    };

    if (!normalizedWorkspaceId) {
      logResourceTiming('skip-no-workspace');
      setResources(EMPTY_RESOURCES);
      return () => {
        cancelled = true;
      };
    }

    if (shouldUseBootstrapOnly) {
      logResourceTiming('bootstrap-only', {
        counts: {
          agents: bootstrapResources.agents.length,
          tasks: bootstrapResources.tasks.length,
        },
      });
      setResources(bootstrapResources);
      return () => {
        cancelled = true;
      };
    }

    if (!hasResolvedRemoteWorkspaceAccess) {
      logResourceTiming('skip-auth-not-ready');
      setResources(EMPTY_RESOURCES);
      return () => {
        cancelled = true;
      };
    }

    const cachedResources = cacheKey ? workspaceResourcesCache.get(cacheKey) : undefined;
    if (cachedResources) {
      setResources(cachedResources);
    } else if (bootstrapResources !== EMPTY_RESOURCES) {
      setResources(bootstrapResources);
    }

    const existingInflight = cacheKey ? workspaceResourcesInflight.get(cacheKey) : undefined;
    logResourceTiming(existingInflight ? 'request-join-inflight' : 'request-start', {
      cached: Boolean(cachedResources),
      usingBootstrapFallback: !cachedResources && bootstrapResources !== EMPTY_RESOURCES,
      companyId: companyId ?? null,
      organizationId: organizationId ?? null,
      teamId: teamId ?? null,
      deviceId: deviceId ?? null,
    });
    const searchParams = new URLSearchParams();
    if (companyId) {
      searchParams.set('companyId', companyId);
    }
    if (organizationId) {
      searchParams.set('organizationId', organizationId);
    }
    if (teamId) {
      searchParams.set('teamId', teamId);
    }
    if (deviceId) {
      searchParams.set('deviceId', deviceId);
    }
    const queryString = searchParams.toString();
    const loadPromise =
      existingInflight ??
      (remoteRuntime.enabled
        ? runtimeAPI.requestEndpoint(RuntimeApiEndpoint.GET_WORKSPACE_REFERENCE_RESOURCES, {
            input: { workspaceId: normalizedWorkspaceId },
            query: {
              ...(companyId ? { companyId } : {}),
              ...(organizationId ? { organizationId } : {}),
              ...(teamId ? { teamId } : {}),
              ...(deviceId ? { deviceId } : {}),
            },
          })
        : typedApi.call<ReferenceResourcesResponse>({
            method: 'GET',
            path: buildWorkspaceReferenceResourcesPath(
              normalizedWorkspaceId,
              queryString
                ? (Object.fromEntries(searchParams.entries()) as Record<string, string>)
                : {}
            ),
          })
      )
        .then(result => {
          const response = (result ?? null) as ReferenceResourcesResponse | null;
          if (!response?.success) {
            logResourceTiming('request-result', { success: false });
            return bootstrapResources !== EMPTY_RESOURCES ? bootstrapResources : EMPTY_RESOURCES;
          }
          const normalized = normalizeResources(response.resources);
          logResourceTiming('request-result', {
            success: true,
            counts: {
              agents: normalized.agents.length,
              tasks: normalized.tasks.length,
              customTools: normalized.customTools.length,
              skills: normalized.skills.length,
            },
          });
          return normalized;
        })
        .catch(error => {
          const message = error instanceof Error ? error.message : String(error ?? '');
          logResourceTiming('request-error', { error: message });
          if (!/Reference not found:/i.test(message)) {
            console.warn('[useWorkspaceReferenceResources] Failed to load resources:', error);
          }
          return bootstrapResources !== EMPTY_RESOURCES ? bootstrapResources : EMPTY_RESOURCES;
        })
        .finally(() => {
          if (cacheKey) {
            workspaceResourcesInflight.delete(cacheKey);
          }
        });

    if (!existingInflight && cacheKey) {
      workspaceResourcesInflight.set(cacheKey, loadPromise);
    }

    void loadPromise.then(nextResources => {
      if (cacheKey) {
        workspaceResourcesCache.set(cacheKey, nextResources);
      }
      if (!cancelled) {
        setResources(nextResources);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [
    accessActivationToken,
    bootstrapResources,
    cacheKey,
    companyId,
    deviceId,
    hasResolvedRemoteWorkspaceAccess,
    normalizedWorkspaceId,
    organizationId,
    remoteRuntime.authReady,
    remoteRuntime.enabled,
    remoteScopeWorkspaceId,
    shouldUseBootstrapOnly,
    teamId,
  ]);

  return resources;
};
