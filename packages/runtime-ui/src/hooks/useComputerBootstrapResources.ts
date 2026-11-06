import { useMemo } from 'react';
import { useWorkspaceAccessStore } from '@/stores/workspaceAccessStore';

export type ComputerBootstrapResource = {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  examplePhrases?: string[];
  readOnly: true;
  selected?: boolean;
};

export type ComputerBootstrapResources = {
  agents: ComputerBootstrapResource[];
  tasks: ComputerBootstrapResource[];
  customTools: ComputerBootstrapResource[];
  skills: ComputerBootstrapResource[];
  browserProfiles: ComputerBootstrapResource[];
  desktopAppProfiles: ComputerBootstrapResource[];
};

const EMPTY_RESOURCES: ComputerBootstrapResources = {
  agents: [],
  tasks: [],
  customTools: [],
  skills: [],
  browserProfiles: [],
  desktopAppProfiles: [],
};

const normalizeResourceList = (value: unknown): ComputerBootstrapResource[] => {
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
    .filter((entry): entry is ComputerBootstrapResource => entry !== null);
};

const normalizeResources = (
  resources?: Partial<ComputerBootstrapResources>
): ComputerBootstrapResources => ({
  agents: normalizeResourceList(resources?.agents),
  tasks: normalizeResourceList(resources?.tasks),
  customTools: normalizeResourceList(resources?.customTools),
  skills: normalizeResourceList(resources?.skills),
  browserProfiles: normalizeResourceList(resources?.browserProfiles),
  desktopAppProfiles: normalizeResourceList(resources?.desktopAppProfiles),
});

// Only resources supplied by the authenticated computer bootstrap are used.
export const useComputerBootstrapResources = (workspaceId: string | null | undefined) => {
  const activeAccess = useWorkspaceAccessStore(state => state.activeAccess);
  return useMemo(
    () => workspaceId && activeAccess?.workspaceId === workspaceId
      ? normalizeResources(activeAccess.bootstrapResources as Partial<ComputerBootstrapResources> | undefined)
      : EMPTY_RESOURCES,
    [workspaceId, activeAccess]
  );
};
