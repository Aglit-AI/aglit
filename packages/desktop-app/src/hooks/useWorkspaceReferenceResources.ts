import { p1_workspacesTools } from '@/generated/tool-client';
import { useEffect, useState } from 'react';

export type WorkspaceReferenceResource = {
  id: string;
  originalId: string;
  name: string;
  description?: string;
  icon?: string;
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
      const originalId = typeof record.originalId === 'string' ? record.originalId.trim() : '';
      const name = typeof record.name === 'string' ? record.name.trim() : '';
      if (!id || !originalId || !name) {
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
      return {
        id,
        originalId,
        name,
        ...(description ? { description } : {}),
        ...(icon ? { icon } : {}),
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
  const [resources, setResources] = useState<WorkspaceReferenceResources>(() =>
    normalizedWorkspaceId
      ? (workspaceResourcesCache.get(normalizedWorkspaceId) ?? EMPTY_RESOURCES)
      : EMPTY_RESOURCES
  );

  useEffect(() => {
    let cancelled = false;

    if (!normalizedWorkspaceId) {
      setResources(EMPTY_RESOURCES);
      return () => {
        cancelled = true;
      };
    }

    const cachedResources = workspaceResourcesCache.get(normalizedWorkspaceId);
    if (cachedResources) {
      setResources(cachedResources);
    }

    const existingInflight = workspaceResourcesInflight.get(normalizedWorkspaceId);
    const loadPromise =
      existingInflight ??
      p1_workspacesTools
        .workspaces(
          {
            action: 'get_resources',
            workspaceId: normalizedWorkspaceId,
          },
          `UI: Load workspace resources ${normalizedWorkspaceId}`
        )
        .then(result => {
          const response = (result.data ?? null) as ReferenceResourcesResponse | null;
          if (!result.success || !response?.success) {
            return EMPTY_RESOURCES;
          }
          return normalizeResources(response.resources);
        })
        .catch(error => {
          console.warn('[useWorkspaceReferenceResources] Failed to load resources:', error);
          return EMPTY_RESOURCES;
        })
        .finally(() => {
          workspaceResourcesInflight.delete(normalizedWorkspaceId);
        });

    if (!existingInflight) {
      workspaceResourcesInflight.set(normalizedWorkspaceId, loadPromise);
    }

    void loadPromise.then(nextResources => {
      workspaceResourcesCache.set(normalizedWorkspaceId, nextResources);
      if (!cancelled) {
        setResources(nextResources);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [normalizedWorkspaceId]);

  return resources;
};
