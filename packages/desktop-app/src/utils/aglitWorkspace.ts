import { ROOT_AGENT_ID } from '@/components/chat/dialog/types';
import type { ActiveAglitAccess } from '@/stores/aglitAccessStore';
import type { Agent } from '@/stores/agentStore';
import { DEFAULT_AGLIT_WORKSPACE_ID } from '@/stores/selectedAglitStore';

export type ManagedSource = {
  referenceId?: string;
  slug?: string;
  resourceType?: 'agent' | 'task' | 'skill' | 'custom_tool';
  resourceId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  sourceUrl?: string;
};

export type AglitReferenceSummary = {
  id: string;
  slug: string;
  displayName?: string;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  primaryAssistantAgentId?: string;
  primaryAssistantName?: string;
  primaryAssistantShortDescription?: string;
};

export type AglitWorkspace = {
  id: string;
  kind: 'default' | 'reference';
  label: string;
  referenceId?: string;
  slug?: string;
  companyLogoUrl?: string;
  primaryAssistantAgentId: string;
  primaryAssistantName: string;
  primaryAssistantShortDescription: string;
};

const DEFAULT_ASSISTANT_DESCRIPTION =
  'Your desktop AI assistant for work across apps, files, and the web.';

const parsePackageSlug = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  const match = trimmed.match(/^package:@aglit-ai\/([a-z0-9-_.]+)$/i);
  return match?.[1]?.toLowerCase() ?? null;
};

const firstNonEmptyString = (...values: Array<string | null | undefined>): string | undefined => {
  for (const value of values) {
    if (typeof value !== 'string') {
      continue;
    }
    const normalized = value.trim();
    if (normalized.length > 0) {
      return normalized;
    }
  }
  return undefined;
};

const buildReferencesBySlug = (
  references: readonly AglitReferenceSummary[]
): Map<string, AglitReferenceSummary> => {
  const bySlug = new Map<string, AglitReferenceSummary>();
  for (const reference of references) {
    const slug = reference.slug?.trim().toLowerCase();
    if (!slug || bySlug.has(slug)) {
      continue;
    }
    bySlug.set(slug, reference);
  }
  return bySlug;
};

export const resolveManagedAgentSource = (
  agent: Agent,
  options?: {
    activeAccess?: ActiveAglitAccess | null;
    referencesBySlug?: Map<string, AglitReferenceSummary>;
  }
): ManagedSource | null => {
  const managedSourceRaw = (agent as { managedSource?: unknown }).managedSource;
  const importSourceRaw = (agent as { importSource?: unknown }).importSource;
  const managedSource =
    managedSourceRaw && typeof managedSourceRaw === 'object'
      ? (managedSourceRaw as Record<string, unknown>)
      : null;
  const importSource =
    importSourceRaw && typeof importSourceRaw === 'object'
      ? (importSourceRaw as Record<string, unknown>)
      : null;
  const sourceUrl =
    (typeof managedSource?.sourceUrl === 'string' && managedSource.sourceUrl.trim()) ||
    (typeof importSource?.sourceUrl === 'string' && importSource.sourceUrl.trim()) ||
    undefined;
  const referenceId =
    (typeof managedSource?.referenceId === 'string' && managedSource.referenceId.trim()) ||
    undefined;
  const resourceId =
    (typeof managedSource?.resourceId === 'string' && managedSource.resourceId.trim()) || undefined;
  const resourceTypeRaw =
    typeof managedSource?.resourceType === 'string' ? managedSource.resourceType.trim() : '';
  const resourceType =
    resourceTypeRaw === 'agent' ||
    resourceTypeRaw === 'task' ||
    resourceTypeRaw === 'skill' ||
    resourceTypeRaw === 'custom_tool'
      ? resourceTypeRaw
      : 'agent';

  if (referenceId || sourceUrl?.startsWith('aglit-ai://aglits')) {
    return {
      referenceId,
      slug:
        (typeof managedSource?.slug === 'string' && managedSource.slug.trim()) ||
        parsePackageSlug(sourceUrl) ||
        undefined,
      resourceType,
      resourceId,
      companyId:
        (typeof managedSource?.companyId === 'string' && managedSource.companyId.trim()) ||
        undefined,
      organizationId:
        (typeof managedSource?.organizationId === 'string' &&
          managedSource.organizationId.trim()) ||
        undefined,
      teamId:
        (typeof managedSource?.teamId === 'string' && managedSource.teamId.trim()) || undefined,
      companyName:
        (typeof managedSource?.companyName === 'string' && managedSource.companyName.trim()) ||
        undefined,
      organizationName:
        (typeof managedSource?.organizationName === 'string' &&
          managedSource.organizationName.trim()) ||
        undefined,
      teamName:
        (typeof managedSource?.teamName === 'string' && managedSource.teamName.trim()) || undefined,
      companyLogoUrl:
        (typeof managedSource?.companyLogoUrl === 'string' &&
          managedSource.companyLogoUrl.trim()) ||
        undefined,
      sourceUrl,
    };
  }

  const packageSlug = parsePackageSlug(importSource?.sourceUrl);
  if (!packageSlug) {
    return null;
  }

  const matchedReference =
    options?.referencesBySlug?.get(packageSlug) ||
    (options?.activeAccess?.slug?.trim().toLowerCase() === packageSlug
      ? {
          id: options.activeAccess.referenceId,
          slug: options.activeAccess.slug,
          companyId: options.activeAccess.companyId,
          organizationId: options.activeAccess.organizationId,
          teamId: options.activeAccess.teamId,
          companyName: options.activeAccess.companyName,
          organizationName: options.activeAccess.organizationName,
          teamName: options.activeAccess.teamName,
          companyLogoUrl: options.activeAccess.companyLogoUrl,
        }
      : null);

  if (!matchedReference) {
    return null;
  }

  return {
    referenceId: matchedReference.id,
    slug: matchedReference.slug,
    resourceType: 'agent',
    resourceId: agent.id,
    companyId: matchedReference.companyId,
    organizationId: matchedReference.organizationId,
    teamId: matchedReference.teamId,
    companyName: matchedReference.companyName,
    organizationName: matchedReference.organizationName,
    teamName: matchedReference.teamName,
    companyLogoUrl: matchedReference.companyLogoUrl,
    sourceUrl: typeof importSource?.sourceUrl === 'string' ? importSource.sourceUrl : undefined,
  };
};

export const resolveManagedTaskSource = (task: unknown): ManagedSource | null => {
  if (!task || typeof task !== 'object') {
    return null;
  }
  const taskRecord = task as Record<string, unknown>;
  const source =
    taskRecord.managedSource && typeof taskRecord.managedSource === 'object'
      ? (taskRecord.managedSource as Record<string, unknown>)
      : null;
  const managedSourceUrl =
    typeof taskRecord.managedSourceUrl === 'string' && taskRecord.managedSourceUrl.trim().length > 0
      ? taskRecord.managedSourceUrl.trim()
      : undefined;

  if (!source && !managedSourceUrl) {
    return null;
  }

  const referenceId =
    typeof source?.referenceId === 'string' && source.referenceId.trim().length > 0
      ? source.referenceId.trim()
      : undefined;

  return {
    referenceId,
    slug:
      (typeof source?.slug === 'string' && source.slug.trim()) ||
      parsePackageSlug(managedSourceUrl) ||
      undefined,
    resourceType: 'task',
    resourceId:
      typeof source?.resourceId === 'string' && source.resourceId.trim().length > 0
        ? source.resourceId.trim()
        : undefined,
    companyId:
      typeof source?.companyId === 'string' && source.companyId.trim().length > 0
        ? source.companyId.trim()
        : undefined,
    organizationId:
      typeof source?.organizationId === 'string' && source.organizationId.trim().length > 0
        ? source.organizationId.trim()
        : undefined,
    teamId:
      typeof source?.teamId === 'string' && source.teamId.trim().length > 0
        ? source.teamId.trim()
        : undefined,
    companyName:
      typeof source?.companyName === 'string' && source.companyName.trim().length > 0
        ? source.companyName.trim()
        : undefined,
    organizationName:
      typeof source?.organizationName === 'string' && source.organizationName.trim().length > 0
        ? source.organizationName.trim()
        : undefined,
    teamName:
      typeof source?.teamName === 'string' && source.teamName.trim().length > 0
        ? source.teamName.trim()
        : undefined,
    companyLogoUrl:
      typeof source?.companyLogoUrl === 'string' && source.companyLogoUrl.trim().length > 0
        ? source.companyLogoUrl.trim()
        : undefined,
    sourceUrl: managedSourceUrl,
  };
};

export const isWorkspaceDefault = (workspace: Pick<AglitWorkspace, 'kind'>): boolean =>
  workspace.kind === 'default';

export const matchesWorkspace = (
  source: ManagedSource | null | undefined,
  workspace: AglitWorkspace
): boolean => {
  if (!source) {
    return workspace.kind === 'default';
  }
  if (workspace.kind === 'default') {
    return false;
  }
  const sourceReferenceId = source.referenceId?.trim().toLowerCase();
  const workspaceReferenceId = workspace.referenceId?.trim().toLowerCase();
  return Boolean(
    sourceReferenceId && workspaceReferenceId && sourceReferenceId === workspaceReferenceId
  );
};

export const createDefaultWorkspace = (rootAgent: Agent | null): AglitWorkspace => {
  const primaryAssistantName = rootAgent?.name?.trim() || 'Lucas';
  const primaryAssistantShortDescription =
    rootAgent?.shortDescription?.trim() ||
    rootAgent?.description?.trim() ||
    DEFAULT_ASSISTANT_DESCRIPTION;

  return {
    id: DEFAULT_AGLIT_WORKSPACE_ID,
    kind: 'default',
    label: 'Default',
    primaryAssistantAgentId: rootAgent?.id || ROOT_AGENT_ID,
    primaryAssistantName,
    primaryAssistantShortDescription,
  };
};

const resolvePrimaryAssistant = (
  reference: AglitReferenceSummary,
  agents: readonly Agent[],
  rootAgent: Agent | null,
  options?: {
    activeAccess?: ActiveAglitAccess | null;
    referencesBySlug?: Map<string, AglitReferenceSummary>;
  }
): Pick<
  AglitWorkspace,
  'primaryAssistantAgentId' | 'primaryAssistantName' | 'primaryAssistantShortDescription'
> => {
  const explicitAgentId = reference.primaryAssistantAgentId?.trim();
  const scopedAgents = agents.filter(agent =>
    matchesWorkspace(resolveManagedAgentSource(agent, options), {
      id: reference.id,
      kind: 'reference',
      label: reference.displayName?.trim() || reference.companyName?.trim() || reference.slug,
      referenceId: reference.id,
      slug: reference.slug,
      primaryAssistantAgentId: ROOT_AGENT_ID,
      primaryAssistantName: 'Lucas',
      primaryAssistantShortDescription: DEFAULT_ASSISTANT_DESCRIPTION,
    })
  );

  const assistantAgent =
    (explicitAgentId
      ? scopedAgents.find(agent => agent.id === explicitAgentId) ||
        agents.find(agent => agent.id === explicitAgentId)
      : null) ||
    scopedAgents.find(agent => !agent.hidden && !agent.disabled) ||
    scopedAgents[0] ||
    rootAgent;

  return {
    primaryAssistantAgentId:
      assistantAgent?.id || explicitAgentId || rootAgent?.id || ROOT_AGENT_ID,
    primaryAssistantName:
      firstNonEmptyString(
        assistantAgent?.name,
        reference.primaryAssistantName,
        rootAgent?.name,
        'Lucas'
      ) || 'Lucas',
    primaryAssistantShortDescription:
      firstNonEmptyString(
        assistantAgent?.shortDescription,
        assistantAgent?.description,
        reference.primaryAssistantShortDescription,
        rootAgent?.shortDescription,
        rootAgent?.description,
        DEFAULT_ASSISTANT_DESCRIPTION
      ) || DEFAULT_ASSISTANT_DESCRIPTION,
  };
};

export const createReferenceWorkspaces = (
  references: readonly AglitReferenceSummary[],
  agents: readonly Agent[],
  rootAgent: Agent | null,
  options?: {
    activeAccess?: ActiveAglitAccess | null;
  }
): AglitWorkspace[] => {
  const referencesBySlug = buildReferencesBySlug(references);
  return references
    .filter(reference => reference.id.trim().length > 0 && reference.slug.trim().length > 0)
    .map(reference => {
      const assistant = resolvePrimaryAssistant(reference, agents, rootAgent, {
        activeAccess: options?.activeAccess,
        referencesBySlug,
      });
      return {
        id: reference.id,
        kind: 'reference' as const,
        label:
          firstNonEmptyString(reference.displayName, reference.companyName, reference.slug) ||
          reference.slug,
        referenceId: reference.id,
        slug: reference.slug,
        companyLogoUrl: reference.companyLogoUrl,
        ...assistant,
      };
    })
    .sort((left, right) => left.label.localeCompare(right.label));
};

export const buildAglitWorkspaces = (
  references: readonly AglitReferenceSummary[],
  agents: readonly Agent[],
  rootAgent: Agent | null,
  options?: {
    activeAccess?: ActiveAglitAccess | null;
  }
): AglitWorkspace[] => [
  createDefaultWorkspace(rootAgent),
  ...createReferenceWorkspaces(references, agents, rootAgent, options),
];

export const createReferencesBySlug = buildReferencesBySlug;
