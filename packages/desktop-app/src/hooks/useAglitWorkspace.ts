import { typedApi } from '@/api/desktop-api';
import {
  buildAglitWorkspaces,
  getPreferredInitialAglitWorkspaceId,
  type AglitReferenceSummary,
  type AglitWorkspace,
} from '@/components/aglit/aglitWorkspaceModel';
import { getDesktopDirectUrl, getRemoteUserAuthHeaders } from '@/config/api';
import { useAglitAccessStore } from '@/stores/aglitAccessStore';
import { DEFAULT_AGLIT_WORKSPACE_ID, useSelectedAglitStore } from '@/stores/selectedAglitStore';
import { useAgentStore } from '@/stores/agentStore';

import { useEffect, useMemo, useState } from 'react';

import { ROOT_AGENT_ID } from '../components/chat/dialog/types';

type AglitReferencesResponse = {
  success: boolean;
  references?: AglitReferenceSummary[];
};

const toTrimmedString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const normalizeReferences = (references: unknown): AglitReferenceSummary[] => {
  if (!Array.isArray(references)) {
    return [];
  }

  const normalized: AglitReferenceSummary[] = [];
  for (const reference of references) {
    if (!reference || typeof reference !== 'object') {
      continue;
    }

    const value = reference as AglitReferenceSummary;
    const scopeType =
      value.scopeType === 'company' ||
      value.scopeType === 'organization' ||
      value.scopeType === 'team'
        ? value.scopeType
        : undefined;
    const scopeId = toTrimmedString(value.scopeId);
    const normalizedReference: AglitReferenceSummary = {
      ...value,
      id: typeof value.id === 'string' ? value.id.trim() : '',
      slug: typeof value.slug === 'string' ? value.slug.trim() : '',
      scopeType,
      scopeId,
      displayName: toTrimmedString(value.displayName),
      companyId:
        toTrimmedString(value.companyId) || (scopeType === 'company' ? scopeId : undefined),
      organizationId:
        toTrimmedString(value.organizationId) ||
        (scopeType === 'organization' ? scopeId : undefined),
      teamId: toTrimmedString(value.teamId) || (scopeType === 'team' ? scopeId : undefined),
      companyName: toTrimmedString(value.companyName) || toTrimmedString(value.displayName),
      organizationName: toTrimmedString(value.organizationName),
      teamName: toTrimmedString(value.teamName),
      companyLogoUrl: toTrimmedString(value.companyLogoUrl),
      primaryAssistantAgentId: toTrimmedString(value.primaryAssistantAgentId),
      primaryAssistantName: toTrimmedString(value.primaryAssistantName),
      primaryAssistantShortDescription: toTrimmedString(value.primaryAssistantShortDescription),
    };

    if (normalizedReference.id.length === 0 || normalizedReference.slug.length === 0) {
      continue;
    }
    normalized.push(normalizedReference);
  }

  return normalized;
};

const shouldUseDirectRemoteReferenceFetch = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  const chatMode = (window as any).__CHAT_MODE__;
  if (chatMode === 'public') {
    return false;
  }
  if (chatMode === 'user' || chatMode === 'two-factor') {
    return true;
  }

  const remoteApiBasePath = (window as any).__REMOTE_CHAT_API_BASE_PATH__;
  if (typeof remoteApiBasePath === 'string' && remoteApiBasePath.trim().length > 0) {
    return true;
  }

  const remoteBasePath = (window as any).__REMOTE_CHAT_BASE_PATH__;
  if (typeof remoteBasePath === 'string' && remoteBasePath.trim().length > 0) {
    return true;
  }

  return window.location.pathname.includes('/remote-access/');
};

const loadDirectRemoteReferences = async (): Promise<AglitReferenceSummary[] | null> => {
  if (!shouldUseDirectRemoteReferenceFetch()) {
    return null;
  }

  const candidateBases = Array.from(
    new Set([getDesktopDirectUrl(), window.location.origin].filter(Boolean) as string[])
  );
  if (candidateBases.length === 0) {
    return null;
  }

  for (const baseUrl of candidateBases) {
    try {
      const response = await fetch(
        `${baseUrl.replace(/\/$/, '')}/system/package-resources/references`,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            ...getRemoteUserAuthHeaders(),
          },
          credentials: 'include',
        }
      );

      if (!response.ok) {
        continue;
      }

      const payload = (await response.json().catch(() => null)) as AglitReferencesResponse | null;
      return normalizeReferences(payload?.references);
    } catch {
      continue;
    }
  }

  return null;
};

export function useAglitWorkspace(options?: { forcedReferenceId?: string | null }) {
  const agents = useAgentStore(state => state.agents);
  const activeAccess = useAglitAccessStore(state => state.activeAccess);
  const selectedAglitId = useSelectedAglitStore(state => state.selectedAglitId);
  const hasPersistedSelectedAglitId = useSelectedAglitStore(
    state => state.hasPersistedSelectedAglitId
  );
  const setSelectedAglitId = useSelectedAglitStore(state => state.setSelectedAglitId);
  const [references, setReferences] = useState<AglitReferenceSummary[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;

    const loadReferences = async () => {
      setLoading(true);
      try {
        const remoteReferences = await loadDirectRemoteReferences();
        const normalized =
          remoteReferences ??
          normalizeReferences(
            (
              await typedApi.call<AglitReferencesResponse>({
                method: 'GET',
                path: '/system/package-resources/references',
              })
            )?.references
          );

        if (!cancelled) {
          const dedupedById = new Map<string, AglitReferenceSummary>();
          for (const reference of normalized) {
            if (!dedupedById.has(reference.id)) {
              dedupedById.set(reference.id, reference);
            }
          }
          setReferences(Array.from(dedupedById.values()));
        }
      } catch {
        if (!cancelled) {
          setReferences([]);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void loadReferences();

    return () => {
      cancelled = true;
    };
  }, []);

  const rootAgent = useMemo(
    () => agents.find(agent => agent.id === ROOT_AGENT_ID) ?? null,
    [agents]
  );

  const workspaces = useMemo(
    () => buildAglitWorkspaces(references, agents, rootAgent, { activeAccess }),
    [activeAccess, agents, references, rootAgent]
  );

  const forcedReferenceId = options?.forcedReferenceId?.trim() || null;
  const canShowWorkspaceSelector = useMemo(() => {
    if (forcedReferenceId) {
      return workspaces.filter(workspace => workspace.kind === 'reference').length > 1;
    }
    return workspaces.length > 1;
  }, [forcedReferenceId, workspaces]);
  const preferredWorkspaceId = useMemo(
    () => getPreferredInitialAglitWorkspaceId(workspaces),
    [workspaces]
  );

  const selectedWorkspace = useMemo<AglitWorkspace>(() => {
    if (forcedReferenceId) {
      return (
        workspaces.find(
          workspace => workspace.kind === 'reference' && workspace.referenceId === forcedReferenceId
        ) || workspaces[0]
      );
    }
    return (
      workspaces.find(workspace => workspace.id === selectedAglitId) ||
      workspaces.find(workspace => workspace.id === preferredWorkspaceId) ||
      workspaces[0] || {
        id: DEFAULT_AGLIT_WORKSPACE_ID,
        kind: 'default',
        label: 'Default',
        primaryAssistantAgentId: ROOT_AGENT_ID,
        primaryAssistantName: 'Lucas',
        primaryAssistantShortDescription:
          'Your desktop AI assistant for work across apps, files, and the web.',
      }
    );
  }, [forcedReferenceId, preferredWorkspaceId, selectedAglitId, workspaces]);

  useEffect(() => {
    if (forcedReferenceId) {
      return;
    }
    const hasSelectedWorkspace = workspaces.some(workspace => workspace.id === selectedAglitId);
    if (!hasSelectedWorkspace) {
      setSelectedAglitId(preferredWorkspaceId);
      return;
    }

    if (
      !hasPersistedSelectedAglitId &&
      selectedAglitId === DEFAULT_AGLIT_WORKSPACE_ID &&
      preferredWorkspaceId !== DEFAULT_AGLIT_WORKSPACE_ID
    ) {
      setSelectedAglitId(preferredWorkspaceId);
    }
  }, [
    forcedReferenceId,
    hasPersistedSelectedAglitId,
    preferredWorkspaceId,
    selectedAglitId,
    setSelectedAglitId,
    workspaces,
  ]);

  return {
    canShowWorkspaceSelector,
    loading,
    references,
    workspaces,
    selectedWorkspace,
    setSelectedWorkspaceId: setSelectedAglitId,
  };
}
