import { ROOT_AGENT_ID } from '@/components/chat/dialog/types';
import type { ActiveWorkspaceAccess } from '@/stores/workspaceAccessStore';
import type { Agent } from '@/stores/agentStore';
import { DEFAULT_WORKSPACE_ID } from '@/stores/selectedWorkspaceStore';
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
  brandColors?: {
    primary?: string;
    secondary?: string;
    accent?: string;
    textOnPrimary?: string;
  };
  background?: AglitWebsiteBrandingBackground;
  fonts?: AglitWebsiteBrandingFont[];
};

export type AglitWorkspaceDefaultStreamType =
  | 'desktop'
  | 'mobile-app'
  | 'web-app'
  | 'browser'
  | 'terminal'
  | 'terminal-log';
export type AglitWorkspaceDefaultStreamMode = 'thumbnail-warm' | 'tab-warm' | 'lazy';
export type AglitWorkspaceStreamLayout = 'focused' | 'side' | 'hidden';

export type AglitWorkspaceStartScript = {
  id: string;
  displayName: string;
  command?: string;
  macCommand?: string;
  windowsCommand?: string;
  linuxCommand?: string;
  cwd?: string;
  macCwd?: string;
  windowsCwd?: string;
  linuxCwd?: string;
  runPolicy?: 'once-per-session' | 'ensure-running' | 'manual';
  ptyId?: string;
  processId?: string;
  healthCheckUrl?: string;
  healthCheckCommand?: string;
  macHealthCheckCommand?: string;
  windowsHealthCheckCommand?: string;
  linuxHealthCheckCommand?: string;
  description?: string;
};

export type AglitWorkspaceStreamBase = {
  id: string;
  displayName: string;
  alias?: string;
  type: AglitWorkspaceDefaultStreamType;
  mode?: AglitWorkspaceDefaultStreamMode;
  layout?: AglitWorkspaceStreamLayout;
  target?: string;
  appId?: string;
  website?: string;
  url?: string;
  startScriptId?: string;
  runPolicy?: 'once-per-session' | 'ensure-running' | 'manual';
  ptyId?: string;
  processId?: string;
  sourceProcessId?: string;
  logPath?: string;
  description?: string;
};

export type AglitWorkspaceDefaultStream = AglitWorkspaceStreamBase & {
  mode: AglitWorkspaceDefaultStreamMode;
};

export type AglitWorkspaceStartStream = AglitWorkspaceStreamBase & {
  startScript?: AglitWorkspaceStartScript | string;
  healthCheckUrl?: string;
  healthCheckCommand?: string;
  macHealthCheckCommand?: string;
  windowsHealthCheckCommand?: string;
  linuxHealthCheckCommand?: string;
  heartbeatIntervalMs?: number;
};

export type AglitWorkspaceResourcePolicy = {
  maxConcurrentLiveStreams?: number;
  keepLastFrameThumbnails?: boolean;
  lazyStartMobileSimulator?: boolean;
  shutdownMobileSimulatorWhenIdle?: boolean;
  simulatorIdleTimeoutMs?: number;
};

export type AglitWorkspaceRuntimeConfig = {
  defaultFocusedStreamId?: string;
  startScripts?: AglitWorkspaceStartScript[];
  startStreams?: AglitWorkspaceStartStream[];
  defaultStreams?: AglitWorkspaceDefaultStream[];
  resourcePolicy?: AglitWorkspaceResourcePolicy;
};

export type AglitReferenceSummary = {
  id: string;
  workspaceId?: string;
  slug: string;
  displayName?: string;
  taskIdPrefix?: string;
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
  remoteAccessAllowedEmailPatterns?: string[];
  websiteBranding?: AglitWebsiteBranding;
  primaryAssistantAgentId?: string;
  primaryAssistantName?: string;
  primaryAssistantShortDescription?: string;
  primaryAssistantExamplePhrases?: string[];
  runtimeConfig?: AglitWorkspaceRuntimeConfig;
};

export type AglitWorkspace = {
  id: string;
  label: string;
  slug?: string;
  taskIdPrefix?: string;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  remoteAccessAllowedEmailPatterns?: string[];
  websiteBranding?: AglitWebsiteBranding;
  primaryAssistantAgentId: string;
  primaryAssistantName: string;
  primaryAssistantShortDescription: string;
  primaryAssistantExamplePhrases: string[];
  runtimeConfig?: AglitWorkspaceRuntimeConfig;
};

export const resolveReferenceWorkspaceId = (
  reference: Pick<AglitReferenceSummary, 'id' | 'workspaceId'>
): string => {
  const explicitWorkspaceId = reference.workspaceId?.trim();
  if (explicitWorkspaceId) {
    return explicitWorkspaceId;
  }
  return reference.id.trim();
};

export const resolveWorkspaceCanonicalId = (workspace: Pick<AglitWorkspace, 'id'>): string =>
  workspace.id;

export const resolveWorkspaceReferenceId = (
  workspace: Pick<AglitWorkspace, 'id'>
): string | undefined => (isDefaultWorkspace(workspace) ? undefined : workspace.id);

export const isDefaultWorkspace = (workspace: Pick<AglitWorkspace, 'id'>): boolean =>
  workspace.id === DEFAULT_WORKSPACE_ID;

type PreferredWorkspaceScope = {
  workspaceId?: string | null;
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

export const normalizeWorkspaceTaskIdPrefix = (
  value: string | null | undefined
): string | undefined => {
  const normalized =
    value
      ?.trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '') ?? '';
  return normalized.length > 0 ? normalized.slice(0, 8) : undefined;
};

export const deriveWorkspaceTaskIdPrefix = (
  workspace: Partial<
    Pick<
      AglitWorkspace,
      'taskIdPrefix' | 'label' | 'companyName' | 'organizationName' | 'teamName' | 'slug'
    >
  >
): string => {
  const configured = normalizeWorkspaceTaskIdPrefix(workspace.taskIdPrefix);
  if (configured) {
    return configured;
  }
  return (
    normalizeWorkspaceTaskIdPrefix(
      firstNonEmptyString(
        workspace.label,
        workspace.companyName,
        workspace.organizationName,
        workspace.teamName,
        workspace.slug
      )?.slice(0, 4)
    ) || 'TASK'
  );
};

export const normalizePrimaryAssistantAgentId = (
  value: string | null | undefined
): string | undefined => {
  const trimmed = value?.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed === ROOT_AGENT_ID) {
    return ROOT_AGENT_ID;
  }
  const scopedMatch = /^ws_[a-z0-9_]+-(.+)$/i.exec(trimmed);
  if (scopedMatch?.[1]) {
    return scopedMatch[1].trim() || undefined;
  }
  return trimmed;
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
    id: DEFAULT_WORKSPACE_ID,
    label: 'User',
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
    activeAccess?: ActiveWorkspaceAccess | null;
    referencesBySlug?: Map<string, AglitReferenceSummary>;
  }
): boolean => {
  const normalizedExpected = normalizePrimaryAssistantAgentId(expectedAgentId)?.toLowerCase();
  if (!normalizedExpected) {
    return false;
  }

  const normalizedAgentId = normalizePrimaryAssistantAgentId(agent.id)?.toLowerCase();
  if (normalizedAgentId === normalizedExpected) {
    return true;
  }

  const managedSource = resolveManagedAgentSource(agent, options);
  const normalizedResourceId = normalizePrimaryAssistantAgentId(
    managedSource?.resourceId
  )?.toLowerCase();
  if (normalizedResourceId === normalizedExpected) {
    return true;
  }
  return false;
};

const resolvePrimaryAssistant = (
  reference: AglitReferenceSummary,
  agents: readonly Agent[],
  rootAgent: Agent | null,
  options?: {
    activeAccess?: ActiveWorkspaceAccess | null;
    referencesBySlug?: Map<string, AglitReferenceSummary>;
  }
): Pick<
  AglitWorkspace,
  | 'primaryAssistantAgentId'
  | 'primaryAssistantName'
  | 'primaryAssistantShortDescription'
  | 'primaryAssistantExamplePhrases'
> => {
  const explicitAgentId = normalizePrimaryAssistantAgentId(reference.primaryAssistantAgentId);
  const scopedAgents = agents.filter(agent =>
    matchesWorkspace(resolveManagedAgentSource(agent, options), {
      id: resolveReferenceWorkspaceId(reference),
      label: reference.displayName?.trim() || reference.companyName?.trim() || reference.slug,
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
  const matchedExplicitAssistant =
    explicitAgentId && assistantAgent
      ? matchesPrimaryAssistantAgentId(explicitAgentId, assistantAgent, options)
      : false;
  const resolvedAssistantName =
    firstNonEmptyString(
      matchedExplicitAssistant ? assistantAgent?.name : undefined,
      reference.primaryAssistantName,
      assistantAgent?.name,
      rootAgent?.name,
      'Lucas'
    ) || 'Lucas';

  return {
    primaryAssistantAgentId:
      (matchedExplicitAssistant ? assistantAgent?.id : undefined) ||
      explicitAgentId ||
      assistantAgent?.id ||
      rootAgent?.id ||
      ROOT_AGENT_ID,
    primaryAssistantName: resolvedAssistantName,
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
    activeAccess?: ActiveWorkspaceAccess | null;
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
      const workspaceLabel =
        buildWorkspaceHierarchyLabel(reference) ||
        firstNonEmptyString(reference.displayName, reference.companyName, reference.slug) ||
        'Workspace';
      return {
        id: resolveReferenceWorkspaceId(reference),
        label: workspaceLabel,
        slug: reference.slug,
        taskIdPrefix:
          normalizeWorkspaceTaskIdPrefix(reference.taskIdPrefix) ||
          deriveWorkspaceTaskIdPrefix({
            label: workspaceLabel,
            companyName: reference.companyName,
            organizationName: reference.organizationName,
            teamName: reference.teamName,
            slug: reference.slug,
          }),
        scopeType: reference.scopeType,
        scopeId: reference.scopeId,
        companyId: reference.companyId,
        organizationId: reference.organizationId,
        teamId: reference.teamId,
        companyName: reference.companyName,
        organizationName: reference.organizationName,
        teamName: reference.teamName,
        companyLogoUrl: reference.companyLogoUrl,
        remoteAccessAllowedEmailPatterns: reference.remoteAccessAllowedEmailPatterns,
        websiteBranding: reference.websiteBranding,
        runtimeConfig: reference.runtimeConfig,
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
    activeAccess?: ActiveWorkspaceAccess | null;
  }
): AglitWorkspace[] => [
  createDefaultWorkspace(rootAgent),
  ...createReferenceWorkspaces(references, agents, rootAgent, options),
];

export const getPreferredInitialAglitWorkspaceId = (
  workspaces: readonly AglitWorkspace[],
  preferredScope?: PreferredWorkspaceScope | null
): string => {
  const normalizedReferenceId = preferredScope?.workspaceId?.trim().toLowerCase() || '';
  if (normalizedReferenceId) {
    const exactReferenceWorkspace = workspaces.find(
      workspace => workspace.id.trim().toLowerCase() === normalizedReferenceId
    );
    if (exactReferenceWorkspace) {
      return exactReferenceWorkspace.id;
    }
  }
  return workspaces[0]?.id || DEFAULT_WORKSPACE_ID;
};
