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
} from '@/components/aglit/aglitWorkspaceModel';
import {
  getApiUrl,
  getDesktopLocalPackageResourceUrl,
  getDesktopDirectUrl,
  getPublicChatAuthSessionId,
  getPublicRuntimeApiKey,
  getRemoteWorkspaceIdFromLocation,
  getRemoteUserAuthHeaders,
} from '@/config/api';
import { getRemoteRuntime } from '@/config/remote-runtime';
import { hasRemoteWorkspaceContext, isPublicRemoteRuntime } from '@/config/remote-runtime';
import { agentKeys } from '@/hooks/useAgents';
import { useWorkspaceAccessStore, type ActiveWorkspaceAccess } from '@/stores/workspaceAccessStore';
import { DEFAULT_WORKSPACE_ID, useSelectedWorkspaceStore } from '@/stores/selectedWorkspaceStore';
import { useAgentStore } from '@/stores/agentStore';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  buildWorkspacePackageReferencesPath,
  buildWorkspacePackageReferencesSyncServerPath,
} from '@aglit-ai/types';

import { ROOT_AGENT_ID } from '../components/chat/dialog/types';

type AglitReferencesResponse = {
  success: boolean;
  references?: AglitReferenceSummary[];
};

type AglitReferenceSyncResponse = {
  success?: boolean;
  error?: string;
};

type CompanyRoleRecord = {
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  role?: string;
};

let lastLoadedWorkspaceReferencesCache: AglitReferenceSummary[] | null = null;
const lastResolvedWorkspaceCache = new Map<string, AglitWorkspace>();
const REMOTE_TUNNEL_RETRY_MAX_ATTEMPTS = 4;
const REMOTE_TUNNEL_RETRY_DELAY_MS = 1200;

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

const toComparisonToken = (value?: string | null): string =>
  (value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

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

const normalizeCompanyRoles = (value: unknown): CompanyRoleRecord[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  const normalized: CompanyRoleRecord[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const scopeType =
      record.scopeType === 'company' ||
      record.scopeType === 'organization' ||
      record.scopeType === 'team'
        ? record.scopeType
        : undefined;
    normalized.push({
      ...(scopeType ? { scopeType } : {}),
      ...(toTrimmedString(record.scopeId) ? { scopeId: toTrimmedString(record.scopeId) } : {}),
      ...(toTrimmedString(record.companyId)
        ? { companyId: toTrimmedString(record.companyId) }
        : {}),
      ...(toTrimmedString(record.organizationId)
        ? { organizationId: toTrimmedString(record.organizationId) }
        : {}),
      ...(toTrimmedString(record.teamId) ? { teamId: toTrimmedString(record.teamId) } : {}),
      ...(toTrimmedString(record.role) ? { role: toTrimmedString(record.role) } : {}),
    });
  }

  return normalized;
};

const matchesAccessibleCompanyRole = (
  reference: AglitReferenceSummary,
  role: CompanyRoleRecord
): boolean => {
  const scopeType = toTrimmedString(role.scopeType);
  if (scopeType === 'team') {
    return (
      Boolean(role.teamId && reference.teamId) &&
      toComparisonToken(role.teamId) === toComparisonToken(reference.teamId)
    );
  }

  if (scopeType === 'organization') {
    return (
      Boolean(role.organizationId && reference.organizationId) &&
      toComparisonToken(role.organizationId) === toComparisonToken(reference.organizationId)
    );
  }

  return (
    Boolean(role.companyId && reference.companyId) &&
    toComparisonToken(role.companyId) === toComparisonToken(reference.companyId)
  );
};

const filterReferencesForAccessibleCompanyRoles = (
  references: AglitReferenceSummary[],
  roles: CompanyRoleRecord[]
): AglitReferenceSummary[] => {
  if (roles.length === 0) {
    return [];
  }

  const managedReferences = references.filter(reference =>
    Boolean(
      toTrimmedString(
        reference.scopeType ||
          reference.scopeId ||
          reference.companyId ||
          reference.organizationId ||
          reference.teamId
      )
    )
  );

  return managedReferences.filter(reference =>
    roles.some(role => matchesAccessibleCompanyRole(reference, role))
  );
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

  if (!capturedAt && !sourcePageUrl && !background && fonts.length === 0) {
    return undefined;
  }

  return {
    ...(capturedAt ? { capturedAt } : {}),
    ...(sourcePageUrl ? { sourcePageUrl } : {}),
    ...(background ? { background } : {}),
    ...(fonts.length > 0 ? { fonts } : {}),
  };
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
    slug,
    displayName: toTrimmedString(access.displayName),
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
    scopeType: reference.scopeType ?? scope.scopeType,
    scopeId: reference.scopeId ?? scope.scopeId,
    displayName: accessDisplayName || reference.displayName,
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
    primaryAssistantAgentId:
      normalizePrimaryAssistantAgentId(reference.primaryAssistantAgentId) ||
      accessPrimaryAssistantAgentId,
    primaryAssistantName: reference.primaryAssistantName || accessPrimaryAssistantName,
    primaryAssistantShortDescription:
      reference.primaryAssistantShortDescription || accessPrimaryAssistantShortDescription,
    primaryAssistantExamplePhrases: reference.primaryAssistantExamplePhrases?.length
      ? reference.primaryAssistantExamplePhrases
      : accessPrimaryAssistantExamplePhrases,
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
  if (typeof window === 'undefined') {
    return false;
  }
  const runtime = getRemoteRuntime();
  const pathname = window.location.pathname || '';
  if (runtime.enabled && !runtime.workspaceId && pathname.startsWith('/devices/')) {
    return false;
  }
  if (runtime.enabled) {
    return true;
  }

  const params = new URLSearchParams(window.location.search ?? '');
  const workspaceReferenceId = params.get('workspaceId');
  const hasWorkspaceReferenceId =
    typeof workspaceReferenceId === 'string' && workspaceReferenceId.trim().length > 0;
  const remoteApiBasePath = (window as any).__REMOTE_RUNTIME_API_BASE_PATH__;
  const remoteBasePath = (window as any).__REMOTE_CHAT_BASE_PATH__;

  if (
    hasWorkspaceReferenceId &&
    (typeof remoteApiBasePath === 'string' || typeof remoteBasePath === 'string')
  ) {
    return true;
  }
  if (typeof remoteApiBasePath === 'string' && remoteApiBasePath.trim().length > 0) {
    return true;
  }

  if (typeof remoteBasePath === 'string' && remoteBasePath.trim().length > 0) {
    return true;
  }

  return getRemoteRuntime().enabled;
};

const shouldUseBareDeviceLocalWorkspaceFetch = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const runtime = getRemoteRuntime();
  const pathname = window.location.pathname || '';
  return runtime.enabled && !runtime.workspaceId && pathname.startsWith('/devices/');
};

const shouldUseLocalDevWorkspaceReferenceFetch = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const runtime = getRemoteRuntime();
  const hostname = (window.location.hostname || '').trim().toLowerCase();
  return (
    runtime.enabled &&
    (hostname === 'localhost' || hostname === '127.0.0.1' || hostname.endsWith('.localhost'))
  );
};

const shouldSkipAgentRefreshForRemoteWorkspaceBootstrap = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const runtime = getRemoteRuntime();
  return runtime.enabled && Boolean(runtime.workspaceId || getRemoteWorkspaceIdFromLocation());
};

const shouldApplyAccessibleRoleFiltering = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  const runtime = getRemoteRuntime();
  if (runtime.enabled) {
    if (hasRemoteWorkspaceContext(runtime) || isPublicRemoteRuntime(runtime)) {
      return Object.keys(getRemoteUserAuthHeaders()).length > 0;
    }
    return true;
  }

  return getRemoteRuntime().enabled;
};

const buildRemoteApiCandidateUrls = (path: string): string[] => {
  if (typeof window === 'undefined') {
    return [];
  }

  const primaryUrl = getApiUrl(path);
  const urls = new Set<string>([primaryUrl]);
  const isBrowserHostedSurface =
    typeof window.location?.origin === 'string' &&
    /^https?:\/\//i.test(window.location.origin.trim());

  if (isBrowserHostedSurface) {
    return Array.from(urls);
  }

  const desktopDirectUrl = getDesktopDirectUrl();

  if (desktopDirectUrl) {
    try {
      const directOrigin = new URL(desktopDirectUrl).origin;
      const resolvedPrimary = new URL(primaryUrl, window.location.origin);
      const directUrl = `${directOrigin}${resolvedPrimary.pathname}${resolvedPrimary.search}`;
      urls.add(directUrl);
    } catch {
      // Ignore malformed direct URL and keep primary route.
    }
  }

  return Array.from(urls);
};

const buildRemotePublicApiCandidateUrls = (path: string): string[] => {
  if (typeof window === 'undefined') {
    return [];
  }

  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const urls = new Set<string>();

  if (window.location.origin && !window.location.origin.startsWith('file://')) {
    urls.add(`${window.location.origin}${normalizedPath}`);
  }

  const isBrowserHostedSurface =
    typeof window.location?.origin === 'string' &&
    /^https?:\/\//i.test(window.location.origin.trim());

  if (isBrowserHostedSurface) {
    return Array.from(urls);
  }

  const desktopDirectUrl = getDesktopDirectUrl();
  if (desktopDirectUrl) {
    try {
      const directOrigin = new URL(desktopDirectUrl).origin;
      urls.add(`${directOrigin}${normalizedPath}`);
    } catch {
      // Ignore malformed direct URL and keep current-origin candidate.
    }
  }

  return Array.from(urls);
};

const getDirectRemoteFetchHeaders = (): Record<string, string> => {
  const runtime = getRemoteRuntime();
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...getRemoteUserAuthHeaders(),
  };
  if (typeof window === 'undefined') {
    return headers;
  }
  if (hasRemoteWorkspaceContext(runtime)) {
    return headers;
  }
  const publicChatSessionId = getPublicChatAuthSessionId();
  if (publicChatSessionId) {
    headers['x-aglit-public-chat-session'] = publicChatSessionId;
  }
  if (isPublicRemoteRuntime(runtime)) {
    const apiKey = getPublicRuntimeApiKey();
    if (apiKey && !publicChatSessionId) {
      headers['x-api-key'] = apiKey;
    }
    return headers;
  }
  return headers;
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

const matchesScopeFilterPayload = (
  reference: AglitReferenceSummary,
  filters: ReferenceScopeFilterPayload
): boolean => {
  const normalize = (value?: string | null): string => (value || '').trim().toLowerCase();
  if (filters.teamId) {
    return normalize(reference.teamId) === normalize(filters.teamId);
  }
  if (filters.organizationId) {
    return normalize(reference.organizationId) === normalize(filters.organizationId);
  }
  if (filters.companyId) {
    return normalize(reference.companyId) === normalize(filters.companyId);
  }
  return true;
};

const applyScopeFiltersToReferences = (
  references: AglitReferenceSummary[],
  filters: ReferenceScopeFilterPayload
): AglitReferenceSummary[] => {
  if (!filters.companyId && !filters.organizationId && !filters.teamId) {
    return references;
  }
  return references.filter(reference => matchesScopeFilterPayload(reference, filters));
};

const isTunnelBootstrapResponse = async (response: Response): Promise<boolean> => {
  if (response.status !== 404 && response.status !== 502 && response.status !== 504) {
    return false;
  }

  const contentType = response.headers.get('content-type') || '';
  const responseText = await response.text().catch(() => '');
  if (!responseText.trim()) {
    return false;
  }

  if (contentType.includes('application/json')) {
    try {
      const payload = JSON.parse(responseText) as { error?: unknown; message?: unknown };
      return (
        typeof payload.error === 'string' &&
        payload.error.trim().toLowerCase() === 'tunnel_unreachable'
      );
    } catch {
      return false;
    }
  }

  return responseText.toLowerCase().includes('remote tunnel not ready yet');
};

const waitForRemoteTunnelRetry = async (attempt: number): Promise<void> => {
  const multiplier = Math.max(1, attempt);
  await new Promise(resolve => {
    window.setTimeout(resolve, REMOTE_TUNNEL_RETRY_DELAY_MS * multiplier);
  });
};

const fetchDirectRemoteJsonWithRetry = async (
  targetUrl: string,
  options: RequestInit,
  attempt = 0
): Promise<unknown | null> => {
  try {
    const response = await fetch(targetUrl, options);
    if (!response.ok) {
      if (
        attempt < REMOTE_TUNNEL_RETRY_MAX_ATTEMPTS &&
        (await isTunnelBootstrapResponse(response))
      ) {
        await waitForRemoteTunnelRetry(attempt + 1);
        return fetchDirectRemoteJsonWithRetry(targetUrl, options, attempt + 1);
      }
      return null;
    }
    return response.json().catch(() => null);
  } catch {
    return null;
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

  const params = new URLSearchParams(window.location.search ?? '');
  const workspaceId = params.get('workspaceId')?.trim() || '';
  const searchParams = new URLSearchParams();
  searchParams.set('includeInternal', '1');
  if (workspaceId) {
    searchParams.set('workspaceId', workspaceId);
  }
  appendScopeFilterSearchParams(searchParams, filters);
  const candidateUrls = buildRemoteApiCandidateUrls(
    buildWorkspacePackageReferencesPath(
      Object.fromEntries(searchParams.entries()) as Record<string, string>
    )
  );
  if (candidateUrls.length === 0) {
    return null;
  }

  for (const targetUrl of candidateUrls) {
    const payload = (await fetchDirectRemoteJsonWithRetry(
      targetUrl,
      {
        method: 'GET',
        headers: getDirectRemoteFetchHeaders(),
        credentials: 'include',
      },
      0
    )) as AglitReferencesResponse | null;
    if (!payload) {
      continue;
    }
    return normalizeReferences(payload?.references);
  }

  return null;
};

const syncDirectRemoteReferences = async (
  filters: ReferenceScopeFilterPayload = {}
): Promise<boolean> => {
  if (!shouldUseDirectRemoteReferenceFetch()) {
    return false;
  }

  const candidateUrls = buildRemoteApiCandidateUrls(
    buildWorkspacePackageReferencesSyncServerPath()
  );
  if (candidateUrls.length === 0) {
    return false;
  }

  for (const targetUrl of candidateUrls) {
    try {
      const response = await fetch(targetUrl, {
        method: 'POST',
        headers: {
          ...getDirectRemoteFetchHeaders(),
          'Content-Type': 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify(filters),
      });

      if (!response.ok) {
        continue;
      }

      const payload = (await response
        .json()
        .catch(() => null)) as AglitReferenceSyncResponse | null;
      if (payload?.success === false) {
        continue;
      }

      return true;
    } catch {
      continue;
    }
  }

  return false;
};

const loadDirectRemoteCompanyRoles = async (): Promise<CompanyRoleRecord[] | null> => {
  if (!shouldUseDirectRemoteReferenceFetch()) {
    return null;
  }

  const rolePaths = ['/api/companies/me/roles', '/companies/me/roles'];
  let sawSuccessfulResponse = false;
  for (const rolePath of rolePaths) {
    const candidateUrls = buildRemotePublicApiCandidateUrls(rolePath);
    for (const targetUrl of candidateUrls) {
      const payload = (await fetchDirectRemoteJsonWithRetry(
        targetUrl,
        {
          method: 'GET',
          headers: getDirectRemoteFetchHeaders(),
          credentials: 'include',
        },
        0
      )) as {
        success?: boolean;
        roles?: unknown;
      } | null;
      if (!payload) {
        continue;
      }
      sawSuccessfulResponse = true;
      return normalizeCompanyRoles(payload?.roles);
    }
  }

  return sawSuccessfulResponse ? [] : null;
};

export function useWorkspace(options?: { forcedReferenceId?: string | null }) {
  const queryClient = useQueryClient();
  const remoteRuntime = getRemoteRuntime();
  const scopedWorkspaceId = getRemoteWorkspaceIdFromLocation();
  const agents = useAgentStore(state => state.agents);
  const refreshAgents = useAgentStore(state => state.refreshAgents);
  const activeAccess = useWorkspaceAccessStore(state => state.activeAccess);
  const bootstrappedAccess = useMemo<ActiveWorkspaceAccess | null>(() => {
    if (typeof window === 'undefined') {
      return null;
    }
    const injected = (window as any).__AGLIT_ACCESS__;
    if (!injected || typeof injected !== 'object') {
      return null;
    }
    const workspaceId = toTrimmedString((injected as Record<string, unknown>).workspaceId);
    const slug = toTrimmedString((injected as Record<string, unknown>).slug);
    if (!workspaceId || !slug) {
      return null;
    }
    return {
      workspaceId,
      slug,
      displayName: toTrimmedString((injected as Record<string, unknown>).displayName),
      companyId: toTrimmedString((injected as Record<string, unknown>).companyId),
      organizationId: toTrimmedString((injected as Record<string, unknown>).organizationId),
      teamId: toTrimmedString((injected as Record<string, unknown>).teamId),
      companyName: toTrimmedString((injected as Record<string, unknown>).companyName),
      organizationName: toTrimmedString((injected as Record<string, unknown>).organizationName),
      teamName: toTrimmedString((injected as Record<string, unknown>).teamName),
      companyLogoUrl: toTrimmedString((injected as Record<string, unknown>).companyLogoUrl),
      documentIconUrl: toTrimmedString((injected as Record<string, unknown>).documentIconUrl),
      remoteAccessAllowedEmailPatterns: normalizeRemoteAccessAllowedEmailPatterns(
        (injected as Record<string, unknown>).remoteAccessAllowedEmailPatterns
      ),
      websiteBranding: normalizeWebsiteBranding(
        (injected as Record<string, unknown>).websiteBranding
      ),
      primaryAssistantAgentId: toTrimmedString(
        (injected as Record<string, unknown>).primaryAssistantAgentId
      ),
      apiKeyId: toTrimmedString((injected as Record<string, unknown>).apiKeyId),
      apiKeyName: toTrimmedString((injected as Record<string, unknown>).apiKeyName),
      bootstrapResources: (injected as Record<string, unknown>).bootstrapResources,
      activatedAt: 0,
    };
  }, []);
  const effectiveActiveAccess = useMemo<ActiveWorkspaceAccess | null>(() => {
    if (activeAccess?.workspaceId?.trim()) {
      return activeAccess;
    }
    return bootstrappedAccess;
  }, [activeAccess, bootstrappedAccess]);
  const activeAccessActivationToken =
    typeof effectiveActiveAccess?.activatedAt === 'number'
      ? effectiveActiveAccess.activatedAt
      : null;
  const selectedWorkspaceId = useSelectedWorkspaceStore(state => state.selectedWorkspaceId);
  const sourceMode = useSelectedWorkspaceStore(state => state.sourceMode);
  const setSelectedWorkspaceId = useSelectedWorkspaceStore(state => state.setSelectedWorkspaceId);
  const [references, setReferences] = useState<AglitReferenceSummary[]>(
    () => lastLoadedWorkspaceReferencesCache ?? []
  );
  const [loading, setLoading] = useState(() => lastLoadedWorkspaceReferencesCache === null);
  const [refreshing, setRefreshing] = useState(false);
  const [hasLoadedReferences, setHasLoadedReferences] = useState(
    () => lastLoadedWorkspaceReferencesCache !== null
  );
  const shouldUseBootstrapOnlyReferences =
    remoteRuntime.enabled &&
    !remoteRuntime.authReady &&
    !shouldUseLocalDevWorkspaceReferenceFetch() &&
    Boolean(effectiveActiveAccess?.workspaceId?.trim() || scopedWorkspaceId?.trim());
  const loadReferences = useCallback(async (): Promise<AglitReferenceSummary[]> => {
    if (shouldUseBootstrapOnlyReferences) {
      const bootstrapReferences = includeActiveAccessReference([], effectiveActiveAccess);
      return dedupeReferencesByIdForSourceMode(bootstrapReferences, sourceMode);
    }
    if (shouldUseBareDeviceLocalWorkspaceFetch()) {
      const searchParams = new URLSearchParams();
      searchParams.set('includeInternal', '1');
      const payload = (await fetchDirectLocalJson(
        `/system/package-resources/references?${searchParams.toString()}`
      )) as AglitReferencesResponse | null;
      return dedupeReferencesByIdForSourceMode(
        normalizeReferences(payload?.references),
        sourceMode
      );
    }
    if (shouldUseLocalDevWorkspaceReferenceFetch()) {
      const scopeFilters = buildScopeFilterPayloadFromActiveAccess(effectiveActiveAccess);
      const searchParams = new URLSearchParams();
      searchParams.set('includeInternal', '1');
      const payload = (await fetchDirectLocalJson(
        `/system/package-resources/references?${searchParams.toString()}`
      )) as AglitReferencesResponse | null;
      return dedupeReferencesByIdForSourceMode(
        applyScopeFiltersToReferences(normalizeReferences(payload?.references), scopeFilters),
        sourceMode
      );
    }
    const applyScopeFilters = shouldUseDirectRemoteReferenceFetch();
    const applyAccessibleRoleFiltering = shouldApplyAccessibleRoleFiltering();
    const scopeFilters = applyScopeFilters
      ? buildScopeFilterPayloadFromActiveAccess(effectiveActiveAccess)
      : {};
    const remoteReferences = await loadDirectRemoteReferences(scopeFilters);
    if (applyScopeFilters) {
      const accessibleCompanyRoles = applyAccessibleRoleFiltering
        ? await loadDirectRemoteCompanyRoles()
        : null;
      const filteredReferences = accessibleCompanyRoles
        ? filterReferencesForAccessibleCompanyRoles(remoteReferences ?? [], accessibleCompanyRoles)
        : (remoteReferences ?? []);
      return dedupeReferencesByIdForSourceMode(filteredReferences, sourceMode);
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
  }, [effectiveActiveAccess, shouldUseBootstrapOnlyReferences, sourceMode]);

  const refreshWorkspaces = useCallback(async () => {
    if (shouldUseBootstrapOnlyReferences) {
      const bootstrapReferences = includeActiveAccessReference([], effectiveActiveAccess);
      lastLoadedWorkspaceReferencesCache = bootstrapReferences;
      setReferences(bootstrapReferences);
      setHasLoadedReferences(true);
      return;
    }
    setRefreshing(true);

    try {
      if (shouldUseBareDeviceLocalWorkspaceFetch()) {
        const localRefreshResponse = (await fetchDirectLocalJson(
          '/system/package-resources/references/refresh',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              all: true,
              applyUpdates: true,
            }),
          }
        )) as AglitReferenceSyncResponse | null;
        if (localRefreshResponse?.success === false) {
          throw new Error(localRefreshResponse.error || 'Failed to refresh local workspaces.');
        }
      }
      const applyScopeFilters = shouldUseDirectRemoteReferenceFetch();
      const scopeFilters = applyScopeFilters
        ? buildScopeFilterPayloadFromActiveAccess(effectiveActiveAccess)
        : {};
      if (applyScopeFilters) {
        const synced = await syncDirectRemoteReferences(scopeFilters);
        if (!synced) {
          throw new Error('Failed to sync remote workspaces.');
        }
      } else if (!shouldUseBareDeviceLocalWorkspaceFetch()) {
        const localRefreshResponse = await typedApi.call<AglitReferenceSyncResponse>({
          method: 'POST',
          path: '/system/package-resources/references/refresh',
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

      const [referencesResult, agentsResult] = await Promise.allSettled([
        loadReferences(),
        shouldSkipAgentRefreshForRemoteWorkspaceBootstrap()
          ? Promise.resolve(undefined)
          : refreshAgents(),
      ]);

      if (referencesResult.status === 'fulfilled') {
        lastLoadedWorkspaceReferencesCache = referencesResult.value;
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
        lastLoadedWorkspaceReferencesCache = fallbackReferences;
        setReferences(fallbackReferences);
      } catch {
        // Keep existing references when reload also fails.
      }
    } finally {
      setRefreshing(false);
    }
  }, [
    effectiveActiveAccess,
    loadReferences,
    queryClient,
    refreshAgents,
    shouldUseBootstrapOnlyReferences,
  ]);

  useEffect(() => {
    let cancelled = false;
    const loadWorkspaceReferences = async () => {
      if (!hasLoadedReferences && lastLoadedWorkspaceReferencesCache === null) {
        setLoading(true);
      }
      try {
        const nextReferences = await loadReferences();
        if (!cancelled) {
          lastLoadedWorkspaceReferencesCache = nextReferences;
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
    hasLoadedReferences,
    loadReferences,
    options?.forcedReferenceId,
    refreshAgents,
  ]);

  const rootAgent = useMemo(
    () => agents.find(agent => agent.id === ROOT_AGENT_ID) ?? null,
    [agents]
  );

  const shouldApplyActiveAccessReference = useMemo(() => {
    if (!effectiveActiveAccess) {
      return false;
    }
    if (options?.forcedReferenceId) {
      return true;
    }
    return shouldUseDirectRemoteReferenceFetch();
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
  const forcedReferenceId = options?.forcedReferenceId?.trim() || null;
  const explicitlySelectedWorkspace = useMemo<AglitWorkspace | null>(() => {
    if (forcedReferenceId) {
      return (
        workspaces.find(
          workspace => workspace.kind === 'reference' && workspace.workspaceId === forcedReferenceId
        ) || null
      );
    }

    return workspaces.find(workspace => workspace.id === selectedWorkspaceId) || null;
  }, [forcedReferenceId, selectedWorkspaceId, workspaces]);

  useEffect(() => {
    if (!explicitlySelectedWorkspace) {
      return;
    }
    lastResolvedWorkspaceCache.set(explicitlySelectedWorkspace.id, explicitlySelectedWorkspace);
  }, [explicitlySelectedWorkspace]);

  const stabilizedWorkspaces = useMemo(() => {
    if (forcedReferenceId) {
      return workspaces;
    }

    if (selectedWorkspaceId === DEFAULT_WORKSPACE_ID) {
      return workspaces;
    }

    if (workspaces.some(workspace => workspace.id === selectedWorkspaceId)) {
      return workspaces;
    }

    const cachedWorkspace = lastResolvedWorkspaceCache.get(selectedWorkspaceId);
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
  }, [forcedReferenceId, rootAgent, selectedWorkspaceId, workspaces]);
  const canShowWorkspaceSelector = useMemo(() => {
    if (forcedReferenceId) {
      return false;
    }
    return stabilizedWorkspaces.length > 1;
  }, [forcedReferenceId, stabilizedWorkspaces]);
  const preferredWorkspaceId = useMemo(
    () =>
      getPreferredInitialAglitWorkspaceId(stabilizedWorkspaces, {
        workspaceId: effectiveActiveAccess?.workspaceId,
      }),
    [effectiveActiveAccess?.workspaceId, stabilizedWorkspaces]
  );

  const selectedWorkspace = useMemo<AglitWorkspace>(() => {
    if (forcedReferenceId) {
      return (
        stabilizedWorkspaces.find(
          workspace => workspace.kind === 'reference' && workspace.workspaceId === forcedReferenceId
        ) || stabilizedWorkspaces[0]
      );
    }
    return (
      stabilizedWorkspaces.find(workspace => workspace.id === selectedWorkspaceId) ||
      stabilizedWorkspaces.find(workspace => workspace.id === preferredWorkspaceId) ||
      stabilizedWorkspaces[0] || {
        id: DEFAULT_WORKSPACE_ID,
        kind: 'default',
        label: 'Default',
        primaryAssistantAgentId: ROOT_AGENT_ID,
        primaryAssistantName: 'Lucas',
        primaryAssistantShortDescription:
          'Your desktop AI assistant for work across apps, files, and the web.',
      }
    );
  }, [forcedReferenceId, preferredWorkspaceId, selectedWorkspaceId, stabilizedWorkspaces]);

  useEffect(() => {
    if (forcedReferenceId) {
      return;
    }
    if (loading || !hasLoadedReferences) {
      return;
    }
    const hasSelectedWorkspace = workspaces.some(workspace => workspace.id === selectedWorkspaceId);
    if (!hasSelectedWorkspace) {
      setSelectedWorkspaceId(preferredWorkspaceId, { selectionMode: 'auto' });
      return;
    }
  }, [
    forcedReferenceId,
    hasLoadedReferences,
    loading,
    preferredWorkspaceId,
    selectedWorkspaceId,
    setSelectedWorkspaceId,
    workspaces,
  ]);

  return {
    canShowWorkspaceSelector,
    loading,
    refreshing,
    references: resolvedReferences,
    refreshWorkspaces,
    workspaces: stabilizedWorkspaces,
    selectedWorkspace,
    setSelectedWorkspaceId: setSelectedWorkspaceId,
  };
}
