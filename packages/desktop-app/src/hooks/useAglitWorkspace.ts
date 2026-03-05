import { typedApi } from '@/api/desktop-api';
import { useAglitAccessStore } from '@/stores/aglitAccessStore';
import { DEFAULT_AGLIT_WORKSPACE_ID, useSelectedAglitStore } from '@/stores/selectedAglitStore';
import { useAgentStore } from '@/stores/agentStore';
import {
  buildAglitWorkspaces,
  type AglitReferenceSummary,
  type AglitWorkspace,
} from '@/utils/aglitWorkspace';

import { useEffect, useMemo, useState } from 'react';

import { ROOT_AGENT_ID } from '../components/chat/dialog/types';

type AglitReferencesResponse = {
  success: boolean;
  references?: AglitReferenceSummary[];
};

export function useAglitWorkspace(options?: { forcedReferenceId?: string | null }) {
  const agents = useAgentStore(state => state.agents);
  const activeAccess = useAglitAccessStore(state => state.activeAccess);
  const selectedAglitId = useSelectedAglitStore(state => state.selectedAglitId);
  const setSelectedAglitId = useSelectedAglitStore(state => state.setSelectedAglitId);
  const [references, setReferences] = useState<AglitReferenceSummary[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;

    const loadReferences = async () => {
      setLoading(true);
      try {
        const response = await typedApi.call<AglitReferencesResponse>({
          method: 'GET',
          path: '/system/package-resources/references',
        });
        const normalized = Array.isArray(response?.references)
          ? response.references
              .map(reference => ({
                ...reference,
                id: typeof reference.id === 'string' ? reference.id.trim() : '',
                slug: typeof reference.slug === 'string' ? reference.slug.trim() : '',
                displayName:
                  typeof reference.displayName === 'string' &&
                  reference.displayName.trim().length > 0
                    ? reference.displayName.trim()
                    : undefined,
                companyName:
                  typeof reference.companyName === 'string' &&
                  reference.companyName.trim().length > 0
                    ? reference.companyName.trim()
                    : undefined,
                companyLogoUrl:
                  typeof reference.companyLogoUrl === 'string' &&
                  reference.companyLogoUrl.trim().length > 0
                    ? reference.companyLogoUrl.trim()
                    : undefined,
                primaryAssistantAgentId:
                  typeof reference.primaryAssistantAgentId === 'string' &&
                  reference.primaryAssistantAgentId.trim().length > 0
                    ? reference.primaryAssistantAgentId.trim()
                    : undefined,
                primaryAssistantName:
                  typeof reference.primaryAssistantName === 'string' &&
                  reference.primaryAssistantName.trim().length > 0
                    ? reference.primaryAssistantName.trim()
                    : undefined,
                primaryAssistantShortDescription:
                  typeof reference.primaryAssistantShortDescription === 'string' &&
                  reference.primaryAssistantShortDescription.trim().length > 0
                    ? reference.primaryAssistantShortDescription.trim()
                    : undefined,
              }))
              .filter(reference => reference.id.length > 0 && reference.slug.length > 0)
          : [];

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
  }, [forcedReferenceId, selectedAglitId, workspaces]);

  useEffect(() => {
    if (forcedReferenceId) {
      return;
    }
    if (workspaces.some(workspace => workspace.id === selectedAglitId)) {
      return;
    }
    setSelectedAglitId(DEFAULT_AGLIT_WORKSPACE_ID);
  }, [forcedReferenceId, selectedAglitId, setSelectedAglitId, workspaces]);

  return {
    loading,
    references,
    workspaces,
    selectedWorkspace,
    setSelectedWorkspaceId: setSelectedAglitId,
  };
}
