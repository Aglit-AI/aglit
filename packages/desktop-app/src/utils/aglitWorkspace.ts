import type { ActiveWorkspaceAccess } from '@/stores/workspaceAccessStore';
import type { Agent } from '@/stores/agentStore';
import type { AglitReferenceSummary, AglitWorkspace } from '@/components/aglit/aglitWorkspaceModel';

export type ManagedSource = {
  workspaceId?: string;
  slug?: string;
  resourceType?: 'agent' | 'task' | 'skill' | 'custom_tool';
  originalId?: string;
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

type ManagedScopeIdentityParts = {
  slug?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
};

const normalizeScopeIdentityPart = (value: unknown): string => {
  if (typeof value !== 'string') {
    return '';
  }
  return value.trim().toLowerCase();
};

const buildManagedScopeIdentity = (parts: ManagedScopeIdentityParts): string | null => {
  const slug = normalizeScopeIdentityPart(parts.slug);
  const companyId = normalizeScopeIdentityPart(parts.companyId);
  const organizationId = normalizeScopeIdentityPart(parts.organizationId);
  const teamId = normalizeScopeIdentityPart(parts.teamId);

  if (!slug && !companyId && !organizationId && !teamId) {
    return null;
  }

  return `slug=${slug}|company=${companyId}|organization=${organizationId}|team=${teamId}`;
};

const parsePackageSlug = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  const match = trimmed.match(/^package:@aglit-ai\/([a-z0-9-_.]+)$/i);
  return match?.[1]?.toLowerCase() ?? null;
};

const readTrimmedString = (
  record: Record<string, unknown> | null,
  key: string
): string | undefined => {
  if (!record) {
    return undefined;
  }
  const value = record[key];
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const parseManagedSourceUrl = (
  value: unknown
): {
  workspaceId?: string;
  slug?: string;
  resourceType?: 'agent' | 'task' | 'skill' | 'custom_tool';
  originalId?: string;
  resourceId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
} | null => {
  if (typeof value !== 'string') {
    return null;
  }

  try {
    const url = new URL(value);
    const resourceTypeRaw = url.searchParams.get('resourceType')?.trim() || '';
    const resourceType =
      resourceTypeRaw === 'agent' ||
      resourceTypeRaw === 'task' ||
      resourceTypeRaw === 'skill' ||
      resourceTypeRaw === 'custom_tool'
        ? resourceTypeRaw
        : undefined;

    const read = (key: string): string | undefined => {
      const raw = url.searchParams.get(key);
      if (typeof raw !== 'string') {
        return undefined;
      }
      const trimmed = raw.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    };

    return {
      workspaceId: read('workspaceId'),
      slug: read('slug'),
      resourceType,
      originalId: read('originalId'),
      resourceId: read('resourceId'),
      companyId: read('companyId'),
      organizationId: read('organizationId'),
      teamId: read('teamId'),
      companyName: read('companyName'),
      organizationName: read('organizationName'),
      teamName: read('teamName'),
      companyLogoUrl: read('companyLogoUrl'),
    };
  } catch {
    return null;
  }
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
  agent: Agent | null | undefined,
  options?: {
    activeAccess?: ActiveWorkspaceAccess | null;
    referencesBySlug?: Map<string, AglitReferenceSummary>;
  }
): ManagedSource | null => {
  if (!agent || typeof agent !== 'object') {
    return null;
  }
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
  const parsedManagedSourceUrl = parseManagedSourceUrl(
    readTrimmedString(managedSource, 'sourceUrl')
  );
  const parsedImportSourceUrl = parseManagedSourceUrl(readTrimmedString(importSource, 'sourceUrl'));
  const sourceUrl =
    readTrimmedString(managedSource, 'sourceUrl') ||
    readTrimmedString(importSource, 'sourceUrl') ||
    undefined;
  const workspaceId =
    readTrimmedString(managedSource, 'workspaceId') || parsedManagedSourceUrl?.workspaceId;
  const importSourceAgentId = readTrimmedString(importSource, 'agentId');
  const originalId =
    readTrimmedString(managedSource, 'originalId') ||
    importSourceAgentId ||
    parsedManagedSourceUrl?.originalId ||
    undefined;
  const resourceId =
    readTrimmedString(managedSource, 'resourceId') ||
    parsedManagedSourceUrl?.resourceId ||
    undefined;
  const resourceTypeRaw =
    readTrimmedString(managedSource, 'resourceType') || parsedManagedSourceUrl?.resourceType || '';
  const resourceType =
    resourceTypeRaw === 'agent' ||
    resourceTypeRaw === 'task' ||
    resourceTypeRaw === 'skill' ||
    resourceTypeRaw === 'custom_tool'
      ? resourceTypeRaw
      : 'agent';

  if (workspaceId || sourceUrl?.startsWith('aglit-ai://aglits')) {
    return {
      workspaceId,
      slug:
        readTrimmedString(managedSource, 'slug') ||
        parsedManagedSourceUrl?.slug ||
        parsePackageSlug(sourceUrl) ||
        undefined,
      resourceType,
      originalId,
      resourceId,
      companyId:
        readTrimmedString(managedSource, 'companyId') ||
        parsedManagedSourceUrl?.companyId ||
        undefined,
      organizationId:
        readTrimmedString(managedSource, 'organizationId') ||
        parsedManagedSourceUrl?.organizationId ||
        undefined,
      teamId:
        readTrimmedString(managedSource, 'teamId') || parsedManagedSourceUrl?.teamId || undefined,
      companyName:
        readTrimmedString(managedSource, 'companyName') ||
        parsedManagedSourceUrl?.companyName ||
        undefined,
      organizationName:
        readTrimmedString(managedSource, 'organizationName') ||
        parsedManagedSourceUrl?.organizationName ||
        undefined,
      teamName:
        readTrimmedString(managedSource, 'teamName') ||
        parsedManagedSourceUrl?.teamName ||
        undefined,
      companyLogoUrl:
        readTrimmedString(managedSource, 'companyLogoUrl') ||
        parsedManagedSourceUrl?.companyLogoUrl ||
        undefined,
      sourceUrl,
    };
  }

  const packageSlug = parsePackageSlug(sourceUrl);
  if (!packageSlug) {
    return null;
  }

  const matchedReference =
    options?.referencesBySlug?.get(packageSlug) ||
    (options?.activeAccess?.slug?.trim().toLowerCase() === packageSlug
      ? {
          id: options.activeAccess.workspaceId,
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
    workspaceId: matchedReference.id,
    slug: matchedReference.slug,
    resourceType: 'agent',
    originalId: importSourceAgentId || parsedImportSourceUrl?.originalId || agent.id,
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
  const parsedManagedSourceUrl = parseManagedSourceUrl(managedSourceUrl);

  if (!source && !managedSourceUrl) {
    return null;
  }

  const workspaceId =
    readTrimmedString(source, 'workspaceId') || parsedManagedSourceUrl?.workspaceId;

  return {
    workspaceId,
    slug:
      readTrimmedString(source, 'slug') ||
      parsedManagedSourceUrl?.slug ||
      parsePackageSlug(managedSourceUrl) ||
      undefined,
    resourceType: 'task',
    originalId:
      readTrimmedString(source, 'originalId') || parsedManagedSourceUrl?.originalId || undefined,
    resourceId:
      readTrimmedString(source, 'resourceId') || parsedManagedSourceUrl?.resourceId || undefined,
    companyId:
      readTrimmedString(source, 'companyId') || parsedManagedSourceUrl?.companyId || undefined,
    organizationId:
      readTrimmedString(source, 'organizationId') ||
      parsedManagedSourceUrl?.organizationId ||
      undefined,
    teamId: readTrimmedString(source, 'teamId') || parsedManagedSourceUrl?.teamId || undefined,
    companyName:
      readTrimmedString(source, 'companyName') || parsedManagedSourceUrl?.companyName || undefined,
    organizationName:
      readTrimmedString(source, 'organizationName') ||
      parsedManagedSourceUrl?.organizationName ||
      undefined,
    teamName:
      readTrimmedString(source, 'teamName') || parsedManagedSourceUrl?.teamName || undefined,
    companyLogoUrl:
      readTrimmedString(source, 'companyLogoUrl') ||
      parsedManagedSourceUrl?.companyLogoUrl ||
      undefined,
    sourceUrl: managedSourceUrl,
  };
};

export const buildManagedSourceStableKey = (
  source: ManagedSource | null | undefined,
  fallbackId?: string
): string | null => {
  if (!source) {
    const normalizedFallback =
      typeof fallbackId === 'string' ? fallbackId.trim().toLowerCase() : '';
    return normalizedFallback ? `local:${normalizedFallback}` : null;
  }

  const workspaceId = source.workspaceId?.trim().toLowerCase();
  const resourceType = source.resourceType?.trim().toLowerCase();
  const stableResourceId =
    source.originalId?.trim().toLowerCase() ||
    source.resourceId?.trim().toLowerCase() ||
    (typeof fallbackId === 'string' ? fallbackId.trim().toLowerCase() : '');
  const logicalScopeIdentity = buildManagedScopeIdentity({
    slug: source.slug,
    companyId: source.companyId,
    organizationId: source.organizationId,
    teamId: source.teamId,
  });

  if (logicalScopeIdentity && resourceType && stableResourceId) {
    return `${logicalScopeIdentity}:${resourceType}:${stableResourceId}`;
  }

  if (workspaceId && resourceType && stableResourceId) {
    return `${workspaceId}:${resourceType}:${stableResourceId}`;
  }

  const sourceUrl = source.sourceUrl?.trim().toLowerCase();
  if (sourceUrl && resourceType && stableResourceId) {
    return `${sourceUrl}:${resourceType}:${stableResourceId}`;
  }

  return stableResourceId || null;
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
  const sourceReferenceId = source.workspaceId?.trim().toLowerCase();
  const workspaceReferenceId = workspace.workspaceId?.trim().toLowerCase();
  if (sourceReferenceId && workspaceReferenceId && sourceReferenceId === workspaceReferenceId) {
    return true;
  }

  const sourceScopeIdentity = buildManagedScopeIdentity({
    slug: source.slug,
    companyId: source.companyId,
    organizationId: source.organizationId,
    teamId: source.teamId,
  });
  const workspaceScopeIdentity = buildManagedScopeIdentity({
    slug: workspace.slug,
    companyId: workspace.companyId,
    organizationId: workspace.organizationId,
    teamId: workspace.teamId,
  });

  return Boolean(
    sourceScopeIdentity && workspaceScopeIdentity && sourceScopeIdentity === workspaceScopeIdentity
  );
};

const normalizeAgentIdentity = (value: string | undefined): string =>
  value?.trim().toLowerCase() ?? '';

const stripImportedAgentPrefix = (value: string): string =>
  value.replace(/^import[a-z0-9]+[_\s-]+/i, '');

const buildAgentIdentityCandidates = (value: string | undefined): string[] => {
  const normalized = normalizeAgentIdentity(value);
  if (!normalized) {
    return [];
  }

  const candidates = new Set<string>([normalized]);
  const stripped = normalizeAgentIdentity(stripImportedAgentPrefix(normalized));
  if (stripped) {
    candidates.add(stripped);
  }
  return Array.from(candidates);
};

const matchesIdentityCandidates = (candidateValues: string[], targetValues: string[]): boolean => {
  if (candidateValues.length === 0 || targetValues.length === 0) {
    return false;
  }

  for (const candidate of candidateValues) {
    if (!candidate) {
      continue;
    }
    if (targetValues.includes(candidate)) {
      return true;
    }
    if (targetValues.some(target => candidate.endsWith(`_${target}`))) {
      return true;
    }
  }

  return false;
};

export const findManagedAgentByIdentity = (
  agents: readonly Agent[],
  identifier: string | null | undefined,
  options?: {
    activeAccess?: ActiveWorkspaceAccess | null;
    referencesBySlug?: Map<string, AglitReferenceSummary>;
  }
): Agent | null => {
  const targetValues = buildAgentIdentityCandidates(identifier ?? undefined);
  if (targetValues.length === 0) {
    return null;
  }

  let fallbackMatch: Agent | null = null;
  for (const agent of agents) {
    const managedSource = resolveManagedAgentSource(agent, options);
    const agentIdCandidates = buildAgentIdentityCandidates(agent.id);
    if (targetValues.some(target => agentIdCandidates.includes(target))) {
      return agent;
    }

    const originalIdCandidates = buildAgentIdentityCandidates(managedSource?.originalId);
    if (targetValues.some(target => originalIdCandidates.includes(target))) {
      return agent;
    }

    const resourceIdCandidates = buildAgentIdentityCandidates(managedSource?.resourceId);
    if (targetValues.some(target => resourceIdCandidates.includes(target))) {
      return agent;
    }

    if (
      !fallbackMatch &&
      (matchesIdentityCandidates(agentIdCandidates, targetValues) ||
        matchesIdentityCandidates(originalIdCandidates, targetValues) ||
        matchesIdentityCandidates(resourceIdCandidates, targetValues))
    ) {
      fallbackMatch = agent;
    }
  }

  return fallbackMatch;
};

const buildExpectedWorkspaceAgentOriginalIds = (
  workspace: Pick<AglitWorkspace, 'kind' | 'slug' | 'primaryAssistantAgentId'>
): string[] => {
  if (workspace.kind !== 'reference') {
    return [];
  }

  const expected = new Set<string>();
  const primaryAssistantAgentId = normalizeAgentIdentity(workspace.primaryAssistantAgentId);
  if (primaryAssistantAgentId) {
    expected.add(primaryAssistantAgentId);
  }

  const slug = workspace.slug?.trim();
  if (slug) {
    expected.add(normalizeAgentIdentity(`${slug}-myra-agent`));
    expected.add(normalizeAgentIdentity(`${slug}-gizmo-agent`));
  }

  return Array.from(expected).filter(Boolean);
};

export const matchesWorkspaceAgent = (
  agent: Agent,
  workspace: AglitWorkspace,
  options?: {
    activeAccess?: ActiveWorkspaceAccess | null;
    referencesBySlug?: Map<string, AglitReferenceSummary>;
  }
): boolean => {
  const managedSource = resolveManagedAgentSource(agent, options);
  if (matchesWorkspace(managedSource, workspace)) {
    return true;
  }

  const expectedOriginalIds = buildExpectedWorkspaceAgentOriginalIds(workspace);
  if (expectedOriginalIds.length === 0) {
    return false;
  }

  const normalizedAgentId = normalizeAgentIdentity(agent.id);
  if (expectedOriginalIds.includes(normalizedAgentId)) {
    return true;
  }
  if (expectedOriginalIds.some(expectedId => normalizedAgentId.endsWith(`_${expectedId}`))) {
    return true;
  }

  const normalizedOriginalId = normalizeAgentIdentity(managedSource?.originalId);
  if (normalizedOriginalId && expectedOriginalIds.includes(normalizedOriginalId)) {
    return true;
  }

  return false;
};

export const createReferencesBySlug = buildReferencesBySlug;
