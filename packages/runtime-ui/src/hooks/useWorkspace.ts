import { isMobileNativeRuntimeView, mobileNativeRuntimeAgentId } from '../api/private-native-runtime';
import apiClient from '@/api/api-client';
import { customerHostConfiguredAgentId, isCustomerHostGuestView } from '@/api/customer-host-transport';
import { typedApi } from '@/api/desktop-api';
import {
  buildAglitWorkspaces,
  createDefaultWorkspace,
  getPreferredInitialAglitWorkspaceId,
  normalizePrimaryAssistantAgentId,
  type AglitReferenceSummary,
  type AglitWebsiteBranding,
  type AglitWebsiteBrandingFont,
  type AglitWorkspace,
  type AglitWorkspaceRuntimeConfig,
} from '@/components/aglit/aglitWorkspaceModel';
import { getDesktopLocalPackageResourceUrl } from '@/config/api';
import { isElectronDesktopContext } from '@/config/app-execution-context';
import { getRemoteRuntime } from '@/config/remote-runtime';
import { agentKeys } from '@/hooks/useAgents';
import { useDocumentVisibility } from '@/hooks/useDocumentVisibility';
import { useWorkspaceAccessStore, type ActiveWorkspaceAccess } from '@/stores/workspaceAccessStore';
import { useRemoteScopeStore } from '@/stores/remoteScopeStore';
import { useRemoteBootstrapStore } from '@/stores/remoteBootstrapStore';
import { DEFAULT_WORKSPACE_ID, useSelectedWorkspaceStore } from '@/stores/selectedWorkspaceStore';
import { useAgentStore } from '@/stores/agentStore';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  buildWorkspacePackageReferencesPath,
  buildWorkspacePackageReferencesSyncServerPath,
} from '@aglit-ai/types';

import { ROOT_AGENT_ID } from '../components/chat/dialog/types';
import { buildWorkspaceReferencesCacheKey } from '../utils/remoteResourceCacheKeys';
type AglitReferencesResponse = {
  success: boolean;
  references?: AglitReferenceSummary[];
};

type AglitReferenceSyncResponse = {
  success?: boolean;
  error?: string;
  needsAuthentication?: boolean;
  transientFailure?: boolean;
};

const workspaceReferencesCache = new Map<string, AglitReferenceSummary[]>();
const lastResolvedWorkspaceCache = new Map<string, AglitWorkspace>();
const MAX_WORKSPACE_CACHE_ENTRIES = 50;

const setBoundedWorkspaceCacheEntry = <T>(cache: Map<string, T>, key: string, value: T): void => {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > MAX_WORKSPACE_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (typeof oldestKey !== 'string') {
      break;
    }
    cache.delete(oldestKey);
  }
};

const toTrimmedString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const normalizePhraseList = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.map(entry => (typeof entry === 'string' ? entry.trim() : '')).filter(Boolean);
};

const normalizeRemoteAccessAllowedEmailPatterns = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  const exactEmailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const wildcardPattern = /^\*@[a-z0-9.-]+\.[a-z]{2,}$/i;
  const unique = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string') {
      continue;
    }
    const normalized = entry.trim().toLowerCase();
    if (!normalized) {
      continue;
    }
    if (!exactEmailPattern.test(normalized) && !wildcardPattern.test(normalized)) {
      continue;
    }
    unique.add(normalized);
  }
  return Array.from(unique);
};

const normalizeWebsiteBrandingFont = (value: unknown): AglitWebsiteBrandingFont | undefined => {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const family = toTrimmedString(record.family);
  const path = toTrimmedString(record.path);
  if (!family || !path) {
    return undefined;
  }
  const weight = toTrimmedString(record.weight);
  const style = toTrimmedString(record.style);
  const sourceUrl = toTrimmedString(record.sourceUrl);
  return {
    family,
    path,
    ...(weight ? { weight } : {}),
    ...(style ? { style } : {}),
    ...(sourceUrl ? { sourceUrl } : {}),
  };
};

const normalizeWebsiteBranding = (value: unknown): AglitWebsiteBranding | undefined => {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const capturedAt = toTrimmedString(record.capturedAt);
  const sourcePageUrl = toTrimmedString(record.sourcePageUrl);
  const brandColorsRecord =
    record.brandColors && typeof record.brandColors === 'object'
      ? (record.brandColors as Record<string, unknown>)
      : null;
  const brandColors = brandColorsRecord
    ? {
        ...(toTrimmedString(brandColorsRecord.primary)
          ? { primary: toTrimmedString(brandColorsRecord.primary) }
          : {}),
        ...(toTrimmedString(brandColorsRecord.secondary)
          ? { secondary: toTrimmedString(brandColorsRecord.secondary) }
          : {}),
        ...(toTrimmedString(brandColorsRecord.accent)
          ? { accent: toTrimmedString(brandColorsRecord.accent) }
          : {}),
        ...(toTrimmedString(brandColorsRecord.textOnPrimary)
          ? { textOnPrimary: toTrimmedString(brandColorsRecord.textOnPrimary) }
          : {}),
      }
    : undefined;
  const backgroundRecord =
    record.background && typeof record.background === 'object'
      ? (record.background as Record<string, unknown>)
      : null;
  const backgroundPath = toTrimmedString(backgroundRecord?.path);
  const backgroundSourceUrl = toTrimmedString(backgroundRecord?.sourceUrl);
  const background = backgroundPath
    ? {
        path: backgroundPath,
        ...(backgroundSourceUrl ? { sourceUrl: backgroundSourceUrl } : {}),
      }
    : undefined;
  const fonts = Array.isArray(record.fonts)
    ? record.fonts
        .map(normalizeWebsiteBrandingFont)
        .filter((entry): entry is AglitWebsiteBrandingFont => Boolean(entry))
    : [];

  const hasBrandColors = Boolean(brandColors && Object.keys(brandColors).length > 0);
  if (!capturedAt && !sourcePageUrl && !hasBrandColors && !background && fonts.length === 0) {
    return undefined;
  }

  return {
    ...(capturedAt ? { capturedAt } : {}),
    ...(sourcePageUrl ? { sourcePageUrl } : {}),
    ...(hasBrandColors ? { brandColors } : {}),
    ...(background ? { background } : {}),
    ...(fonts.length > 0 ? { fonts } : {}),
  };
};

const normalizeRuntimeConfig = (value: unknown): AglitWorkspaceRuntimeConfig | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  return value as AglitWorkspaceRuntimeConfig;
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
    const explicitWorkspaceId = toTrimmedString((reference as Record<string, unknown>).workspaceId);
    const canonicalWorkspaceId = explicitWorkspaceId || toTrimmedString(value.id) || '';
    const scopeType =
      value.scopeType === 'company' ||
      value.scopeType === 'organization' ||
      value.scopeType === 'team'
        ? value.scopeType
        : undefined;
    const scopeId = toTrimmedString(value.scopeId);
    const normalizedReference: AglitReferenceSummary = {
      ...value,
      id: canonicalWorkspaceId,
      workspaceId: canonicalWorkspaceId || undefined,
      slug: typeof value.slug === 'string' ? value.slug.trim() : '',
      scopeType,
      scopeId,
      displayName: toTrimmedString(value.displayName),
      taskIdPrefix: toTrimmedString(value.taskIdPrefix),
      packageName: toTrimmedString(value.packageName),
      repositoryUrl: toTrimmedString(value.repositoryUrl),
      clonePath: toTrimmedString(value.clonePath),
      origin: value.origin === 'server' ? 'server' : value.origin === 'local' ? 'local' : undefined,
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
      remoteAccessAllowedEmailPatterns: normalizeRemoteAccessAllowedEmailPatterns(
        (reference as Record<string, unknown>).remoteAccessAllowedEmailPatterns
      ),
      websiteBranding: normalizeWebsiteBranding(
        (reference as Record<string, unknown>).websiteBranding
      ),
      primaryAssistantAgentId: toTrimmedString(value.primaryAssistantAgentId),
      primaryAssistantName: toTrimmedString(value.primaryAssistantName),
      primaryAssistantShortDescription: toTrimmedString(value.primaryAssistantShortDescription),
      primaryAssistantExamplePhrases: normalizePhraseList(value.primaryAssistantExamplePhrases),
      runtimeConfig: normalizeRuntimeConfig((reference as Record<string, unknown>).runtimeConfig),
    };

    if (normalizedReference.id.length === 0 || normalizedReference.slug.length === 0) {
      continue;
    }
    normalized.push(normalizedReference);
  }

  return normalized;
};

const buildReferenceScopeIdentity = (reference: AglitReferenceSummary): string | null => {
  const slug = reference.slug.trim().toLowerCase();
  const companyId = (reference.companyId ?? '').trim().toLowerCase();
  const organizationId = (reference.organizationId ?? '').trim().toLowerCase();
  const teamId = (reference.teamId ?? '').trim().toLowerCase();

  if (!slug && !companyId && !organizationId && !teamId) {
    return null;
  }

  return `slug=${slug}|company=${companyId}|organization=${organizationId}|team=${teamId}`;
};

const shouldPreferReference = (
  candidate: AglitReferenceSummary,
  current: AglitReferenceSummary,
  sourceMode: 'live' | 'dev'
): boolean => {
  const candidateModeScore =
    sourceMode === 'dev'
      ? Number(Boolean(candidate.clonePath)) * 8 +
        Number(candidate.origin === 'local') * 4 +
        Number(candidate.scopeType === 'team') * 2 +
        Number(candidate.scopeType === 'organization')
      : Number(candidate.origin === 'server') * 8 +
        Number(candidate.scopeType === 'team') * 2 +
        Number(candidate.scopeType === 'organization');
  const currentModeScore =
    sourceMode === 'dev'
      ? Number(Boolean(current.clonePath)) * 8 +
        Number(current.origin === 'local') * 4 +
        Number(current.scopeType === 'team') * 2 +
        Number(current.scopeType === 'organization')
      : Number(current.origin === 'server') * 8 +
        Number(current.scopeType === 'team') * 2 +
        Number(current.scopeType === 'organization');

  if (candidateModeScore !== currentModeScore) {
    return candidateModeScore > currentModeScore;
  }

  const candidateHasPrimaryAssistant = Boolean(candidate.primaryAssistantAgentId?.trim());
  const currentHasPrimaryAssistant = Boolean(current.primaryAssistantAgentId?.trim());
  if (candidateHasPrimaryAssistant !== currentHasPrimaryAssistant) {
    return candidateHasPrimaryAssistant;
  }

  const candidateSpecificity =
    Number(Boolean(candidate.teamId || candidate.teamName)) * 4 +
    Number(Boolean(candidate.organizationId || candidate.organizationName)) * 2 +
    Number(Boolean(candidate.companyId || candidate.companyName));
  const currentSpecificity =
    Number(Boolean(current.teamId || current.teamName)) * 4 +
    Number(Boolean(current.organizationId || current.organizationName)) * 2 +
    Number(Boolean(current.companyId || current.companyName));
  if (candidateSpecificity !== currentSpecificity) {
    return candidateSpecificity > currentSpecificity;
  }

  return candidate.id.localeCompare(current.id) > 0;
};

const dedupeReferencesByIdForSourceMode = (
  references: AglitReferenceSummary[],
  sourceMode: 'live' | 'dev'
): AglitReferenceSummary[] => {
  const dedupedByScope = new Map<string, AglitReferenceSummary>();
  for (const reference of references) {
    const scopeIdentity = buildReferenceScopeIdentity(reference) || reference.id;
    const existing = dedupedByScope.get(scopeIdentity);
    if (!existing || shouldPreferReference(reference, existing, sourceMode)) {
      dedupedByScope.set(scopeIdentity, reference);
    }
  }
  return Array.from(dedupedByScope.values());
};

const resolveScopeFromActiveAccess = (
  access: ActiveWorkspaceAccess
): {
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
} => {
  if (toTrimmedString(access.teamId)) {
    return {
      scopeType: 'team',
      scopeId: toTrimmedString(access.teamId),
    };
  }
  if (toTrimmedString(access.organizationId)) {
    return {
      scopeType: 'organization',
      scopeId: toTrimmedString(access.organizationId),
    };
  }
  if (toTrimmedString(access.companyId)) {
    return {
      scopeType: 'company',
      scopeId: toTrimmedString(access.companyId),
    };
  }
  return {};
};

const buildReferenceFromActiveAccess = (
  access: ActiveWorkspaceAccess
): AglitReferenceSummary | null => {
  const workspaceId = toTrimmedString(access.workspaceId);
  const slug = toTrimmedString(access.slug);
  if (!workspaceId || !slug) {
    return null;
  }

  const scope = resolveScopeFromActiveAccess(access);
  const normalizedPrimaryAssistantAgentId = normalizePrimaryAssistantAgentId(
    toTrimmedString(access.primaryAssistantAgentId)
  );
  return {
    id: workspaceId,
    workspaceId,
    slug,
    displayName: toTrimmedString(access.displayName),
    taskIdPrefix: toTrimmedString(access.taskIdPrefix),
    scopeType: scope.scopeType,
    scopeId: scope.scopeId,
    companyId: toTrimmedString(access.companyId),
    organizationId: toTrimmedString(access.organizationId),
    teamId: toTrimmedString(access.teamId),
    companyName: toTrimmedString(access.companyName) || toTrimmedString(access.displayName),
    organizationName: toTrimmedString(access.organizationName),
    teamName: toTrimmedString(access.teamName),
    companyLogoUrl: toTrimmedString(access.companyLogoUrl),
    remoteAccessAllowedEmailPatterns: normalizeRemoteAccessAllowedEmailPatterns(
      access.remoteAccessAllowedEmailPatterns
    ),
    websiteBranding: access.websiteBranding,
    runtimeConfig: access.runtimeConfig,
    primaryAssistantAgentId: normalizedPrimaryAssistantAgentId,
    primaryAssistantName: toTrimmedString(access.primaryAssistantName),
    primaryAssistantShortDescription: toTrimmedString(access.primaryAssistantShortDescription),
    primaryAssistantExamplePhrases: normalizePhraseList(access.primaryAssistantExamplePhrases),
  };
};

const mergeReferenceWithActiveAccess = (
  reference: AglitReferenceSummary,
  access: ActiveWorkspaceAccess
): AglitReferenceSummary => {
  const scope = resolveScopeFromActiveAccess(access);
  const accessDisplayName = toTrimmedString(access.displayName);
  const accessTaskIdPrefix = toTrimmedString(access.taskIdPrefix);
  const accessCompanyId = toTrimmedString(access.companyId);
  const accessOrganizationId = toTrimmedString(access.organizationId);
  const accessTeamId = toTrimmedString(access.teamId);
  const accessCompanyName = toTrimmedString(access.companyName) || accessDisplayName;
  const accessOrganizationName = toTrimmedString(access.organizationName);
  const accessTeamName = toTrimmedString(access.teamName);
  const accessCompanyLogoUrl = toTrimmedString(access.companyLogoUrl);
  const accessPrimaryAssistantAgentId = normalizePrimaryAssistantAgentId(
    toTrimmedString(access.primaryAssistantAgentId)
  );
  const accessPrimaryAssistantName = toTrimmedString(access.primaryAssistantName);
  const accessPrimaryAssistantShortDescription = toTrimmedString(
    access.primaryAssistantShortDescription
  );
  const accessPrimaryAssistantExamplePhrases = normalizePhraseList(
    access.primaryAssistantExamplePhrases
  );
  const accessRemoteAccessAllowedEmailPatterns = normalizeRemoteAccessAllowedEmailPatterns(
    access.remoteAccessAllowedEmailPatterns
  );
  return {
    ...reference,
    workspaceId: toTrimmedString(access.workspaceId) || reference.workspaceId,
    scopeType: reference.scopeType ?? scope.scopeType,
    scopeId: reference.scopeId ?? scope.scopeId,
    displayName: accessDisplayName || reference.displayName,
    taskIdPrefix: accessTaskIdPrefix || reference.taskIdPrefix,
    companyId: accessCompanyId || reference.companyId,
    organizationId: accessOrganizationId || reference.organizationId,
    teamId: accessTeamId || reference.teamId,
    companyName: accessCompanyName || reference.companyName,
    organizationName: accessOrganizationName || reference.organizationName,
    teamName: accessTeamName || reference.teamName,
    companyLogoUrl: accessCompanyLogoUrl || reference.companyLogoUrl,
    remoteAccessAllowedEmailPatterns:
      accessRemoteAccessAllowedEmailPatterns.length > 0
        ? accessRemoteAccessAllowedEmailPatterns
        : reference.remoteAccessAllowedEmailPatterns,
    websiteBranding: access.websiteBranding ?? reference.websiteBranding,
    runtimeConfig: access.runtimeConfig ?? reference.runtimeConfig,
    primaryAssistantAgentId:
      accessPrimaryAssistantAgentId ||
      normalizePrimaryAssistantAgentId(reference.primaryAssistantAgentId),
    primaryAssistantName: accessPrimaryAssistantName || reference.primaryAssistantName,
    primaryAssistantShortDescription:
      accessPrimaryAssistantShortDescription || reference.primaryAssistantShortDescription,
    primaryAssistantExamplePhrases: accessPrimaryAssistantExamplePhrases.length
      ? accessPrimaryAssistantExamplePhrases
      : reference.primaryAssistantExamplePhrases,
  };
};

const includeActiveAccessReference = (
  references: readonly AglitReferenceSummary[],
  activeAccess: ActiveWorkspaceAccess | null
): AglitReferenceSummary[] => {
  if (!activeAccess) {
    return [...references];
  }

  const activeReference = buildReferenceFromActiveAccess(activeAccess);
  if (!activeReference) {
    return [...references];
  }

  const normalizedActiveReferenceId = activeReference.id.trim().toLowerCase();
  const existingIndex = references.findIndex(
    reference => reference.id.trim().toLowerCase() === normalizedActiveReferenceId
  );
  const activeScopeIdentity = buildReferenceScopeIdentity(activeReference);
  const scopeMatchIndex =
    existingIndex >= 0 || !activeScopeIdentity
      ? -1
      : references.findIndex(
          reference => buildReferenceScopeIdentity(reference) === activeScopeIdentity
        );

  if (existingIndex < 0) {
    if (scopeMatchIndex >= 0) {
      const merged = [...references];
      merged[scopeMatchIndex] = mergeReferenceWithActiveAccess(
        merged[scopeMatchIndex],
        activeAccess
      );
      return merged;
    }
    return [...references, activeReference];
  }

  const merged = [...references];
  merged[existingIndex] = mergeReferenceWithActiveAccess(merged[existingIndex], activeAccess);
  return merged;
};

const shouldUseDirectRemoteReferenceFetch = (): boolean => {
  if ((isCustomerHostGuestView() || isMobileNativeRuntimeView())) return false;
  if (typeof window === 'undefined') {
    return false;
  }
  return getRemoteRuntime().enabled;
};

const shouldUseBareDeviceLocalWorkspaceFetch = (): boolean => {
  if ((isCustomerHostGuestView() || isMobileNativeRuntimeView())) return false;
  const remoteScope = useRemoteScopeStore.getState();
  return (
    isElectronDesktopContext() &&
    remoteScope.enabled &&
    Boolean(remoteScope.deviceId)
  );
};

const shouldSkipAgentRefreshForRemoteWorkspaceBootstrap = (): boolean => {
  if ((isCustomerHostGuestView() || isMobileNativeRuntimeView())) return false;
  const remoteScope = useRemoteScopeStore.getState();
  return remoteScope.enabled && Boolean(remoteScope.deviceId);
};

const shouldUseBootstrapOnlyWorkspaceReferences = (): boolean => {
  if ((isCustomerHostGuestView() || isMobileNativeRuntimeView())) return false;
  const remoteScope = useRemoteScopeStore.getState();
  return Boolean(remoteScope.enabled && remoteScope.deviceId && remoteScope.activeContext);
};

type ReferenceScopeFilterPayload = {
  companyId?: string;
  organizationId?: string;
  teamId?: string;
};

const buildScopeFilterPayloadFromActiveAccess = (
  access: ActiveWorkspaceAccess | null | undefined
): ReferenceScopeFilterPayload => ({
  ...(toTrimmedString(access?.companyId) ? { companyId: toTrimmedString(access?.companyId) } : {}),
  ...(toTrimmedString(access?.organizationId)
    ? { organizationId: toTrimmedString(access?.organizationId) }
    : {}),
  ...(toTrimmedString(access?.teamId) ? { teamId: toTrimmedString(access?.teamId) } : {}),
});

const appendScopeFilterSearchParams = (
  searchParams: URLSearchParams,
  filters: ReferenceScopeFilterPayload
) => {
  if (filters.companyId) {
    searchParams.set('companyId', filters.companyId);
  }
  if (filters.organizationId) {
    searchParams.set('organizationId', filters.organizationId);
  }
  if (filters.teamId) {
    searchParams.set('teamId', filters.teamId);
  }
};

const fetchDirectLocalJson = async (
  path: string,
  options: RequestInit = {}
): Promise<unknown | null> => {
  if (typeof window === 'undefined') {
    return null;
  }
  const targetUrl = getDesktopLocalPackageResourceUrl(path);
  try {
    const response = await fetch(targetUrl, {
      ...options,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(options.headers ?? {}),
      },
    });
    if (!response.ok) {
      return null;
    }
    return response.json().catch(() => null);
  } catch {
    return null;
  }
};

const loadDirectRemoteReferences = async (
  filters: ReferenceScopeFilterPayload = {}
): Promise<AglitReferenceSummary[] | null> => {
  if (!shouldUseDirectRemoteReferenceFetch()) {
    return null;
  }

  const searchParams = new URLSearchParams();
  searchParams.set('includeInternal', '1');
  appendScopeFilterSearchParams(searchParams, filters);
  try {
    const payload = await apiClient.call<AglitReferencesResponse>({
      method: 'GET',
      path: buildWorkspacePackageReferencesPath(
        Object.fromEntries(searchParams.entries()) as Record<string, string>
      ),
      skipRemoteContext: true,
    });
    return normalizeReferences(payload?.references);
  } catch {
    return null;
  }
};

const syncDirectRemoteReferences = async (
  filters: ReferenceScopeFilterPayload = {}
): Promise<boolean> => {
  if (!shouldUseDirectRemoteReferenceFetch()) {
    return false;
  }

  try {
    const payload = await apiClient.call<AglitReferenceSyncResponse>({
      method: 'POST',
      path: buildWorkspacePackageReferencesSyncServerPath(),
      body: filters,
    });
    // A remote employee may have no provider OAuth session, or be temporarily
    // offline. The server preserves its existing references in both cases;
    // continue to the authenticated list read instead of failing the refresh.
    return (
      payload?.success !== false ||
      payload.needsAuthentication === true ||
      payload.transientFailure === true
    );
  } catch {
    return false;
  }
};

export function useWorkspace(options?: {
  forcedReferenceId?: string | null;
  includeAllRemoteReferences?: boolean;
}) {
  const isDocumentVisible = useDocumentVisibility();
  const queryClient = useQueryClient();
  const remoteRuntime = getRemoteRuntime();
  const remoteRuntimeAuthReady = useRemoteBootstrapStore(state => state.remoteRuntimeAuthReady);
  const includeAllRemoteReferences = options?.includeAllRemoteReferences === true;
  const remoteScopeDeviceId = useRemoteScopeStore(state => state.deviceId);
  const remoteCacheEpoch = useRemoteScopeStore(state => state.cacheEpoch);
  const remoteScopeContext = useRemoteScopeStore(state => state.activeContext);
  const routedWorkspaceId = includeAllRemoteReferences
    ? null
    : options?.forcedReferenceId?.trim() || null;
  const agents = useAgentStore(state => state.agents);
  const refreshAgents = useAgentStore(state => state.refreshAgents);
  const activeAccess = useWorkspaceAccessStore(state => state.activeAccess);
  const bootstrappedAccess = useMemo<ActiveWorkspaceAccess | null>(() => {
    if (!remoteScopeContext) {
      return null;
    }
    const workspaceId = toTrimmedString(activeAccess?.workspaceId);
    const slug =
      toTrimmedString(remoteScopeContext.slug) ||
      toTrimmedString(remoteScopeContext.displayName) ||
      workspaceId;
    if (!workspaceId || !slug) {
      return null;
    }
    return {
      workspaceId,
      slug,
      displayName: toTrimmedString(remoteScopeContext.displayName),
      companyId: undefined,
      organizationId: undefined,
      teamId: undefined,
      companyName: toTrimmedString(remoteScopeContext.companyName),
      organizationName: toTrimmedString(remoteScopeContext.organizationName),
      teamName: toTrimmedString(remoteScopeContext.teamName),
      companyLogoUrl: toTrimmedString(remoteScopeContext.companyLogoUrl),
      documentIconUrl: toTrimmedString(remoteScopeContext.documentIconUrl),
      remoteAccessAllowedEmailPatterns: normalizeRemoteAccessAllowedEmailPatterns(
        remoteScopeContext.remoteAccessAllowedEmailPatterns
      ),
      websiteBranding: normalizeWebsiteBranding(remoteScopeContext.websiteBranding),
      primaryAssistantAgentId: toTrimmedString(remoteScopeContext.resolvedAgentId),
      apiKeyId: undefined,
      apiKeyName: undefined,
      bootstrapResources: undefined,
      activatedAt: 0,
    };
  }, [remoteScopeContext]);
  const effectiveActiveAccess = useMemo<ActiveWorkspaceAccess | null>(() => {
    if (includeAllRemoteReferences) {
      return null;
    }
    if (
      routedWorkspaceId &&
      activeAccess?.workspaceId?.trim() &&
      activeAccess.workspaceId.trim() !== routedWorkspaceId
    ) {
      if (bootstrappedAccess?.workspaceId?.trim() === routedWorkspaceId) {
        return bootstrappedAccess;
      }
      return null;
    }
    if (activeAccess?.workspaceId?.trim()) {
      return activeAccess;
    }
    return bootstrappedAccess;
  }, [activeAccess, bootstrappedAccess, includeAllRemoteReferences, routedWorkspaceId]);
  const activeAccessActivationToken =
    typeof effectiveActiveAccess?.activatedAt === 'number'
      ? effectiveActiveAccess.activatedAt
      : null;
  const selectedWorkspaceId = useSelectedWorkspaceStore(state => state.selectedWorkspaceId);
  const selectionMode = useSelectedWorkspaceStore(state => state.selectionMode);
  const sourceMode = useSelectedWorkspaceStore(state => state.sourceMode);
  const setSelectedWorkspaceId = useSelectedWorkspaceStore(state => state.setSelectedWorkspaceId);
  const workspaceCacheKey = useMemo(
    () =>
      buildWorkspaceReferencesCacheKey({
        remoteEnabled: remoteRuntime.enabled,
        authEpoch: remoteCacheEpoch,
        deviceId: remoteScopeDeviceId,
        includeAllRemoteReferences,
        sourceMode,
      }),
    [
      includeAllRemoteReferences,
      remoteRuntime.enabled,
      remoteCacheEpoch,
      remoteScopeDeviceId,
      routedWorkspaceId,
      sourceMode,
    ]
  );
  const [referenceState, setReferenceState] = useState<{
    cacheKey: string;
    references: AglitReferenceSummary[];
  }>(() => ({
    cacheKey: workspaceCacheKey,
    references: workspaceReferencesCache.get(workspaceCacheKey) ?? [],
  }));
  const references =
    referenceState.cacheKey === workspaceCacheKey
      ? referenceState.references
      : (workspaceReferencesCache.get(workspaceCacheKey) ?? []);
  const setReferences = useCallback(
    (nextReferences: AglitReferenceSummary[]) => {
      setBoundedWorkspaceCacheEntry(workspaceReferencesCache, workspaceCacheKey, nextReferences);
      setReferenceState({ cacheKey: workspaceCacheKey, references: nextReferences });
    },
    [workspaceCacheKey]
  );
  const [loading, setLoading] = useState(() => !workspaceReferencesCache.has(workspaceCacheKey));
  const [refreshing, setRefreshing] = useState(false);
  const [hasLoadedReferences, setHasLoadedReferences] = useState(() =>
    workspaceReferencesCache.has(workspaceCacheKey)
  );
  const scopedLoading =
    referenceState.cacheKey === workspaceCacheKey
      ? loading
      : !workspaceReferencesCache.has(workspaceCacheKey);
  const scopedHasLoadedReferences =
    referenceState.cacheKey === workspaceCacheKey
      ? hasLoadedReferences
      : workspaceReferencesCache.has(workspaceCacheKey);
  const shouldUseBootstrapOnlyReferences =
    !includeAllRemoteReferences && shouldUseBootstrapOnlyWorkspaceReferences();
  const scopeFilters = useMemo(
    () =>
      includeAllRemoteReferences || shouldUseDirectRemoteReferenceFetch()
        ? {}
        : buildScopeFilterPayloadFromActiveAccess(effectiveActiveAccess),
    [
      includeAllRemoteReferences,
      effectiveActiveAccess?.companyId,
      effectiveActiveAccess?.organizationId,
      effectiveActiveAccess?.teamId,
    ]
  );
  const referencesQueryKey = useMemo(
    () => ['workspace-references', workspaceCacheKey, scopeFilters],
    [workspaceCacheKey, scopeFilters]
  );
  const loadReferences = useCallback(async (): Promise<AglitReferenceSummary[]> => {
    // A customer guest exposes its configured assistant, not a remote workspace catalogue.
    if ((isCustomerHostGuestView() || isMobileNativeRuntimeView())) return [];
    if (shouldUseBootstrapOnlyReferences) {
      const bootstrapReferences = includeActiveAccessReference([], effectiveActiveAccess);
      return dedupeReferencesByIdForSourceMode(bootstrapReferences, sourceMode);
    }
    return queryClient.fetchQuery({
      queryKey: referencesQueryKey,
      staleTime: 2_000,
      queryFn: async () => {
        if (shouldUseBareDeviceLocalWorkspaceFetch()) {
          const searchParams = new URLSearchParams();
          searchParams.set('includeInternal', '1');
          const payload = (await fetchDirectLocalJson(
            `/workspaces?${searchParams.toString()}`
          )) as AglitReferencesResponse | null;
          return dedupeReferencesByIdForSourceMode(
            normalizeReferences(payload?.references),
            sourceMode
          );
        }
        const applyDirectRemoteFetch = shouldUseDirectRemoteReferenceFetch();
        const remoteReferences = await loadDirectRemoteReferences(scopeFilters);
        if (applyDirectRemoteFetch) {
          return dedupeReferencesByIdForSourceMode(remoteReferences ?? [], sourceMode);
        }
        const searchParams = new URLSearchParams();
        searchParams.set('includeInternal', '1');
        appendScopeFilterSearchParams(searchParams, scopeFilters);
        const normalized = normalizeReferences(
          (
            await typedApi.call<AglitReferencesResponse>({
              method: 'GET',
              path: buildWorkspacePackageReferencesPath(
                Object.fromEntries(searchParams.entries()) as Record<string, string>
              ),
            })
          )?.references
        );

        return dedupeReferencesByIdForSourceMode(normalized, sourceMode);
      },
    });
  }, [
    effectiveActiveAccess,
    queryClient,
    referencesQueryKey,
    scopeFilters,
    shouldUseBootstrapOnlyReferences,
    sourceMode,
  ]);

  const refreshWorkspaces = useCallback(async () => {
    if (shouldUseDirectRemoteReferenceFetch() && !remoteRuntimeAuthReady) return;
    if (!isDocumentVisible) {
      return;
    }
    if (shouldUseBootstrapOnlyReferences) {
      const bootstrapReferences = includeActiveAccessReference([], effectiveActiveAccess);
      setReferences(bootstrapReferences);
      setHasLoadedReferences(true);
      return;
    }
    setRefreshing(true);

    try {
      if ((isCustomerHostGuestView() || isMobileNativeRuntimeView())) {
        await refreshAgents({ force: true });
        setReferences([]);
        setHasLoadedReferences(true);
        await queryClient.invalidateQueries({ queryKey: ['tasks'] });
        return;
      }
      if (shouldUseBareDeviceLocalWorkspaceFetch()) {
        const localRefreshResponse = (await fetchDirectLocalJson('/workspaces/refresh', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            all: true,
            applyUpdates: true,
          }),
        })) as AglitReferenceSyncResponse | null;
        if (localRefreshResponse?.success === false) {
          throw new Error(localRefreshResponse.error || 'Failed to refresh local workspaces.');
        }
      }
      const applyDirectRemoteFetch = shouldUseDirectRemoteReferenceFetch();
      if (applyDirectRemoteFetch) {
        const synced = await syncDirectRemoteReferences(scopeFilters);
        if (!synced) {
          throw new Error('Failed to sync remote workspaces.');
        }
      } else if (!shouldUseBareDeviceLocalWorkspaceFetch()) {
        const localRefreshResponse = await typedApi.call<AglitReferenceSyncResponse>({
          method: 'POST',
          path: '/workspaces/refresh',
          body: {
            all: true,
            applyUpdates: true,
          },
        });
        if (localRefreshResponse?.success === false) {
          throw new Error(localRefreshResponse.error || 'Failed to refresh local workspaces.');
        }

        const response = await typedApi.call<AglitReferenceSyncResponse>({
          method: 'POST',
          path: buildWorkspacePackageReferencesSyncServerPath(),
          body: scopeFilters,
        });
        if (!response?.success) {
          throw new Error(response?.error || 'Failed to sync workspaces.');
        }
      }

      await queryClient.invalidateQueries({
        queryKey: referencesQueryKey,
        exact: true,
        refetchType: 'none',
      });
      const [referencesResult, agentsResult] = await Promise.allSettled([
        loadReferences(),
        shouldSkipAgentRefreshForRemoteWorkspaceBootstrap()
          ? Promise.resolve(undefined)
          : refreshAgents(),
      ]);

      if (referencesResult.status === 'fulfilled') {
        setReferences(referencesResult.value);
      } else {
        throw referencesResult.reason;
      }

      if (agentsResult.status === 'rejected') {
        console.warn(
          '[useWorkspace] Failed to refresh agents after workspace sync:',
          agentsResult.reason
        );
      }

      await Promise.allSettled([
        queryClient.invalidateQueries({ queryKey: agentKeys.lists() }),
        queryClient.invalidateQueries({ queryKey: ['tasks'] }),
      ]);
    } catch (error) {
      console.warn(
        '[useWorkspace] Failed to refresh workspaces:',
        error instanceof Error ? error.message : error
      );

      try {
        const fallbackReferences = await loadReferences();
        setReferences(fallbackReferences);
      } catch {
        // Keep existing references when reload also fails.
      }
    } finally {
      setRefreshing(false);
    }
  }, [
    effectiveActiveAccess,
    isDocumentVisible,
    remoteRuntimeAuthReady,
    loadReferences,
    queryClient,
    referencesQueryKey,
    refreshAgents,
    scopeFilters,
    setReferences,
    shouldUseBootstrapOnlyReferences,
  ]);

  useEffect(() => {
    if (!isDocumentVisible) {
      return;
    }
    let cancelled = false;
    const loadWorkspaceReferences = async () => {
      const cachedReferences = workspaceReferencesCache.get(workspaceCacheKey);
      if (cachedReferences) {
        setReferences(cachedReferences);
        setLoading(false);
        setHasLoadedReferences(true);
      } else {
        setLoading(true);
      }
      try {
        const nextReferences = await loadReferences();
        if (!cancelled) {
          setReferences(nextReferences);
        }
        if (!shouldSkipAgentRefreshForRemoteWorkspaceBootstrap()) {
          try {
            await refreshAgents();
          } catch (error) {
            console.warn(
              '[useWorkspace] Failed to refresh agents after loading workspace references:',
              error
            );
          }
        }
      } catch {
        if (!cancelled) {
          setReferences([]);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
          setHasLoadedReferences(true);
        }
      }
    };

    void loadWorkspaceReferences();

    return () => {
      cancelled = true;
    };
  }, [
    activeAccessActivationToken,
    effectiveActiveAccess?.workspaceId,
    effectiveActiveAccess?.companyId,
    effectiveActiveAccess?.organizationId,
    effectiveActiveAccess?.teamId,
    loadReferences,
    isDocumentVisible,
    options?.forcedReferenceId,
    refreshAgents,
    setReferences,
    workspaceCacheKey,
  ]);

  const rootAgent = useMemo(
    () => agents.find(agent => agent.id === ((isCustomerHostGuestView() || isMobileNativeRuntimeView())
      ? (mobileNativeRuntimeAgentId() ?? customerHostConfiguredAgentId()) : ROOT_AGENT_ID)) ?? null,
    [agents]
  );

  const shouldApplyActiveAccessReference = useMemo(() => {
    if ((isCustomerHostGuestView() || isMobileNativeRuntimeView()) || !effectiveActiveAccess) {
      return false;
    }
    return Boolean(options?.forcedReferenceId) || shouldUseDirectRemoteReferenceFetch();
  }, [effectiveActiveAccess, options?.forcedReferenceId]);

  const resolvedReferences = useMemo(
    () =>
      shouldApplyActiveAccessReference
        ? includeActiveAccessReference(references, effectiveActiveAccess)
        : [...references],
    [effectiveActiveAccess, references, shouldApplyActiveAccessReference]
  );

  const workspaces = useMemo(
    () =>
      buildAglitWorkspaces(resolvedReferences, agents, rootAgent, {
        activeAccess: effectiveActiveAccess,
      }),
    [effectiveActiveAccess, agents, resolvedReferences, rootAgent]
  );
  const routedReferenceId = (isCustomerHostGuestView() || isMobileNativeRuntimeView()) ? null :
    options?.forcedReferenceId?.trim() ||
    (remoteRuntime.enabled ? effectiveActiveAccess?.workspaceId?.trim() || null : null);
  const explicitlySelectedWorkspace = useMemo<AglitWorkspace | null>(() => {
    return workspaces.find(workspace => workspace.id === selectedWorkspaceId) || null;
  }, [selectedWorkspaceId, workspaces]);

  useEffect(() => {
    if (!explicitlySelectedWorkspace) {
      return;
    }
    setBoundedWorkspaceCacheEntry(
      lastResolvedWorkspaceCache,
      `${workspaceCacheKey}:${explicitlySelectedWorkspace.id}`,
      explicitlySelectedWorkspace
    );
  }, [explicitlySelectedWorkspace, workspaceCacheKey]);

  const stabilizedWorkspaces = useMemo(() => {
    if (selectedWorkspaceId === DEFAULT_WORKSPACE_ID) {
      return workspaces;
    }

    if (workspaces.some(workspace => workspace.id === selectedWorkspaceId)) {
      return workspaces;
    }

    const cachedWorkspace = lastResolvedWorkspaceCache.get(
      `${workspaceCacheKey}:${selectedWorkspaceId}`
    );
    if (!cachedWorkspace) {
      return workspaces;
    }

    const defaultWorkspace =
      workspaces.find(workspace => workspace.id === DEFAULT_WORKSPACE_ID) ||
      createDefaultWorkspace(rootAgent);
    const nonDefaultWorkspaces = workspaces.filter(
      workspace => workspace.id !== DEFAULT_WORKSPACE_ID && workspace.id !== cachedWorkspace.id
    );
    return [defaultWorkspace, cachedWorkspace, ...nonDefaultWorkspaces];
  }, [rootAgent, selectedWorkspaceId, workspaceCacheKey, workspaces]);
  const canShowWorkspaceSelector = useMemo(() => {
    return stabilizedWorkspaces.length > 1;
  }, [stabilizedWorkspaces]);
  const preferredWorkspaceId = useMemo(
    () =>
      getPreferredInitialAglitWorkspaceId(stabilizedWorkspaces, {
        workspaceId: routedReferenceId || effectiveActiveAccess?.workspaceId,
      }),
    [effectiveActiveAccess?.workspaceId, routedReferenceId, stabilizedWorkspaces]
  );
  const routedWorkspace = useMemo(
    () =>
      routedReferenceId
        ? stabilizedWorkspaces.find(workspace => workspace.id === routedReferenceId) || null
        : null,
    [routedReferenceId, stabilizedWorkspaces]
  );
  const isResolvingRoutedWorkspace = Boolean(
    routedReferenceId && (scopedLoading || !scopedHasLoadedReferences || !routedWorkspace)
  );

  const selectedWorkspace = useMemo<AglitWorkspace>(() => {
    if (routedWorkspace) {
      return routedWorkspace;
    }
    return (
      stabilizedWorkspaces.find(workspace => workspace.id === selectedWorkspaceId) ||
      stabilizedWorkspaces.find(workspace => workspace.id === preferredWorkspaceId) ||
      stabilizedWorkspaces[0] || {
        id: DEFAULT_WORKSPACE_ID,
        label: 'Default',
        primaryAssistantAgentId: ROOT_AGENT_ID,
        primaryAssistantName: 'Lucas',
        primaryAssistantShortDescription:
          'Your desktop AI assistant for work across apps, files, and the web.',
        primaryAssistantExamplePhrases: [],
      }
    );
  }, [preferredWorkspaceId, routedWorkspace, selectedWorkspaceId, stabilizedWorkspaces]);

  useEffect(() => {
    if (scopedLoading || !scopedHasLoadedReferences) {
      return;
    }
    // A scoped route is authoritative for this render. Mirroring it into the
    // global preference store can oscillate between the routed workspace and
    // `default` while auth/reference hydration is recovering.
    if (routedReferenceId) {
      return;
    }
    const hasSelectedWorkspace = workspaces.some(workspace => workspace.id === selectedWorkspaceId);
    if (!hasSelectedWorkspace) {
      if (selectedWorkspaceId === preferredWorkspaceId && selectionMode === 'auto') {
        return;
      }
      setSelectedWorkspaceId(preferredWorkspaceId, { selectionMode: 'auto' });
      return;
    }
  }, [
    scopedHasLoadedReferences,
    scopedLoading,
    preferredWorkspaceId,
    routedReferenceId,
    selectionMode,
    selectedWorkspaceId,
    setSelectedWorkspaceId,
    workspaces,
  ]);

  return {
    canShowWorkspaceSelector,
    loading: scopedLoading,
    refreshing,
    references: resolvedReferences,
    refreshWorkspaces,
    workspaces: stabilizedWorkspaces,
    selectedWorkspace,
    isResolvingRoutedWorkspace,
    setSelectedWorkspaceId: setSelectedWorkspaceId,
  };
}
