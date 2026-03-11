import { ROOT_AGENT_ID } from '@/components/chat/dialog/types';
import type { ActiveAglitAccess } from '@/stores/aglitAccessStore';
import type { Agent } from '@/stores/agentStore';
import { DEFAULT_AGLIT_WORKSPACE_ID } from '@/stores/selectedAglitStore';
import { matchesWorkspace, resolveManagedAgentSource } from '@/utils/aglitWorkspace';

export type AglitWebsiteBrandingBackground = {
  path: string;
  sourceUrl?: string;
};

export type AglitWebsiteBrandingFont = {
  family: string;
  weight?: string;
  style?: string;
  path: string;
  sourceUrl?: string;
};

export type AglitWebsiteBranding = {
  capturedAt?: string;
  sourcePageUrl?: string;
  background?: AglitWebsiteBrandingBackground;
  fonts?: AglitWebsiteBrandingFont[];
};

export type AglitReferenceSummary = {
  id: string;
  slug: string;
  displayName?: string;
  packageName?: string;
  repositoryUrl?: string;
  clonePath?: string;
  origin?: 'local' | 'server';
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  websiteBranding?: AglitWebsiteBranding;
  primaryAssistantAgentId?: string;
  primaryAssistantName?: string;
  primaryAssistantShortDescription?: string;
  primaryAssistantExamplePhrases?: string[];
};

export type AglitWorkspace = {
  id: string;
  kind: 'default' | 'reference';
  label: string;
  referenceId?: string;
  slug?: string;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  websiteBranding?: AglitWebsiteBranding;
  primaryAssistantAgentId: string;
  primaryAssistantName: string;
  primaryAssistantShortDescription: string;
  primaryAssistantExamplePhrases: string[];
};

type PreferredWorkspaceScope = {
  referenceId?: string | null;
  companyId?: string | null;
  organizationId?: string | null;
  teamId?: string | null;
};

const DEFAULT_ASSISTANT_DESCRIPTION =
  'Your desktop AI assistant for work across apps, files, and the web.';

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

const TRAILING_PARENTHETICAL_SUFFIX_REGEX = /^(.*?)(?:\s*\(([^()]+)\))\s*$/;

const toComparisonToken = (value: string | null | undefined): string =>
  (value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const shouldStripReferenceAssistantSuffix = (
  suffix: string,
  reference: Pick<
    AglitReferenceSummary,
    | 'companyName'
    | 'companyId'
    | 'organizationName'
    | 'organizationId'
    | 'teamName'
    | 'teamId'
    | 'displayName'
    | 'slug'
  >
): boolean => {
  const normalizedSuffix = toComparisonToken(suffix);
  if (!normalizedSuffix) {
    return false;
  }

  const candidates = [
    reference.companyName,
    reference.companyId,
    reference.organizationName,
    reference.organizationId,
    reference.teamName,
    reference.teamId,
    reference.displayName,
    reference.slug,
  ]
    .map(toComparisonToken)
    .filter(Boolean);

  for (const candidate of candidates) {
    if (candidate === normalizedSuffix) {
      return true;
    }
    if (candidate.length >= 3 && normalizedSuffix.includes(candidate)) {
      return true;
    }
    if (normalizedSuffix.length >= 3 && candidate.includes(normalizedSuffix)) {
      return true;
    }
  }

  return false;
};

const stripReferenceAssistantCompanySuffix = (
  assistantName: string,
  reference: Pick<
    AglitReferenceSummary,
    | 'companyName'
    | 'companyId'
    | 'organizationName'
    | 'organizationId'
    | 'teamName'
    | 'teamId'
    | 'displayName'
    | 'slug'
  >
): string => {
  const match = assistantName.match(TRAILING_PARENTHETICAL_SUFFIX_REGEX);
  if (!match) {
    return assistantName.trim();
  }

  const baseName = match[1]?.trim();
  const suffix = match[2]?.trim();
  if (!baseName || !suffix) {
    return assistantName.trim();
  }

  return shouldStripReferenceAssistantSuffix(suffix, reference) ? baseName : assistantName.trim();
};

const isDefaultScopePlaceholder = (value: string | undefined): boolean => {
  const normalized = value?.trim().toLowerCase() || '';
  return (
    normalized === 'default' ||
    normalized === 'default team' ||
    normalized === 'default org' ||
    normalized === 'default organization' ||
    normalized === 'default-team' ||
    normalized === 'default-org' ||
    normalized === 'default-organization'
  );
};

const toMeaningfulScopeValue = (
  ...values: Array<string | null | undefined>
): string | undefined => {
  for (const value of values) {
    const normalized = firstNonEmptyString(value);
    if (normalized && !isDefaultScopePlaceholder(normalized)) {
      return normalized;
    }
  }
  return undefined;
};

const buildWorkspaceHierarchyLabel = (reference: {
  companyName?: string;
  companyId?: string;
  organizationName?: string;
  organizationId?: string;
  teamName?: string;
  teamId?: string;
  displayName?: string;
  slug?: string;
}): string => {
  const parts = [
    toMeaningfulScopeValue(reference.companyName, reference.companyId),
    toMeaningfulScopeValue(reference.organizationName, reference.organizationId),
    toMeaningfulScopeValue(reference.teamName, reference.teamId),
  ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0);

  if (parts.length > 0) {
    return parts.join(' > ');
  }

  return (
    firstNonEmptyString(reference.displayName, reference.slug) ||
    reference.slug ||
    reference.displayName ||
    'Aglit'
  );
};

const normalizeAssistantExamplePhrases = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map(entry => {
      if (typeof entry === 'string') {
        return entry.trim();
      }
      if (entry && typeof entry === 'object' && typeof entry.phrase === 'string') {
        return entry.phrase.trim();
      }
      return '';
    })
    .filter(Boolean);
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

export const createDefaultWorkspace = (rootAgent: Agent | null): AglitWorkspace => {
  const primaryAssistantName = rootAgent?.name?.trim() || 'Lucas';
  const primaryAssistantShortDescription =
    rootAgent?.shortDescription?.trim() ||
    rootAgent?.description?.trim() ||
    DEFAULT_ASSISTANT_DESCRIPTION;
  const primaryAssistantExamplePhrases = normalizeAssistantExamplePhrases(
    rootAgent?.examplePhrases
  );

  return {
    id: DEFAULT_AGLIT_WORKSPACE_ID,
    kind: 'default',
    label: 'User (Default)',
    primaryAssistantAgentId: rootAgent?.id || ROOT_AGENT_ID,
    primaryAssistantName,
    primaryAssistantShortDescription,
    primaryAssistantExamplePhrases,
  };
};

const getWorkspaceScopeRank = (scope: {
  scopeType?: 'company' | 'organization' | 'team';
  teamName?: string;
  teamId?: string;
  organizationName?: string;
  organizationId?: string;
}): number => {
  if (scope.teamName || scope.teamId || scope.scopeType === 'team') {
    return 0;
  }
  if (scope.organizationName || scope.organizationId || scope.scopeType === 'organization') {
    return 1;
  }
  return 2;
};

const matchesPrimaryAssistantAgentId = (
  expectedAgentId: string,
  agent: Agent,
  options?: {
    activeAccess?: ActiveAglitAccess | null;
    referencesBySlug?: Map<string, AglitReferenceSummary>;
  }
): boolean => {
  const normalizedExpected = expectedAgentId.trim().toLowerCase();
  if (!normalizedExpected) {
    return false;
  }

  const normalizedAgentId = agent.id?.trim().toLowerCase();
  if (normalizedAgentId === normalizedExpected) {
    return true;
  }

  const managedSource = resolveManagedAgentSource(agent, options);
  const normalizedOriginalId = managedSource?.originalId?.trim().toLowerCase();
  if (normalizedOriginalId === normalizedExpected) {
    return true;
  }

  return Boolean(
    normalizedAgentId &&
    normalizedAgentId.length > normalizedExpected.length + 1 &&
    normalizedAgentId.endsWith(`_${normalizedExpected}`)
  );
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
  | 'primaryAssistantAgentId'
  | 'primaryAssistantName'
  | 'primaryAssistantShortDescription'
  | 'primaryAssistantExamplePhrases'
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
      primaryAssistantExamplePhrases: [],
    })
  );

  const assistantAgent =
    (explicitAgentId
      ? scopedAgents.find(agent =>
          matchesPrimaryAssistantAgentId(explicitAgentId, agent, options)
        ) || agents.find(agent => matchesPrimaryAssistantAgentId(explicitAgentId, agent, options))
      : null) ||
    scopedAgents.find(agent => !agent.hidden && !agent.disabled) ||
    scopedAgents[0] ||
    rootAgent;
  const resolvedAssistantName =
    firstNonEmptyString(
      assistantAgent?.name,
      reference.primaryAssistantName,
      rootAgent?.name,
      'Lucas'
    ) || 'Lucas';

  return {
    primaryAssistantAgentId:
      assistantAgent?.id || explicitAgentId || rootAgent?.id || ROOT_AGENT_ID,
    primaryAssistantName: stripReferenceAssistantCompanySuffix(resolvedAssistantName, reference),
    primaryAssistantShortDescription:
      firstNonEmptyString(
        assistantAgent?.shortDescription,
        assistantAgent?.description,
        reference.primaryAssistantShortDescription,
        rootAgent?.shortDescription,
        rootAgent?.description,
        DEFAULT_ASSISTANT_DESCRIPTION
      ) || DEFAULT_ASSISTANT_DESCRIPTION,
    primaryAssistantExamplePhrases:
      reference.primaryAssistantExamplePhrases?.filter(phrase => phrase.trim().length > 0) ||
      normalizeAssistantExamplePhrases(assistantAgent?.examplePhrases),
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
        label: buildWorkspaceHierarchyLabel(reference),
        referenceId: reference.id,
        slug: reference.slug,
        scopeType: reference.scopeType,
        scopeId: reference.scopeId,
        companyId: reference.companyId,
        organizationId: reference.organizationId,
        teamId: reference.teamId,
        companyName: reference.companyName,
        organizationName: reference.organizationName,
        teamName: reference.teamName,
        companyLogoUrl: reference.companyLogoUrl,
        websiteBranding: reference.websiteBranding,
        ...assistant,
      };
    })
    .sort((left, right) => {
      const scopeRankDiff = getWorkspaceScopeRank(left) - getWorkspaceScopeRank(right);
      if (scopeRankDiff !== 0) {
        return scopeRankDiff;
      }

      const companyDiff = (left.companyName || left.companyId || '').localeCompare(
        right.companyName || right.companyId || ''
      );
      if (companyDiff !== 0) {
        return companyDiff;
      }

      const organizationDiff = (left.organizationName || left.organizationId || '').localeCompare(
        right.organizationName || right.organizationId || ''
      );
      if (organizationDiff !== 0) {
        return organizationDiff;
      }

      const teamDiff = (left.teamName || left.teamId || '').localeCompare(
        right.teamName || right.teamId || ''
      );
      if (teamDiff !== 0) {
        return teamDiff;
      }

      return left.label.localeCompare(right.label);
    });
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

export const getPreferredInitialAglitWorkspaceId = (
  workspaces: readonly AglitWorkspace[],
  preferredScope?: PreferredWorkspaceScope | null
): string => {
  const normalizedReferenceId = preferredScope?.referenceId?.trim().toLowerCase() || '';
  if (normalizedReferenceId) {
    const exactReferenceWorkspace = workspaces.find(
      workspace =>
        workspace.kind === 'reference' &&
        workspace.referenceId?.trim().toLowerCase() === normalizedReferenceId
    );
    if (exactReferenceWorkspace) {
      return exactReferenceWorkspace.id;
    }
  }

  const normalizedCompanyId = preferredScope?.companyId?.trim().toLowerCase() || '';
  const normalizedOrganizationId = preferredScope?.organizationId?.trim().toLowerCase() || '';
  const normalizedTeamId = preferredScope?.teamId?.trim().toLowerCase() || '';

  const matchingScopedWorkspace = workspaces.find(workspace => {
    if (workspace.kind !== 'reference') {
      return false;
    }
    if (!normalizedCompanyId) {
      return false;
    }
    const workspaceCompanyId = workspace.companyId?.trim().toLowerCase() || '';
    if (workspaceCompanyId !== normalizedCompanyId) {
      return false;
    }
    if (normalizedTeamId) {
      const workspaceTeamId = workspace.teamId?.trim().toLowerCase() || '';
      if (workspaceTeamId === normalizedTeamId) {
        return true;
      }
    }
    if (normalizedOrganizationId) {
      const workspaceOrganizationId = workspace.organizationId?.trim().toLowerCase() || '';
      if (workspaceOrganizationId === normalizedOrganizationId) {
        return true;
      }
    }
    return !workspace.organizationId && !workspace.teamId;
  });

  if (matchingScopedWorkspace) {
    return matchingScopedWorkspace.id;
  }

  const preferredTeamWorkspace = workspaces.find(
    workspace =>
      workspace.kind === 'reference' &&
      (workspace.teamName || workspace.teamId || workspace.scopeType === 'team')
  );

  return preferredTeamWorkspace?.id || workspaces[0]?.id || DEFAULT_AGLIT_WORKSPACE_ID;
};
