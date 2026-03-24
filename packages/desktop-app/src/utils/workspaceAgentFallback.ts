import type { AglitWorkspace } from '@/components/aglit/aglitWorkspaceModel';
import type { WorkspaceReferenceResource } from '@/hooks/useWorkspaceReferenceResources';
import type { Agent } from '@/stores/agentStore';

const trimValue = (value: string | undefined): string => value?.trim() ?? '';

const toManagedSourceUrl = (
  workspace: AglitWorkspace,
  resource: WorkspaceReferenceResource
): string => {
  const params = new URLSearchParams();
  const workspaceId = trimValue(workspace.workspaceId || workspace.id);
  const slug = trimValue(workspace.slug);
  const companyId = trimValue(workspace.companyId);
  const organizationId = trimValue(workspace.organizationId);
  const teamId = trimValue(workspace.teamId);
  const companyName = trimValue(workspace.companyName);
  const organizationName = trimValue(workspace.organizationName);
  const teamName = trimValue(workspace.teamName);
  const companyLogoUrl = trimValue(workspace.companyLogoUrl);
  if (workspaceId) params.set('workspaceId', workspaceId);
  if (slug) params.set('slug', slug);
  params.set('resourceType', 'agent');
  params.set('originalId', resource.originalId);
  params.set('resourceId', resource.id);
  if (companyId) params.set('companyId', companyId);
  if (organizationId) params.set('organizationId', organizationId);
  if (teamId) params.set('teamId', teamId);
  if (companyName) params.set('companyName', companyName);
  if (organizationName) params.set('organizationName', organizationName);
  if (teamName) params.set('teamName', teamName);
  if (companyLogoUrl) params.set('companyLogoUrl', companyLogoUrl);
  return `aglit-ai://aglits?${params.toString()}`;
};

export const buildFallbackWorkspaceAgent = (
  workspace: AglitWorkspace,
  resource: WorkspaceReferenceResource
): Agent => {
  const sourceUrl = toManagedSourceUrl(workspace, resource);
  return {
    id: resource.id,
    name: resource.name,
    shortDescription: resource.description,
    description: resource.description,
    toolIds: [],
    toolIdToAgentSpecificToolContext: {},
    examplePhrases: [],
    introductionPhrases: [],
    fillerPhrases: [],
    wakeWords: [],
    assets: [],
    avatarEmotions: [],
    avatarActions: [],
    categories: ['Managed'],
    tags: ['managed', 'aglit'],
    hidden: false,
    disabled: false,
    importSource: {
      agentId: resource.originalId,
      externalAgentId: resource.originalId,
      sourceUrl,
    },
    managedSource: {
      workspaceId: trimValue(workspace.workspaceId || workspace.id),
      slug: trimValue(workspace.slug),
      resourceType: 'agent',
      originalId: resource.originalId,
      resourceId: resource.id,
      companyId: trimValue(workspace.companyId),
      organizationId: trimValue(workspace.organizationId),
      teamId: trimValue(workspace.teamId),
      companyName: trimValue(workspace.companyName),
      organizationName: trimValue(workspace.organizationName),
      teamName: trimValue(workspace.teamName),
      companyLogoUrl: trimValue(workspace.companyLogoUrl),
      sourceUrl,
    },
  } as Agent;
};
