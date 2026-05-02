import { typedApi } from '@/api/desktop-api';
import { getDesktopLocalPackageResourceUrl, getRemoteDeviceId } from '@/config/api';
import { getRemoteRuntime } from '@/config/remote-runtime';
import { useWorkspaceAccessStore } from '@/stores/workspaceAccessStore';
import { useEffect, useMemo, useState } from 'react';
import { buildWorkspaceReferenceResourcesPath } from '@aglit-ai/types';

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
  widgets: WorkspaceReferenceResource[];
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
  widgets: [],
  browserProfiles: [],
  containerProfiles: [],
  desktopAppProfiles: [],
};

const workspaceResourcesCache = new Map<string, WorkspaceReferenceResources>();
const workspaceResourcesInflight = new Map<string, Promise<WorkspaceReferenceResources>>();

const shouldUseLocalDevWorkspaceResources = (remoteRuntimeEnabled: boolean) => {
  if (typeof window === 'undefined') {
    return false;
  }
  const hostname = (window.location.hostname || '').trim().toLowerCase();
  return (
    remoteRuntimeEnabled &&
    (hostname === 'localhost' || hostname === '127.0.0.1' || hostname.endsWith('.localhost'))
  );
};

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
  widgets: normalizeResourceList(resources?.widgets),
  browserProfiles: normalizeResourceList(resources?.browserProfiles),
  containerProfiles: normalizeResourceList(resources?.containerProfiles),
  desktopAppProfiles: normalizeResourceList(resources?.desktopAppProfiles),
});

export const useWorkspaceReferenceResources = (workspaceId: string | null | undefined) => {
  const normalizedWorkspaceId = workspaceId?.trim() || null;
  const remoteRuntime = getRemoteRuntime();
  const activeAccess = useWorkspaceAccessStore(state => state.activeAccess);
  const bootstrapResources = useMemo(
    () =>
      remoteRuntime.enabled && remoteRuntime.authReady
        ? EMPTY_RESOURCES
        : normalizedWorkspaceId &&
            activeAccess?.workspaceId?.trim() === normalizedWorkspaceId &&
            activeAccess?.bootstrapResources
          ? normalizeResources(
              activeAccess.bootstrapResources as Partial<WorkspaceReferenceResources> | undefined
            )
          : EMPTY_RESOURCES,
    [
      activeAccess?.bootstrapResources,
      activeAccess?.workspaceId,
      normalizedWorkspaceId,
      remoteRuntime.authReady,
      remoteRuntime.enabled,
    ]
  );
  const shouldApplyScopeFilters = getRemoteRuntime().enabled;
  const shouldUseLocalDevFetch = shouldUseLocalDevWorkspaceResources(remoteRuntime.enabled);
  const shouldUseBootstrapOnly =
    remoteRuntime.enabled && !remoteRuntime.authReady && !shouldUseLocalDevFetch;
  const accessActivationToken =
    shouldApplyScopeFilters && typeof activeAccess?.activatedAt === 'number'
      ? String(activeAccess.activatedAt)
      : '';
  const hasResolvedRemoteWorkspaceAccess = shouldApplyScopeFilters
    ? Boolean(normalizedWorkspaceId && (!remoteRuntime.workspaceId || remoteRuntime.authReady))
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

    if (!normalizedWorkspaceId) {
      setResources(EMPTY_RESOURCES);
      return () => {
        cancelled = true;
      };
    }

    if (shouldUseBootstrapOnly) {
      setResources(bootstrapResources);
      return () => {
        cancelled = true;
      };
    }

    if (!hasResolvedRemoteWorkspaceAccess) {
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
      (shouldUseLocalDevFetch
        ? fetch(
            getDesktopLocalPackageResourceUrl(
              buildWorkspaceReferenceResourcesPath(
                normalizedWorkspaceId,
                queryString
                  ? (Object.fromEntries(searchParams.entries()) as Record<string, string>)
                  : {}
              )
            ),
            {
              credentials: 'include',
              headers: {
                Accept: 'application/json',
              },
            }
          ).then(async response => {
            if (!response.ok) {
              return null;
            }
            return (await response.json()) as ReferenceResourcesResponse | null;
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
            return bootstrapResources !== EMPTY_RESOURCES ? bootstrapResources : EMPTY_RESOURCES;
          }
          return normalizeResources(response.resources);
        })
        .catch(error => {
          console.warn('[useWorkspaceReferenceResources] Failed to load resources:', error);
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
    shouldUseBootstrapOnly,
    teamId,
  ]);

  return resources;
};
