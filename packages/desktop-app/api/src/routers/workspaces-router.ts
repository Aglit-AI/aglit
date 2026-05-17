import { execFileSync, spawnSync } from 'child_process';
import { createHash, randomUUID } from 'crypto';
import { promises as fs, type Dirent } from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';

import { type AglitWidgetDataDocument, type AglitWidgetDefinition } from '@aglit-ai/types';
import type { Request, Response } from 'express';
import { container } from 'tsyringe';

import { ApiKeyService } from '../services/auth/api-key-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import {
  OAuthStorageHelper,
  type UnifiedOAuthStorage,
} from '../services/core/oauth-storage-schema';
import {
  getManagedResourcesSnapshot,
  invalidateManagedResourcesSnapshotCache,
  listPackageReferences as listEffectivePackageReferences,
} from '../services/workspace/workspace-service';
import {
  createRemotePackageArtifactZip,
  resolveRemoteZipPackageRoots,
} from '../services/package/remote-workspace-package-cache';
import { PersonalizationService } from '../services/home/personalization-service';
import { TaskService } from '../services/task/task-service';
import { LocalToolsProviderService } from '../services/tool/local-tools-provider-service';
import { ToolsProviderService } from '../services/tool/tools-provider-service';
import { BaseRouter, type BaseRouterConfig } from '../utils/base-router';
import {
  buildHomePersonalizationScopeId,
  DEFAULT_HOME_PERSONALIZATION_SCOPE_ID,
} from '../utils/home-personalization-scope';
import { getInternalAdminEmail, isInternalAdminEmail } from '../utils/internal-admin';
import { createDesktopPublicApiClient } from '../utils/public-api-client';
import { resolveToolIcon } from '@aglit-ai/types';
import { UserOAuthRouter } from './user-oauth-router';

const PACKAGE_TRACKING_DATABASE = 'workspaces';
const REFERENCE_KEY_PREFIX = 'reference:';
const DEFAULT_PACKAGE_SLUG = 'default-workspace';
const AGLIT_REFERENCE_API_KEY_NAMESPACE_PREFIX = 'aglit_reference';
const AGLIT_COMPANY_DOMAIN = 'aglit.ai';
const AGLIT_COMPANY_NAME = 'Aglit AI';
const AGLIT_COMPANY_LOGO_URL = 'https://app.aglit.ai/logo.png';
const DEFAULT_PUBLIC_API_BASE_URL = 'https://app.aglit.ai/api';
const MAX_REFERENCE_HISTORY_ENTRIES = 200;
const MAX_GIT_HISTORY_ENTRIES = 50;
const AUTO_REFRESH_MIN_INTERVAL_MS = 60 * 60 * 1000;
const AUTO_REFRESH_TIMER_INTERVAL_MS = 60 * 60 * 1000;
const AUTO_REFRESH_STATE_KEY = '__auto_refresh_state__';
const MAX_REFERENCE_ICON_BYTES = 5 * 1024 * 1024;
const MAX_REFERENCE_BRANDING_ASSET_BYTES = 25 * 1024 * 1024;
const MAX_WIDGET_DATA_BYTES = 2 * 1024 * 1024;
const MAX_WIDGET_MEDIA_BYTES = 25 * 1024 * 1024;
const MAX_REFERENCE_DIFF_BYTES = 512 * 1024;
const SCOPED_COMPANY_ROLES_CACHE_TTL_MS = 5 * 60 * 1000;
const SCOPED_COMPANY_ROLES_ERROR_BACKOFF_MS = 2 * 60 * 1000;
const HTTP_URL_PATTERN = /^https?:\/\//i;
const UNSAFE_URL_SCHEME_PATTERN = /^(?:data|javascript|vbscript|file):/i;
const EMAIL_EXACT_PATTERN_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_DOMAIN_WILDCARD_PATTERN_RE = /^\*@[a-z0-9.-]+\.[a-z]{2,}$/i;
const RESOURCE_SELECTION_KINDS: ReferenceResourceSelectionKind[] = [
  'agents',
  'tasks',
  'customTools',
  'skills',
  'widgets',
  'browserProfiles',
  'containerProfiles',
  'desktopAppProfiles',
];

const COMPANY_NAME_OVERRIDES_BY_ID: Record<string, string> = {
  'meridian.ai': 'Meridian AI',
};

const PRIMARY_ASSISTANT_NAME_OVERRIDES_BY_SLUG: Record<string, string> = {
  'handshake-aglit': 'Handy',
};

const readTaskPreviewString = (
  record: Record<string, unknown> | null | undefined,
  key: string
): string | undefined => {
  const value = record?.[key];
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const extractTaskPreviewMetadata = (
  task: Record<string, unknown>
): { title?: string; description?: string; imageUrl?: string } => {
  const topLevelPreview =
    task.preview && typeof task.preview === 'object'
      ? (task.preview as Record<string, unknown>)
      : null;
  const sequence =
    task.sequence && typeof task.sequence === 'object'
      ? (task.sequence as Record<string, unknown>)
      : null;
  const tool =
    sequence?.tool && typeof sequence.tool === 'object'
      ? (sequence.tool as Record<string, unknown>)
      : null;
  const config =
    tool?.config && typeof tool.config === 'object'
      ? (tool.config as Record<string, unknown>)
      : null;
  const metadata =
    config?.metadata && typeof config.metadata === 'object'
      ? (config.metadata as Record<string, unknown>)
      : null;
  const preview =
    topLevelPreview ??
    (metadata?.uiPreview && typeof metadata.uiPreview === 'object'
      ? (metadata.uiPreview as Record<string, unknown>)
      : null);

  return {
    title: readTaskPreviewString(preview, 'title'),
    description:
      readTaskPreviewString(preview, 'subtitle') || readTaskPreviewString(preview, 'source'),
    imageUrl: readTaskPreviewString(preview, 'imageUrl'),
  };
};

const extractTaskWorkspaceId = (task: Record<string, unknown>): string | null => {
  const managedSource =
    task.managedSource && typeof task.managedSource === 'object'
      ? (task.managedSource as Record<string, unknown>)
      : null;
  const directWorkspaceId = readTaskPreviewString(managedSource, 'workspaceId');
  if (directWorkspaceId) {
    return directWorkspaceId;
  }
  const sourceUrl =
    typeof task.managedSourceUrl === 'string' && task.managedSourceUrl.trim().length > 0
      ? task.managedSourceUrl.trim()
      : typeof managedSource?.sourceUrl === 'string' && managedSource.sourceUrl.trim().length > 0
        ? managedSource.sourceUrl.trim()
        : '';
  if (!sourceUrl) {
    return null;
  }
  try {
    const url = new URL(sourceUrl);
    const workspaceId = url.searchParams.get('workspaceId')?.trim();
    return workspaceId && workspaceId.length > 0 ? workspaceId : null;
  } catch {
    return null;
  }
};

const resolveTaskRailImageUrl = (task: Record<string, unknown>): string | undefined => {
  const preview = extractTaskPreviewMetadata(task);
  if (preview.imageUrl) {
    return preview.imageUrl;
  }
  const taskWorkspaceId = extractTaskWorkspaceId(task);
  if (taskWorkspaceId) {
    return `/remote-access/api/workspaces/${encodeURIComponent(taskWorkspaceId)}/icon`;
  }

  const sequence =
    task.sequence && typeof task.sequence === 'object'
      ? (task.sequence as Record<string, unknown>)
      : null;
  const tool =
    sequence?.tool && typeof sequence.tool === 'object'
      ? (sequence.tool as Record<string, unknown>)
      : null;
  const config =
    tool?.config && typeof tool.config === 'object'
      ? (tool.config as Record<string, unknown>)
      : null;
  const metadata =
    config?.metadata && typeof config.metadata === 'object'
      ? (config.metadata as Record<string, unknown>)
      : null;
  const toolId =
    typeof config?.toolId === 'string' && config.toolId.trim().length > 0
      ? config.toolId.trim()
      : typeof tool?.id === 'string' && tool.id.trim().length > 0
        ? tool.id.trim()
        : 'task';
  const resolvedIcon = resolveToolIcon(toolId, metadata);
  if (typeof resolvedIcon !== 'string') {
    return undefined;
  }
  const trimmedIcon = resolvedIcon.trim();
  if (!trimmedIcon) {
    return undefined;
  }
  if (
    trimmedIcon.startsWith('data:') ||
    trimmedIcon.startsWith('http://') ||
    trimmedIcon.startsWith('https://') ||
    trimmedIcon.startsWith('file://') ||
    trimmedIcon.startsWith('/')
  ) {
    return trimmedIcon;
  }
  return undefined;
};

async function refreshManagedToolRuntimeCaches(
  storageManager: FileStorageManager,
  reason: string
): Promise<void> {
  try {
    const localToolsProvider =
      container.resolve<LocalToolsProviderService>(LocalToolsProviderService);
    const toolsProvider = container.resolve<ToolsProviderService>(ToolsProviderService);
    invalidateManagedResourcesSnapshotCache(storageManager);
    localToolsProvider.reloadActionToolRoots(reason);
    toolsProvider.invalidateToolCache();
    await toolsProvider.refreshToolCache();
  } catch (error) {
    console.warn(
      `[WorkspaceRouter] Failed to refresh managed tool runtime caches (${reason}):`,
      error
    );
  }
}

function formatManagedResourceConflictMessage(
  conflicts: Array<{
    resourceType: string;
    resourceId: string;
    keptReferenceId: string;
    discardedReferenceId: string;
  }>
): string {
  const uniqueConflicts = Array.from(
    new Map(
      conflicts.map(conflict => [
        `${conflict.resourceType}:${conflict.resourceId}:${conflict.keptReferenceId}:${conflict.discardedReferenceId}`,
        conflict,
      ])
    ).values()
  );
  const preview = uniqueConflicts
    .slice(0, 5)
    .map(
      conflict =>
        `${conflict.resourceType} \`${conflict.resourceId}\` (${conflict.keptReferenceId} vs ${conflict.discardedReferenceId})`
    )
    .join(', ');
  const remainingCount = uniqueConflicts.length - Math.min(uniqueConflicts.length, 5);
  const suffix = remainingCount > 0 ? `, plus ${remainingCount} more` : '';
  return `Conflicting managed resource ids detected. Resolve duplicate ids before refreshing: ${preview}${suffix}.`;
}

async function ensureNoManagedResourceConflicts(storageManager: FileStorageManager): Promise<void> {
  const snapshot = await getManagedResourcesSnapshot(storageManager, { bustCache: true });
  if (snapshot.conflicts.length === 0) {
    return;
  }
  throw new Error(formatManagedResourceConflictMessage(snapshot.conflicts));
}

type SourceMode = 'manifest' | 'defaults';
type UpdatePreference = 'manual' | 'latest';
type ReferenceSourceType = 'local_path' | 'zip_url' | 'package';

interface ScopedCompanyRolesCacheEntry {
  roles: CompanyRolePayload[];
  expiresAt: number;
}

interface WebsiteBrandingBackground {
  path: string;
  sourceUrl?: string;
}

interface WebsiteBrandingFont {
  family: string;
  weight?: string;
  style?: string;
  path: string;
  sourceUrl?: string;
}

interface WebsiteBrandingConfig {
  capturedAt?: string;
  sourcePageUrl?: string;
  brandColors?: {
    primary?: string;
    secondary?: string;
    accent?: string;
    textOnPrimary?: string;
  };
  background?: WebsiteBrandingBackground;
  fonts?: WebsiteBrandingFont[];
}

interface PackageResourceManifest {
  workspaceId?: string;
  slug: string;
  version?: string;
  displayName?: string;
  companyId: string;
  companyName: string;
  remoteAccessAllowedEmailPatterns?: string[];
  organizationId?: string;
  teamId?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  primaryAssistantAgentId?: string;
  primaryAssistantName?: string;
  primaryAssistantShortDescription?: string;
  primaryAssistantExamplePhrases?: string[];
  websiteBranding?: WebsiteBrandingConfig;
  resources: {
    agents: Array<Record<string, unknown>>;
    tasks: Array<Record<string, unknown>>;
    customTools: Array<Record<string, unknown>>;
    skills: Array<Record<string, unknown>>;
    widgets: AglitWidgetDefinition[];
    browserProfiles: Array<Record<string, unknown>>;
    containerProfiles: Array<Record<string, unknown>>;
    desktopAppProfiles: Array<Record<string, unknown>>;
  };
}

interface LoadedPackageContext {
  packageRoot: string;
  defaultsRoot: string;
  manifest: PackageResourceManifest;
  source: SourceMode;
}

const scopedCompanyRolesCache = new Map<string, ScopedCompanyRolesCacheEntry>();

function buildScopedCompanyRolesCacheKey(session: {
  accessToken?: string | null;
  email?: string | null;
}): string | null {
  const accessToken = toOptionalTrimmedString(session.accessToken);
  if (!accessToken) {
    return null;
  }
  const email = toOptionalTrimmedString(session.email)?.toLowerCase() || 'unknown';
  const tokenDigest = createHash('sha256').update(accessToken).digest('hex').slice(0, 16);
  return `${email}:${tokenDigest}`;
}

function isPackageManifestExportCandidate(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  const slug = toOptionalTrimmedString(candidate.slug);
  const companyId = toOptionalTrimmedString(candidate.companyId);
  const companyName = toOptionalTrimmedString(candidate.companyName);
  const resources =
    candidate.resources && typeof candidate.resources === 'object'
      ? (candidate.resources as Record<string, unknown>)
      : null;

  return Boolean(slug && companyId && companyName && resources);
}

function selectManifestExport(
  moduleExports: Record<string, unknown>
): Record<string, unknown> | undefined {
  const preferredCandidates = [
    moduleExports.DEFAULT_WORKSPACE_PACKAGE,
    moduleExports.AGLIT_AGLIT_PACKAGE,
    moduleExports.default,
  ];
  for (const candidate of preferredCandidates) {
    if (isPackageManifestExportCandidate(candidate)) {
      return candidate;
    }
  }

  for (const candidate of Object.values(moduleExports)) {
    if (isPackageManifestExportCandidate(candidate)) {
      return candidate;
    }
  }

  return undefined;
}

interface PackageReferenceRecord {
  id: string;
  slug: string;
  displayName?: string;
  packageName?: string;
  repositoryUrl?: string;
  sourceType: ReferenceSourceType;
  sourcePath?: string;
  sourceReference?: string;
  packageRoot?: string;
  defaultsRoot?: string;
  clonePath?: string;
  origin?: 'local' | 'server';
  version?: string;
  source?: SourceMode;
  updatePreference: UpdatePreference;
  enabled: boolean;
  lastCheckedAt: string;
  lastSyncedAt: string;
  lastModifiedAt?: string;
  contentHash: string;
  counts: {
    agents: number;
    tasks: number;
    browserProfiles: number;
    terminalProfiles: number;
    desktopAppProfiles: number;
    customTools: number;
    skills?: number;
    widgets?: number;
  };
  lastError?: string;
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
  primaryAssistantAgentId?: string;
  primaryAssistantName?: string;
  primaryAssistantShortDescription?: string;
  primaryAssistantExamplePhrases?: string[];
  websiteBranding?: WebsiteBrandingConfig;
  resourceSelection?: ReferenceResourceSelection;
  lastPublishedAt?: string;
  lastPublishedContentHash?: string;
  lastPublishedResourceDigest?: ReferenceResourceDigest;
  changeHistory?: ReferenceChangeEntry[];
}

interface ReferenceChangeEntry {
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  summary: string;
  changedFields: string[];
}

const normalizePrimaryAssistantExamplePhrases = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map(entry => {
      if (typeof entry === 'string') {
        return entry.trim();
      }
      if (
        entry &&
        typeof entry === 'object' &&
        typeof (entry as { phrase?: unknown }).phrase === 'string'
      ) {
        return (entry as { phrase: string }).phrase.trim();
      }
      return '';
    })
    .filter(Boolean);
};

const normalizeRemoteAccessAllowedEmailPatterns = (
  value: unknown,
  _companyId?: string
): string[] => {
  const unique = new Set<string>();
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry !== 'string') {
        continue;
      }
      const normalized = entry.trim().toLowerCase();
      if (!normalized) {
        continue;
      }
      if (
        !EMAIL_EXACT_PATTERN_RE.test(normalized) &&
        !EMAIL_DOMAIN_WILDCARD_PATTERN_RE.test(normalized)
      ) {
        continue;
      }
      unique.add(normalized);
    }
  }

  return Array.from(unique);
};

const normalizeWebsiteBranding = (value: unknown): WebsiteBrandingConfig | undefined => {
  if (!value || typeof value !== 'object') {
    return undefined;
  }

  const record = toRecord(value);
  if (!record) {
    return undefined;
  }

  const capturedAt = toOptionalTrimmedString(record.capturedAt);
  const sourcePageUrl = toOptionalTrimmedString(record.sourcePageUrl);
  const brandColorsRecord = toRecord(record.brandColors);
  const brandColors = brandColorsRecord
    ? {
        ...(toOptionalTrimmedString(brandColorsRecord.primary)
          ? { primary: toOptionalTrimmedString(brandColorsRecord.primary) }
          : {}),
        ...(toOptionalTrimmedString(brandColorsRecord.secondary)
          ? { secondary: toOptionalTrimmedString(brandColorsRecord.secondary) }
          : {}),
        ...(toOptionalTrimmedString(brandColorsRecord.accent)
          ? { accent: toOptionalTrimmedString(brandColorsRecord.accent) }
          : {}),
        ...(toOptionalTrimmedString(brandColorsRecord.textOnPrimary)
          ? { textOnPrimary: toOptionalTrimmedString(brandColorsRecord.textOnPrimary) }
          : {}),
      }
    : undefined;
  const backgroundRecord = toRecord(record.background);
  const backgroundPath = toOptionalTrimmedString(backgroundRecord?.path);
  const backgroundSourceUrl = toOptionalTrimmedString(backgroundRecord?.sourceUrl);
  const background =
    backgroundPath && !UNSAFE_URL_SCHEME_PATTERN.test(backgroundPath)
      ? {
          path: backgroundPath,
          ...(backgroundSourceUrl ? { sourceUrl: backgroundSourceUrl } : {}),
        }
      : undefined;

  const fonts = Array.isArray(record.fonts)
    ? record.fonts
        .map(entry => {
          const fontRecord = toRecord(entry);
          if (!fontRecord) {
            return null;
          }
          const family = toOptionalTrimmedString(fontRecord.family);
          const pathValue = toOptionalTrimmedString(fontRecord.path);
          if (!family || !pathValue || UNSAFE_URL_SCHEME_PATTERN.test(pathValue)) {
            return null;
          }
          const weight = toOptionalTrimmedString(fontRecord.weight);
          const style = toOptionalTrimmedString(fontRecord.style);
          const sourceUrl = toOptionalTrimmedString(fontRecord.sourceUrl);
          return {
            family,
            path: pathValue,
            ...(weight ? { weight } : {}),
            ...(style ? { style } : {}),
            ...(sourceUrl ? { sourceUrl } : {}),
          } satisfies WebsiteBrandingFont;
        })
        .filter((entry): entry is WebsiteBrandingFont => Boolean(entry))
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

const resolveManifestPrimaryAssistantExamplePhrases = (
  manifest: PackageResourceManifest
): string[] => {
  if (Array.isArray(manifest.primaryAssistantExamplePhrases)) {
    const normalized = normalizePrimaryAssistantExamplePhrases(
      manifest.primaryAssistantExamplePhrases
    );
    if (normalized.length > 0) {
      return normalized;
    }
  }

  const explicitAgentId = toOptionalTrimmedString(manifest.primaryAssistantAgentId);
  const agents = Array.isArray(manifest.resources.agents) ? manifest.resources.agents : [];
  const candidateAgent =
    (explicitAgentId
      ? agents.find(rawAgent => {
          const agentRecord = toRecord(rawAgent);
          return toOptionalTrimmedString(agentRecord?.id) === explicitAgentId;
        })
      : null) || agents[0];

  const agentRecord = toRecord(candidateAgent);
  if (!agentRecord) {
    return [];
  }

  return normalizePrimaryAssistantExamplePhrases(agentRecord.examplePhrases);
};

type ReferenceHistorySource = 'local' | 'server_audit' | 'git';

interface UnifiedReferenceHistoryEntry extends ReferenceChangeEntry {
  source: ReferenceHistorySource;
  actorEmail?: string;
  actorUserId?: string;
  commitHash?: string;
  commitShortHash?: string;
}

interface ServerReferenceAuditEntry {
  id: string;
  timestamp: string;
  action: string;
  summary: string;
  changedFields?: string[];
  actorUserId?: string;
  actorEmail?: string;
}

interface ScopedReferencePayload {
  id?: string;
  scopeType: 'company' | 'organization' | 'team';
  scopeId: string;
  sourceType: ReferenceSourceType;
  source: string;
  slug?: string;
  displayName?: string;
  version?: string;
  checksum?: string;
  enabled?: boolean;
  metadata?: Record<string, unknown>;
}

interface SyncServerReferencesResult {
  references: PackageReferenceRecord[];
  fetched: number;
  created: number;
  updated: number;
}

interface RefreshReferenceResult {
  workspaceId: string;
  slug: string;
  changed: boolean;
  applied: boolean;
  removed?: boolean;
  latestVersion?: string;
  latestHash?: string;
  lastModifiedAt?: string;
  counts: PackageReferenceRecord['counts'];
  error?: string;
}

interface PackageAutoRefreshState {
  lastRunAt?: string;
  lastSuccessfulRunAt?: string;
  lastRunError?: string;
}

export interface PackageAutoRefreshRunResult {
  ran: boolean;
  skippedReason?: 'recently_ran';
  syncedServerReferences: number;
  checkedReferences: number;
  changedReferences: number;
  appliedUpdates: number;
}

interface ReferenceResourceSummary {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  examplePhrases?: string[];
  readOnly: true;
  selected: boolean;
}

interface ReferenceResourceGroups {
  agents: ReferenceResourceSummary[];
  tasks: ReferenceResourceSummary[];
  customTools: ReferenceResourceSummary[];
  skills: ReferenceResourceSummary[];
  widgets: ReferenceResourceSummary[];
  browserProfiles: ReferenceResourceSummary[];
  containerProfiles: ReferenceResourceSummary[];
  desktopAppProfiles: ReferenceResourceSummary[];
}

type ReferenceResourceSelectionKind =
  | 'agents'
  | 'tasks'
  | 'customTools'
  | 'skills'
  | 'widgets'
  | 'browserProfiles'
  | 'containerProfiles'
  | 'desktopAppProfiles';

type ReferenceResourceSelection = Partial<Record<ReferenceResourceSelectionKind, string[]>>;

interface ReferenceDigestResourceEntry {
  id: string;
  name?: string;
  hash: string;
}

interface ReferenceResourceDigest {
  hash: string;
  generatedAt: string;
  selectionHash: string;
  resources: Record<ReferenceResourceSelectionKind, ReferenceDigestResourceEntry[]>;
}

interface HomeWidgetItem {
  id: string;
  name: string;
  description?: string;
  primitive: string;
  icon?: string;
  iconUrl?: string;
  dataFilePath: string;
  updateTaskId?: string;
  refreshIntervalMinutes?: number;
  staleAfterMinutes?: number;
  order?: number;
  enabled?: boolean;
  tags?: string[];
  readOnly: true;
  managedSource: Record<string, unknown>;
  managedSourceUrl?: string;
  data: AglitWidgetDataDocument | null;
  dataError?: string;
  media?: Array<{
    id: string;
    label?: string;
    type?: string;
    url: string;
    mimeType?: string;
    description?: string;
    thumbnailUrl?: string;
  }>;
}

export interface WorkspaceRouterDependencies {
  storageManager?: FileStorageManager;
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function normalizeResourceId(raw: string | undefined, fallback: string): string {
  const candidate = (raw ?? '').trim();
  if (!candidate) {
    return fallback;
  }
  const normalized = candidate
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || fallback;
}

function canonicalizeManagedResourceId(raw: string | undefined, fallback: string): string {
  const candidate = toTrimmedString(raw);
  if (!candidate) {
    return normalizeResourceId(undefined, fallback);
  }
  const legacyScopedMatch = /^ws_[a-z0-9]+-(.+)$/i.exec(candidate);
  return normalizeResourceId(legacyScopedMatch?.[1] || candidate, fallback);
}

function buildWorkspaceScopedResourceId(
  _workspaceId: string,
  originalId: string,
  fallbackId: string
): string {
  return canonicalizeManagedResourceId(originalId, fallbackId);
}

function scopeReferencePrimaryAssistantAgentId(
  _workspaceId: string,
  agentId: string | undefined
): string | undefined {
  const trimmedAgentId = toTrimmedString(agentId);
  if (!trimmedAgentId) {
    return undefined;
  }
  return canonicalizeManagedResourceId(trimmedAgentId, 'agent');
}

function normalizeSelectionIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const normalized = value
    .map(entry => (typeof entry === 'string' ? normalizeResourceId(entry, '') : ''))
    .filter(Boolean);
  return Array.from(new Set(normalized)).sort((left, right) => left.localeCompare(right));
}

function normalizeReferenceResourceSelection(
  value: unknown
): ReferenceResourceSelection | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const normalized: ReferenceResourceSelection = {};
  for (const kind of RESOURCE_SELECTION_KINDS) {
    if (kind in record) {
      normalized[kind] = normalizeSelectionIds(record[kind]);
    }
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

function getSelectionSet(
  selection: ReferenceResourceSelection | undefined,
  kind: ReferenceResourceSelectionKind
): Set<string> | null {
  if (!selection || !(kind in selection)) {
    return null;
  }
  const ids = Array.isArray(selection[kind]) ? selection[kind] : [];
  return new Set(ids);
}

function stableSerialize(value: unknown): string {
  const seen = new WeakSet<object>();
  const normalize = (entry: unknown): unknown => {
    if (Array.isArray(entry)) {
      return entry.map(item => normalize(item));
    }
    if (!entry || typeof entry !== 'object') {
      return entry;
    }
    if (seen.has(entry as object)) {
      return null;
    }
    seen.add(entry as object);
    const record = entry as Record<string, unknown>;
    const output: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort((left, right) => left.localeCompare(right))) {
      output[key] = normalize(record[key]);
    }
    return output;
  };
  return JSON.stringify(normalize(value));
}

function hashSerialized(value: unknown): string {
  return createHash('sha256').update(stableSerialize(value)).digest('hex');
}

function computeSelectionHash(selection: ReferenceResourceSelection | undefined): string {
  return hashSerialized(selection || {});
}

function deriveTaskTemplateId(taskRecord: Record<string, unknown>, index: number): string {
  const explicitTaskId =
    typeof taskRecord.id === 'string' && taskRecord.id.trim().length > 0
      ? taskRecord.id.trim()
      : undefined;
  if (explicitTaskId) {
    return normalizeResourceId(explicitTaskId, `task-${index + 1}`);
  }

  const sequence = taskRecord.sequence as Record<string, unknown> | undefined;
  const toolNode = sequence?.tool as Record<string, unknown> | undefined;
  const nodeId =
    typeof toolNode?.id === 'string' && toolNode.id.trim().length > 0 ? toolNode.id.trim() : '';
  if (nodeId) {
    return normalizeResourceId(nodeId.replace(/^task-node-/, ''), `task-${index + 1}`);
  }

  const taskName =
    typeof taskRecord.name === 'string' && taskRecord.name.trim().length > 0
      ? taskRecord.name.trim()
      : '';
  if (taskName) {
    return normalizeResourceId(taskName, `task-${index + 1}`);
  }

  return `task-${index + 1}`;
}

function deriveSkillTemplateId(skillRecord: Record<string, unknown>, index: number): string {
  const explicitSkillId =
    typeof skillRecord.id === 'string' && skillRecord.id.trim().length > 0
      ? skillRecord.id.trim()
      : undefined;
  if (explicitSkillId) {
    return normalizeResourceId(explicitSkillId, `skill-${index + 1}`);
  }

  const skillName =
    typeof skillRecord.name === 'string' && skillRecord.name.trim().length > 0
      ? skillRecord.name.trim()
      : '';
  if (skillName) {
    return normalizeResourceId(skillName, `skill-${index + 1}`);
  }

  return `skill-${index + 1}`;
}

function normalizeTasks(rawTasks: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(rawTasks)) {
    return [];
  }

  return rawTasks
    .map((rawTask, index) => {
      if (!rawTask || typeof rawTask !== 'object') {
        return null;
      }

      const record = rawTask as Record<string, unknown>;
      const hasTaskEnvelope = record.task && typeof record.task === 'object';

      const taskRecord = hasTaskEnvelope
        ? (record.task as Record<string, unknown>)
        : (record as Record<string, unknown>);

      const taskIdInput =
        typeof record.id === 'string' && record.id.trim().length > 0
          ? record.id
          : hasTaskEnvelope
            ? undefined
            : typeof taskRecord.id === 'string'
              ? (taskRecord.id as string)
              : undefined;

      const normalizedTaskId = normalizeResourceId(
        taskIdInput,
        deriveTaskTemplateId(taskRecord, index)
      );
      const normalizedTaskRecord = deepClone(taskRecord);
      normalizedTaskRecord.id = normalizedTaskId;

      return normalizedTaskRecord;
    })
    .filter((entry): entry is Record<string, unknown> => entry !== null);
}

function normalizeSkills(rawSkills: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(rawSkills)) {
    return [];
  }

  return rawSkills
    .map((rawSkill, index) => {
      if (!rawSkill || typeof rawSkill !== 'object') {
        return null;
      }
      const skillRecord = deepClone(rawSkill as Record<string, unknown>);
      const normalizedId = normalizeResourceId(
        typeof skillRecord.id === 'string' ? skillRecord.id : undefined,
        deriveSkillTemplateId(skillRecord, index)
      );
      skillRecord.id = normalizedId;
      return skillRecord;
    })
    .filter((entry): entry is Record<string, unknown> => entry !== null);
}

function normalizeWidgets(rawWidgets: unknown): AglitWidgetDefinition[] {
  if (!Array.isArray(rawWidgets)) {
    return [];
  }

  return rawWidgets
    .map((rawWidget, index) => {
      if (!rawWidget || typeof rawWidget !== 'object') {
        return null;
      }
      const widgetRecord = deepClone(rawWidget as Record<string, unknown>);
      const fallbackId = `widget-${index + 1}`;
      const id = normalizeResourceId(
        typeof widgetRecord.id === 'string' ? widgetRecord.id : undefined,
        fallbackId
      );
      const name =
        typeof widgetRecord.name === 'string' && widgetRecord.name.trim().length > 0
          ? widgetRecord.name.trim()
          : id;
      const primitive =
        typeof widgetRecord.primitive === 'string' ? widgetRecord.primitive.trim() : '';
      const dataFilePath =
        typeof widgetRecord.dataFilePath === 'string' ? widgetRecord.dataFilePath.trim() : '';
      if (!primitive || !dataFilePath) {
        return null;
      }

      return {
        ...(widgetRecord as unknown as AglitWidgetDefinition),
        id,
        name,
        primitive: primitive as AglitWidgetDefinition['primitive'],
        dataFilePath,
      };
    })
    .filter((entry): entry is AglitWidgetDefinition => entry !== null);
}

function toRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function toTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function createGeneratedReferenceId(): string {
  return `ws_${randomUUID().replace(/-/g, '')}`;
}

function createDeterministicReferenceIdFromSeed(seed: string): string {
  return `ws_${createHash('sha256').update(seed).digest('hex').slice(0, 32)}`;
}

function resolvePinnedWorkspaceIdFromManifest(
  manifest: Pick<PackageResourceManifest, 'workspaceId' | 'slug' | 'companyId'>
): string | undefined {
  const explicitWorkspaceId = toOptionalTrimmedString(manifest.workspaceId);
  if (explicitWorkspaceId) {
    return explicitWorkspaceId;
  }

  const normalizedSlug = toOptionalTrimmedString(manifest.slug);
  const normalizedCompanyId = toOptionalTrimmedString(manifest.companyId);
  if (!normalizedSlug || !normalizedCompanyId) {
    return undefined;
  }

  return `${createHash('sha256')
    .update(
      `enterprise-workspace:${normalizedSlug.toLowerCase()}:${normalizedCompanyId.toLowerCase()}`
    )
    .digest('hex')
    .slice(0, 32)}`;
}

function expandHomePath(inputPath: string): string {
  if (!inputPath.startsWith('~/')) {
    return inputPath;
  }
  const homeDir = process.env.HOME;
  if (!homeDir) {
    return inputPath;
  }
  return path.join(homeDir, inputPath.slice(2));
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function getLegacySplitPackageRelativeCandidates(packageBasename: string): string[] {
  switch (packageBasename) {
    case 'handshake-workspace':
      return ['joinhandshake-workspace/packages/handshake-workspace'];
    case 'meridian-workspace':
      return ['meridian-ai-workspace/packages/meridian-workspace'];
    default:
      return [];
  }
}

async function resolveLegacySplitPackageCandidate(candidatePath: string): Promise<string | null> {
  const trimmedCandidate = candidatePath.trim();
  if (!trimmedCandidate) {
    return null;
  }

  const packageBasename = path.basename(trimmedCandidate);
  const relativeCandidates = getLegacySplitPackageRelativeCandidates(packageBasename);
  if (relativeCandidates.length === 0) {
    return null;
  }

  const searchRoots: string[] = [];
  let currentDir = process.cwd();
  for (let depth = 0; depth < 6; depth += 1) {
    if (!searchRoots.includes(currentDir)) {
      searchRoots.push(currentDir);
    }
    const parentDir = path.dirname(currentDir);
    if (!searchRoots.includes(parentDir)) {
      searchRoots.push(parentDir);
    }
    if (parentDir === currentDir) {
      break;
    }
    currentDir = parentDir;
  }

  const homeDir = process.env.HOME || process.env.USERPROFILE || '';
  if (homeDir) {
    const homeProjectsDir = path.join(homeDir, 'Projects');
    if (!searchRoots.includes(homeProjectsDir)) {
      searchRoots.push(homeProjectsDir);
    }
  }

  for (const searchRoot of searchRoots) {
    for (const relativeCandidate of relativeCandidates) {
      const resolvedCandidate = path.resolve(searchRoot, relativeCandidate);
      if (await pathExists(resolvedCandidate)) {
        return resolvedCandidate;
      }
    }
  }

  return null;
}

async function resolvePackageRootsFromCandidate(
  candidatePath: string
): Promise<{ packageRoot: string; defaultsRoot: string } | null> {
  const resolvedCandidate = path.resolve(expandHomePath(candidatePath.trim()));
  if (!(await pathExists(resolvedCandidate))) {
    const relocatedCandidate = await resolveLegacySplitPackageCandidate(resolvedCandidate);
    if (!relocatedCandidate) {
      return null;
    }
    return resolvePackageRootsFromCandidate(relocatedCandidate);
  }

  const stats = await fs.stat(resolvedCandidate);

  if (stats.isFile()) {
    const basename = path.basename(resolvedCandidate).toLowerCase();
    if (basename === 'package.json' || basename === 'metadata.json') {
      return resolvePackageRootsFromCandidate(path.dirname(resolvedCandidate));
    }
    return null;
  }

  const packageRoot = resolvedCandidate;
  const defaultsFromRoot = path.join(packageRoot, 'dist', 'defaults');
  if (await pathExists(path.join(defaultsFromRoot, 'metadata.json'))) {
    return { packageRoot, defaultsRoot: defaultsFromRoot };
  }

  const metadataPath = path.join(packageRoot, 'metadata.json');
  const agentsPath = path.join(packageRoot, 'agents', 'user-agents.json');
  if ((await pathExists(metadataPath)) && (await pathExists(agentsPath))) {
    const basename = path.basename(packageRoot);
    const parent = path.dirname(packageRoot);
    const parentName = path.basename(parent);
    const inferredPackageRoot =
      basename === 'defaults' && parentName === 'dist' ? path.dirname(parent) : packageRoot;
    return { packageRoot: inferredPackageRoot, defaultsRoot: packageRoot };
  }

  const manifestPath = path.join(packageRoot, 'dist', 'src', 'manifest.js');
  if (await pathExists(manifestPath)) {
    return { packageRoot, defaultsRoot: defaultsFromRoot };
  }

  return null;
}

async function resolvePackageRoots(
  requestedPath?: string
): Promise<{ packageRoot: string; defaultsRoot: string } | null> {
  const candidates: string[] = [];

  if (typeof requestedPath === 'string' && requestedPath.trim().length > 0) {
    candidates.push(requestedPath);
  }

  if (
    typeof process.env.AGLIT_WORKSPACE_PACKAGE_PATH === 'string' &&
    process.env.AGLIT_WORKSPACE_PACKAGE_PATH.trim().length > 0
  ) {
    candidates.push(process.env.AGLIT_WORKSPACE_PACKAGE_PATH);
  }

  candidates.push(path.join(process.cwd(), 'packages', 'default-workspace'));

  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const resolvedPackageJson = require.resolve('@aglit-ai/default-workspace/package.json', {
      paths: [process.cwd()],
    });
    candidates.push(path.dirname(resolvedPackageJson));
  } catch {
    // Ignore module resolution failure and continue.
  }

  for (const candidate of candidates) {
    const resolved = await resolvePackageRootsFromCandidate(candidate);
    if (resolved) {
      return resolved;
    }
  }

  return null;
}

function parsePackageSourceReference(sourceReference: string): string | null {
  const trimmed = sourceReference.trim();
  if (!trimmed.startsWith('package:')) {
    return null;
  }
  const packageName = trimmed.slice('package:'.length).trim();
  return packageName.length > 0 ? packageName : null;
}

async function resolvePackageRootsFromPackageSource(
  sourceReference: string
): Promise<{ packageRoot: string; defaultsRoot: string } | null> {
  const packageName = parsePackageSourceReference(sourceReference);
  if (!packageName) {
    return null;
  }

  if (packageName === '@aglit-ai/default-workspace') {
    return resolvePackageRoots();
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const resolvedPackageJson = require.resolve(`${packageName}/package.json`, {
      paths: [process.cwd()],
    });
    return resolvePackageRootsFromCandidate(path.dirname(resolvedPackageJson));
  } catch {
    const workspacePackageRoot = await findWorkspacePackageRootByName(packageName);
    if (!workspacePackageRoot) {
      return null;
    }
    return resolvePackageRootsFromCandidate(workspacePackageRoot);
  }
}

async function readVersionFromPackageJson(packageRoot: string): Promise<string | undefined> {
  const packageJsonPath = path.join(packageRoot, 'package.json');
  if (!(await pathExists(packageJsonPath))) {
    return undefined;
  }

  try {
    const raw = await fs.readFile(packageJsonPath, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return typeof parsed.version === 'string' && parsed.version.trim().length > 0
      ? parsed.version.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

async function readPackageNameFromPackageJson(packageRoot: string): Promise<string | undefined> {
  const packageJsonPath = path.join(packageRoot, 'package.json');
  if (!(await pathExists(packageJsonPath))) {
    return undefined;
  }

  try {
    const raw = await fs.readFile(packageJsonPath, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return typeof parsed.name === 'string' && parsed.name.trim().length > 0
      ? parsed.name.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

function normalizeRepositoryUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }

  const withoutGitSuffix = trimmed.replace(/\.git$/i, '');
  const sshMatch = withoutGitSuffix.match(/^git@github\.com:(.+)$/i);
  if (sshMatch?.[1]) {
    return `https://github.com/${sshMatch[1]}`;
  }

  const sshProtocolMatch = withoutGitSuffix.match(/^ssh:\/\/git@github\.com\/(.+)$/i);
  if (sshProtocolMatch?.[1]) {
    return `https://github.com/${sshProtocolMatch[1]}`;
  }

  return withoutGitSuffix;
}

async function readRepositoryUrlFromPackageJson(packageRoot: string): Promise<string | undefined> {
  const packageJsonPath = path.join(packageRoot, 'package.json');
  if (!(await pathExists(packageJsonPath))) {
    return undefined;
  }

  try {
    const raw = await fs.readFile(packageJsonPath, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const repository = parsed.repository;
    if (typeof repository === 'string') {
      return normalizeRepositoryUrl(repository);
    }
    if (repository && typeof repository === 'object') {
      return normalizeRepositoryUrl((repository as { url?: unknown }).url);
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function isDiscoverableWorkspaceAglitPackageName(packageName: string): boolean {
  const normalizedPackageName = packageName.trim();
  return (
    normalizedPackageName.startsWith('@aglit-ai/') &&
    normalizedPackageName.endsWith('-workspace') &&
    normalizedPackageName !== '@aglit-ai/template-workspace'
  );
}

async function listWorkspaceAglitPackageRoots(): Promise<
  Array<{ packageName: string; packageRoot: string }>
> {
  const workspacePackagesRoots: string[] = [];
  let currentDir = process.cwd();
  for (let depth = 0; depth < 5; depth += 1) {
    const candidate = path.join(currentDir, 'packages');
    if (!workspacePackagesRoots.includes(candidate) && (await pathExists(candidate))) {
      workspacePackagesRoots.push(candidate);
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      break;
    }
    currentDir = parentDir;
  }

  if (workspacePackagesRoots.length === 0) {
    return [];
  }

  const discovered = new Map<string, { packageName: string; packageRoot: string }>();
  for (const workspacePackagesRoot of workspacePackagesRoots) {
    let entries: Dirent[] = [];
    try {
      entries = await fs.readdir(workspacePackagesRoot, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }

      const packageRoot = path.join(workspacePackagesRoot, entry.name);
      const packageName = await readPackageNameFromPackageJson(packageRoot);
      if (!packageName || !isDiscoverableWorkspaceAglitPackageName(packageName)) {
        continue;
      }

      const roots = await resolvePackageRootsFromCandidate(packageRoot);
      if (!roots) {
        continue;
      }

      discovered.set(normalizePathForComparison(roots.packageRoot), {
        packageName,
        packageRoot: roots.packageRoot,
      });
    }
  }

  return Array.from(discovered.values()).sort((a, b) => a.packageName.localeCompare(b.packageName));
}

async function findWorkspacePackageRootByName(packageName: string): Promise<string | null> {
  const normalizedPackageName = packageName.trim();
  if (!isDiscoverableWorkspaceAglitPackageName(normalizedPackageName)) {
    return null;
  }

  const workspacePackages = await listWorkspaceAglitPackageRoots();
  const matched = workspacePackages.find(entry => entry.packageName === normalizedPackageName);
  return matched?.packageRoot ?? null;
}

async function listSeedableCodeWorkspaceRoots(): Promise<string[]> {
  const discovered = new Map<string, string>();

  for (const entry of await listWorkspaceAglitPackageRoots()) {
    discovered.set(normalizePathForComparison(entry.packageRoot), entry.packageRoot);
  }

  const enterpriseWorkspaceRoots: string[] = [];
  let currentDir = process.cwd();
  for (let depth = 0; depth < 5; depth += 1) {
    const candidate = path.join(
      currentDir,
      'packages',
      'enterprise-workspace',
      'dist',
      'defaults',
      'workspaces'
    );
    if (!enterpriseWorkspaceRoots.includes(candidate) && (await pathExists(candidate))) {
      enterpriseWorkspaceRoots.push(candidate);
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      break;
    }
    currentDir = parentDir;
  }

  for (const enterpriseWorkspaceRoot of enterpriseWorkspaceRoots) {
    let entries: Dirent[] = [];
    try {
      entries = await fs.readdir(enterpriseWorkspaceRoot, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }

      const workspaceRoot = path.join(enterpriseWorkspaceRoot, entry.name);
      const roots = await resolvePackageRootsFromCandidate(workspaceRoot);
      if (!roots) {
        continue;
      }

      discovered.set(normalizePathForComparison(roots.packageRoot), roots.packageRoot);
    }
  }

  return Array.from(discovered.values()).sort((a, b) => a.localeCompare(b));
}

async function seedCodeWorkspaceReferencesIfEmpty(
  storageManager: FileStorageManager
): Promise<number> {
  const existingKeys = await storageManager.list(PACKAGE_TRACKING_DATABASE, REFERENCE_KEY_PREFIX);
  if (existingKeys.length > 0) {
    return 0;
  }

  const workspaceRoots = await listSeedableCodeWorkspaceRoots();
  let seededCount = 0;

  for (const workspaceRoot of workspaceRoots) {
    const context = await loadPackageContext(workspaceRoot);
    if (!context) {
      continue;
    }

    const existing = await findLatestLocalReferenceByPackageRoot(
      storageManager,
      context.packageRoot
    );
    const record = await buildReferenceRecordFromContext(
      context,
      existing?.updatePreference || 'latest',
      existing
    );

    await storageManager.put(
      PACKAGE_TRACKING_DATABASE,
      `${REFERENCE_KEY_PREFIX}${record.id}`,
      record
    );
    seededCount += 1;
  }

  if (seededCount > 0) {
    console.log('[workspaces:seedCodeWorkspaceReferencesIfEmpty] Seeded local code workspaces.', {
      seededCount,
      userDataPath: storageManager.userDataPath,
    });
    await refreshManagedToolRuntimeCaches(storageManager, 'package-references-seed-local-code');
  }

  return seededCount;
}

function isLikelyFilesystemPath(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  return path.isAbsolute(trimmed) || /^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\');
}

async function resolvePublishablePackageSourceFromPath(
  requestedPath: string,
  fallbackSlug?: string
): Promise<string | null> {
  const context = await loadPackageContext(requestedPath);
  if (!context) {
    return null;
  }

  const packageName = await readPackageNameFromPackageJson(context.packageRoot);
  if (packageName) {
    return `package:${packageName}`;
  }

  const normalizedSlug = toOptionalTrimmedString(fallbackSlug) || context.manifest.slug;
  return normalizedSlug ? `package:@aglit-ai/${normalizedSlug}` : null;
}

function resolveGitHubCloneUrls(
  repositoryUrl: string
): { sshUrl: string; httpsUrl: string } | null {
  const normalized = normalizeRepositoryUrl(repositoryUrl);
  if (!normalized) {
    return null;
  }
  try {
    const parsed = new URL(normalized);
    if (parsed.hostname.toLowerCase() !== 'github.com') {
      return null;
    }
    const repoPath = parsed.pathname.replace(/^\/+/, '').replace(/\/+$/, '');
    if (!repoPath) {
      return null;
    }
    return {
      sshUrl: `git@github.com:${repoPath}.git`,
      httpsUrl: `https://github.com/${repoPath}.git`,
    };
  } catch {
    return null;
  }
}

function resolveRepositoryCloneDirectory(
  repositoryUrl: string,
  requestedClonePath?: string
): string | null {
  const explicit = toOptionalTrimmedString(requestedClonePath);
  if (explicit) {
    return path.resolve(explicit);
  }

  const normalized = normalizeRepositoryUrl(repositoryUrl);
  if (!normalized) {
    return null;
  }

  try {
    const parsed = new URL(normalized);
    const repoName = path
      .basename(parsed.pathname || '')
      .replace(/\.git$/i, '')
      .trim();
    if (!repoName) {
      return null;
    }
    const homeDir = process.env.HOME || process.env.USERPROFILE || process.cwd();
    return path.join(homeDir, 'Projects', repoName);
  } catch {
    return null;
  }
}

function runGitCloneCommand(
  repositoryUrl: string,
  clonePath: string
): {
  ok: boolean;
  protocol: 'ssh' | 'https';
  attemptedUrl: string;
  error?: string;
} {
  const cloneUrls = resolveGitHubCloneUrls(repositoryUrl);
  const attempts = cloneUrls
    ? [
        { protocol: 'ssh' as const, url: cloneUrls.sshUrl },
        { protocol: 'https' as const, url: cloneUrls.httpsUrl },
      ]
    : [{ protocol: 'https' as const, url: repositoryUrl }];

  let lastError = 'git clone failed';
  for (const attempt of attempts) {
    const result = spawnSync('git', ['clone', attempt.url, clonePath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (result.status === 0) {
      return {
        ok: true,
        protocol: attempt.protocol,
        attemptedUrl: attempt.url,
      };
    }
    lastError = (result.stderr || result.stdout || '').trim() || lastError;
  }

  return {
    ok: false,
    protocol: attempts[attempts.length - 1]?.protocol || 'https',
    attemptedUrl: attempts[attempts.length - 1]?.url || repositoryUrl,
    error: lastError,
  };
}

async function runLocalPackageBuild(packageRoot: string): Promise<void> {
  const packageJsonPath = path.join(packageRoot, 'package.json');
  if (!(await pathExists(packageJsonPath))) {
    return;
  }

  let hasBuildScript = false;
  try {
    const raw = await fs.readFile(packageJsonPath, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const scripts =
      parsed.scripts && typeof parsed.scripts === 'object'
        ? (parsed.scripts as Record<string, unknown>)
        : null;
    hasBuildScript = typeof scripts?.build === 'string' && scripts.build.trim().length > 0;
  } catch {
    hasBuildScript = false;
  }

  if (!hasBuildScript) {
    return;
  }

  const buildResult = spawnSync('pnpm', ['run', 'build'], {
    cwd: packageRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (buildResult.status !== 0) {
    const output = (buildResult.stderr || buildResult.stdout || '').trim();
    throw new Error(output || `Failed to build package at ${packageRoot}.`);
  }
}

function resolveReferenceClonePath(reference: PackageReferenceRecord): string | undefined {
  const explicitClonePath = toOptionalTrimmedString(reference.clonePath);
  if (explicitClonePath) {
    return explicitClonePath;
  }

  const sourcePath = toOptionalTrimmedString(reference.sourcePath);
  if (sourcePath && isLikelyFilesystemPath(sourcePath)) {
    return sourcePath;
  }

  const packageRoot = toOptionalTrimmedString(reference.packageRoot);
  if (packageRoot && isLikelyFilesystemPath(packageRoot)) {
    return packageRoot;
  }

  return undefined;
}

async function ensureReferenceLocalGitClone(
  reference: PackageReferenceRecord
): Promise<PackageReferenceRecord> {
  const repositoryUrl = normalizeRepositoryUrl(reference.repositoryUrl || '');
  if (!repositoryUrl) {
    return reference;
  }

  const existingClonePath = resolveReferenceClonePath(reference);
  if (existingClonePath && (await pathExists(path.join(existingClonePath, '.git')))) {
    return {
      ...reference,
      clonePath: existingClonePath,
      repositoryUrl,
    };
  }

  const targetClonePath = resolveRepositoryCloneDirectory(repositoryUrl, reference.clonePath);
  if (!targetClonePath) {
    return reference;
  }

  const cloneTargetExists = await pathExists(targetClonePath);
  if (!cloneTargetExists) {
    const cloneResult = runGitCloneCommand(repositoryUrl, targetClonePath);
    if (!cloneResult.ok) {
      return reference;
    }
  } else if (!(await pathExists(path.join(targetClonePath, '.git')))) {
    return reference;
  }

  const context = await loadPackageContext(targetClonePath);
  if (!context) {
    return {
      ...reference,
      clonePath: targetClonePath,
      repositoryUrl,
    };
  }

  const fingerprint = await collectFingerprint(context);
  return {
    ...reference,
    clonePath: targetClonePath,
    packageRoot: context.packageRoot,
    defaultsRoot: context.defaultsRoot,
    sourcePath: context.packageRoot,
    slug: context.manifest.slug || reference.slug,
    displayName: context.manifest.displayName || reference.displayName,
    version: context.manifest.version || reference.version,
    source: context.source,
    counts: buildCounts(context),
    contentHash: fingerprint.contentHash,
    lastModifiedAt: fingerprint.lastModifiedAt,
    repositoryUrl,
  };
}

function summarizeManifestResourceList(
  entries: Array<Record<string, unknown>>,
  fallbackPrefix: string,
  nameKeys: string[] = ['name', 'displayName']
): Array<{ id: string; name?: string }> {
  return entries.map((entry, index) => {
    const id =
      toOptionalTrimmedString(entry.id) ||
      toOptionalTrimmedString(entry.name) ||
      `${fallbackPrefix}-${index + 1}`;
    const name = nameKeys.map(key => toOptionalTrimmedString(entry[key])).find(Boolean);
    return {
      id,
      ...(name ? { name } : {}),
    };
  });
}

function buildComparableManifestSnapshot(
  manifest: PackageResourceManifest
): Record<string, unknown> {
  return {
    slug: manifest.slug,
    displayName: manifest.displayName,
    version: manifest.version,
    companyId: manifest.companyId,
    companyName: manifest.companyName,
    organizationId: manifest.organizationId,
    organizationName: manifest.organizationName,
    teamId: manifest.teamId,
    teamName: manifest.teamName,
    resources: {
      agents: summarizeManifestResourceList(manifest.resources.agents, 'agent'),
      tasks: summarizeManifestResourceList(manifest.resources.tasks, 'task'),
      customTools: summarizeManifestResourceList(manifest.resources.customTools, 'tool'),
      skills: summarizeManifestResourceList(manifest.resources.skills, 'skill'),
      widgets: manifest.resources.widgets.map((widget, index) => ({
        id: toOptionalTrimmedString(widget.id) || `widget-${index + 1}`,
        ...(toOptionalTrimmedString(widget.name)
          ? { name: toOptionalTrimmedString(widget.name) }
          : {}),
      })),
      browserProfiles: summarizeManifestResourceList(
        manifest.resources.browserProfiles,
        'browser-profile'
      ),
      containerProfiles: summarizeManifestResourceList(
        manifest.resources.containerProfiles,
        'container-profile'
      ),
      desktopAppProfiles: summarizeManifestResourceList(
        manifest.resources.desktopAppProfiles,
        'desktop-profile'
      ),
    },
  };
}

async function buildReferenceSnapshotText(
  context: LoadedPackageContext
): Promise<{ packageName?: string; repositoryUrl?: string; text: string }> {
  const packageName = await readPackageNameFromPackageJson(context.packageRoot);
  const repositoryUrl = await readRepositoryUrlFromPackageJson(context.packageRoot);
  return {
    packageName: packageName || undefined,
    repositoryUrl: repositoryUrl || undefined,
    text: JSON.stringify(
      {
        packageName,
        repositoryUrl,
        packageRoot: path.basename(context.packageRoot),
        source: context.source,
        manifest: buildComparableManifestSnapshot(context.manifest),
      },
      null,
      2
    ),
  };
}

async function buildReferenceDiffText(options: {
  userDataPath: string;
  leftLabel: string;
  leftText: string;
  rightLabel: string;
  rightText: string;
}): Promise<string> {
  const diffRoot = path.join(options.userDataPath, 'workspaces', 'diff');
  await fs.mkdir(diffRoot, { recursive: true });
  const tempDir = await fs.mkdtemp(path.join(diffRoot, 'compare-'));
  const leftPath = path.join(tempDir, 'live.json');
  const rightPath = path.join(tempDir, 'dev.json');
  await fs.writeFile(leftPath, options.leftText, 'utf8');
  await fs.writeFile(rightPath, options.rightText, 'utf8');

  try {
    const diffResult = spawnSync(
      'git',
      [
        'diff',
        '--no-index',
        '--minimal',
        '--unified=3',
        `--src-prefix=${options.leftLabel}/`,
        `--dst-prefix=${options.rightLabel}/`,
        leftPath,
        rightPath,
      ],
      {
        encoding: 'utf8',
        maxBuffer: MAX_REFERENCE_DIFF_BYTES,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    const output = (diffResult.stdout || diffResult.stderr || '').trim();
    if (diffResult.status === 0) {
      return '';
    }
    if (diffResult.status === 1 && output) {
      return output;
    }
    throw new Error(output || 'Failed to generate Aglit diff.');
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

function ensureManifestHasCompanyScope(
  manifest: PackageResourceManifest,
  sourceLabel: string
): void {
  const companyId = manifest.companyId.trim();
  const companyName = manifest.companyName.trim();
  if (!companyId || !companyName) {
    throw new Error(
      `Package manifest "${manifest.slug}" is missing required company metadata in ${sourceLabel}. ` +
        'Add companyId and companyName to the package manifest.'
    );
  }
}

async function loadManifestFromDefaults(
  defaultsRoot: string,
  options?: { requireCompany?: boolean }
): Promise<PackageResourceManifest> {
  const requireCompany = options?.requireCompany ?? true;
  const readJson = async (relativePath: string, fallback: unknown) => {
    const absolutePath = path.join(defaultsRoot, relativePath);
    if (!(await pathExists(absolutePath))) {
      return fallback;
    }
    const raw = await fs.readFile(absolutePath, 'utf8');
    return JSON.parse(raw) as unknown;
  };

  const metadata = (await readJson('metadata.json', {})) as Record<string, unknown>;
  const workspaceId = toOptionalTrimmedString(metadata.workspaceId);
  const slug =
    typeof metadata.slug === 'string' && metadata.slug.trim().length > 0
      ? metadata.slug.trim()
      : DEFAULT_PACKAGE_SLUG;
  const companyId = toOptionalTrimmedString(metadata.companyId) || '';
  const companyName = toOptionalTrimmedString(metadata.companyName) || '';
  const remoteAccessAllowedEmailPatterns = normalizeRemoteAccessAllowedEmailPatterns(
    metadata.remoteAccessAllowedEmailPatterns,
    companyId
  );
  const organizationId = toOptionalTrimmedString(metadata.organizationId);
  const teamId = toOptionalTrimmedString(metadata.teamId);
  const organizationName = toOptionalTrimmedString(metadata.organizationName);
  const teamName = toOptionalTrimmedString(metadata.teamName);
  const companyLogoUrl = toOptionalTrimmedString(metadata.companyLogoUrl);
  const primaryAssistantAgentId = toOptionalTrimmedString(metadata.primaryAssistantAgentId);
  const primaryAssistantName = toOptionalTrimmedString(metadata.primaryAssistantName);
  const primaryAssistantShortDescription = toOptionalTrimmedString(
    metadata.primaryAssistantShortDescription
  );
  const primaryAssistantExamplePhrases = normalizePrimaryAssistantExamplePhrases(
    metadata.primaryAssistantExamplePhrases
  );
  const websiteBranding = normalizeWebsiteBranding(metadata.websiteBranding);

  const agents = (await readJson('agents/user-agents.json', [])) as Array<Record<string, unknown>>;
  const tasks = normalizeTasks(await readJson('tasks/tasks.json', []));
  const browserProfiles = (await readJson('browsers/browser-profiles.json', [])) as Array<
    Record<string, unknown>
  >;
  const containerProfiles = (await readJson('terminals/terminal-profiles.json', [])) as Array<
    Record<string, unknown>
  >;
  const desktopAppProfiles = (await readJson(
    'desktop-apps/desktop-app-profiles.json',
    []
  )) as Array<Record<string, unknown>>;
  const customTools = (await readJson('tools/custom-tools.json', [])) as Array<
    Record<string, unknown>
  >;
  const skills = normalizeSkills(await readJson('skills/skills.json', []));
  const widgets = normalizeWidgets(await readJson('widgets/widgets.json', []));

  const manifest: PackageResourceManifest = {
    ...(workspaceId ? { workspaceId } : {}),
    slug,
    version:
      typeof metadata.version === 'string' && metadata.version.trim().length > 0
        ? metadata.version.trim()
        : undefined,
    displayName:
      typeof metadata.displayName === 'string' && metadata.displayName.trim().length > 0
        ? metadata.displayName.trim()
        : undefined,
    companyId,
    companyName,
    ...(remoteAccessAllowedEmailPatterns.length > 0 ? { remoteAccessAllowedEmailPatterns } : {}),
    ...(organizationId ? { organizationId } : {}),
    ...(teamId ? { teamId } : {}),
    ...(organizationName ? { organizationName } : {}),
    ...(teamName ? { teamName } : {}),
    ...(companyLogoUrl ? { companyLogoUrl } : {}),
    ...(primaryAssistantAgentId ? { primaryAssistantAgentId } : {}),
    ...(primaryAssistantName ? { primaryAssistantName } : {}),
    ...(primaryAssistantShortDescription ? { primaryAssistantShortDescription } : {}),
    ...(primaryAssistantExamplePhrases.length > 0 ? { primaryAssistantExamplePhrases } : {}),
    ...(websiteBranding ? { websiteBranding } : {}),
    resources: {
      agents: Array.isArray(agents) ? agents : [],
      tasks,
      customTools: Array.isArray(customTools) ? customTools : [],
      skills,
      widgets,
      browserProfiles: Array.isArray(browserProfiles) ? browserProfiles : [],
      containerProfiles: Array.isArray(containerProfiles) ? containerProfiles : [],
      desktopAppProfiles: Array.isArray(desktopAppProfiles) ? desktopAppProfiles : [],
    },
  };
  if (requireCompany) {
    ensureManifestHasCompanyScope(manifest, 'defaults metadata');
  }
  return manifest;
}

async function loadPackageManifest(
  packageRoot: string,
  defaultsRoot: string
): Promise<{ manifest: PackageResourceManifest; source: SourceMode }> {
  const manifestPath = path.join(packageRoot, 'dist', 'src', 'manifest.js');
  if (await pathExists(manifestPath)) {
    try {
      const manifestUrl = pathToFileURL(manifestPath);
      manifestUrl.searchParams.set('v', Date.now().toString());
      const moduleExports = (await import(manifestUrl.toString())) as Record<string, unknown>;
      const rawManifest = selectManifestExport(moduleExports);

      const slug =
        typeof rawManifest?.slug === 'string' && rawManifest.slug.trim().length > 0
          ? rawManifest.slug.trim()
          : DEFAULT_PACKAGE_SLUG;
      const resources =
        rawManifest && typeof rawManifest.resources === 'object'
          ? (rawManifest.resources as Record<string, unknown>)
          : {};
      const defaultsManifest = await loadManifestFromDefaults(defaultsRoot, {
        requireCompany: false,
      });
      const resolvedCompanyId =
        (typeof rawManifest?.companyId === 'string' && rawManifest.companyId.trim().length > 0
          ? rawManifest.companyId.trim()
          : defaultsManifest.companyId) || '';
      const resolvedCompanyName =
        (typeof rawManifest?.companyName === 'string' && rawManifest.companyName.trim().length > 0
          ? rawManifest.companyName.trim()
          : defaultsManifest.companyName) || '';
      const rawManifestRemoteAccessAllowedEmailPatterns = normalizeRemoteAccessAllowedEmailPatterns(
        rawManifest?.remoteAccessAllowedEmailPatterns,
        resolvedCompanyId
      );
      const defaultsRemoteAccessAllowedEmailPatterns = normalizeRemoteAccessAllowedEmailPatterns(
        defaultsManifest.remoteAccessAllowedEmailPatterns,
        resolvedCompanyId
      );
      const normalizedRawWebsiteBranding = normalizeWebsiteBranding(rawManifest?.websiteBranding);
      const fallbackSkills = defaultsManifest.resources.skills;
      const fallbackWidgets = defaultsManifest.resources.widgets;

      const manifest: PackageResourceManifest = {
        workspaceId:
          typeof rawManifest?.workspaceId === 'string' && rawManifest.workspaceId.trim().length > 0
            ? rawManifest.workspaceId.trim()
            : defaultsManifest.workspaceId,
        slug,
        version:
          typeof rawManifest?.version === 'string' && rawManifest.version.trim().length > 0
            ? rawManifest.version.trim()
            : undefined,
        displayName:
          typeof rawManifest?.displayName === 'string' && rawManifest.displayName.trim().length > 0
            ? rawManifest.displayName.trim()
            : undefined,
        companyId: resolvedCompanyId,
        companyName: resolvedCompanyName,
        ...(rawManifestRemoteAccessAllowedEmailPatterns.length > 0
          ? { remoteAccessAllowedEmailPatterns: rawManifestRemoteAccessAllowedEmailPatterns }
          : defaultsRemoteAccessAllowedEmailPatterns.length > 0
            ? { remoteAccessAllowedEmailPatterns: defaultsRemoteAccessAllowedEmailPatterns }
            : {}),
        ...(typeof rawManifest?.organizationId === 'string' &&
        rawManifest.organizationId.trim().length > 0
          ? { organizationId: rawManifest.organizationId.trim() }
          : defaultsManifest.organizationId
            ? { organizationId: defaultsManifest.organizationId }
            : {}),
        ...(typeof rawManifest?.teamId === 'string' && rawManifest.teamId.trim().length > 0
          ? { teamId: rawManifest.teamId.trim() }
          : defaultsManifest.teamId
            ? { teamId: defaultsManifest.teamId }
            : {}),
        ...(typeof rawManifest?.organizationName === 'string' &&
        rawManifest.organizationName.trim().length > 0
          ? { organizationName: rawManifest.organizationName.trim() }
          : defaultsManifest.organizationName
            ? { organizationName: defaultsManifest.organizationName }
            : {}),
        ...(typeof rawManifest?.teamName === 'string' && rawManifest.teamName.trim().length > 0
          ? { teamName: rawManifest.teamName.trim() }
          : defaultsManifest.teamName
            ? { teamName: defaultsManifest.teamName }
            : {}),
        ...(typeof rawManifest?.companyLogoUrl === 'string' &&
        rawManifest.companyLogoUrl.trim().length > 0
          ? { companyLogoUrl: rawManifest.companyLogoUrl.trim() }
          : defaultsManifest.companyLogoUrl
            ? { companyLogoUrl: defaultsManifest.companyLogoUrl }
            : {}),
        ...(typeof rawManifest?.primaryAssistantAgentId === 'string' &&
        rawManifest.primaryAssistantAgentId.trim().length > 0
          ? { primaryAssistantAgentId: rawManifest.primaryAssistantAgentId.trim() }
          : defaultsManifest.primaryAssistantAgentId
            ? { primaryAssistantAgentId: defaultsManifest.primaryAssistantAgentId }
            : {}),
        ...(typeof rawManifest?.primaryAssistantName === 'string' &&
        rawManifest.primaryAssistantName.trim().length > 0
          ? { primaryAssistantName: rawManifest.primaryAssistantName.trim() }
          : defaultsManifest.primaryAssistantName
            ? { primaryAssistantName: defaultsManifest.primaryAssistantName }
            : {}),
        ...(typeof rawManifest?.primaryAssistantShortDescription === 'string' &&
        rawManifest.primaryAssistantShortDescription.trim().length > 0
          ? {
              primaryAssistantShortDescription: rawManifest.primaryAssistantShortDescription.trim(),
            }
          : defaultsManifest.primaryAssistantShortDescription
            ? {
                primaryAssistantShortDescription: defaultsManifest.primaryAssistantShortDescription,
              }
            : {}),
        ...(normalizePrimaryAssistantExamplePhrases(rawManifest?.primaryAssistantExamplePhrases)
          .length > 0
          ? {
              primaryAssistantExamplePhrases: normalizePrimaryAssistantExamplePhrases(
                rawManifest?.primaryAssistantExamplePhrases
              ),
            }
          : Array.isArray(defaultsManifest.primaryAssistantExamplePhrases) &&
              defaultsManifest.primaryAssistantExamplePhrases.length > 0
            ? {
                primaryAssistantExamplePhrases: defaultsManifest.primaryAssistantExamplePhrases,
              }
            : {}),
        ...(normalizedRawWebsiteBranding
          ? { websiteBranding: normalizedRawWebsiteBranding }
          : defaultsManifest.websiteBranding
            ? { websiteBranding: defaultsManifest.websiteBranding }
            : {}),
        resources: {
          agents: Array.isArray(resources.agents)
            ? (resources.agents as Array<Record<string, unknown>>)
            : [],
          tasks: normalizeTasks(resources.tasks),
          customTools: Array.isArray(resources.customTools)
            ? (resources.customTools as Array<Record<string, unknown>>)
            : [],
          skills: Array.isArray(resources.skills)
            ? normalizeSkills(resources.skills)
            : fallbackSkills,
          widgets: Array.isArray(resources.widgets)
            ? normalizeWidgets(resources.widgets)
            : fallbackWidgets,
          browserProfiles: Array.isArray(resources.browserProfiles)
            ? (resources.browserProfiles as Array<Record<string, unknown>>)
            : [],
          containerProfiles: Array.isArray(resources.containerProfiles)
            ? (resources.containerProfiles as Array<Record<string, unknown>>)
            : [],
          desktopAppProfiles: Array.isArray(resources.desktopAppProfiles)
            ? (resources.desktopAppProfiles as Array<Record<string, unknown>>)
            : [],
        },
      };
      ensureManifestHasCompanyScope(manifest, 'manifest.js');

      return { manifest, source: 'manifest' };
    } catch (error) {
      console.warn(
        '⚠️ [PackageResources] Failed to import manifest.js, falling back to defaults JSON:',
        error
      );
    }
  }

  const defaultsMetadataPath = path.join(defaultsRoot, 'metadata.json');
  if (await pathExists(defaultsMetadataPath)) {
    return {
      manifest: await loadManifestFromDefaults(defaultsRoot),
      source: 'defaults',
    };
  }

  return {
    manifest: await loadManifestFromDefaults(defaultsRoot),
    source: 'defaults',
  };
}

async function loadPackageContext(requestedPath?: string): Promise<LoadedPackageContext | null> {
  const roots = await resolvePackageRoots(requestedPath);
  if (!roots) {
    return null;
  }

  const loaded = await loadPackageManifest(roots.packageRoot, roots.defaultsRoot);
  const fallbackVersion = await readVersionFromPackageJson(roots.packageRoot);

  return {
    packageRoot: roots.packageRoot,
    defaultsRoot: roots.defaultsRoot,
    manifest: {
      ...loaded.manifest,
      version: loaded.manifest.version ?? fallbackVersion,
    },
    source: loaded.source,
  };
}

async function loadPackageContextFromReference(
  storageManager: FileStorageManager,
  reference: PackageReferenceRecord
): Promise<LoadedPackageContext | null> {
  const candidates = [
    reference.clonePath,
    reference.packageRoot,
    reference.sourcePath,
    reference.defaultsRoot,
  ]
    .map(candidate => (typeof candidate === 'string' ? candidate.trim() : ''))
    .filter(candidate => candidate.length > 0);

  if (reference.sourceType === 'package') {
    const sourceReference = toTrimmedString(reference.sourceReference);
    if (sourceReference) {
      const roots = await resolvePackageRootsFromPackageSource(sourceReference);
      if (roots) {
        const loaded = await loadPackageManifest(roots.packageRoot, roots.defaultsRoot);
        const fallbackVersion = await readVersionFromPackageJson(roots.packageRoot);
        return {
          packageRoot: roots.packageRoot,
          defaultsRoot: roots.defaultsRoot,
          manifest: {
            ...loaded.manifest,
            version: loaded.manifest.version ?? fallbackVersion,
          },
          source: loaded.source,
        };
      }
    }
  }

  if (reference.sourceType === 'zip_url') {
    const preferredClonePath = toTrimmedString(reference.clonePath);
    if (preferredClonePath) {
      const cloneRoots = await resolvePackageRootsFromCandidate(preferredClonePath);
      if (cloneRoots) {
        const loaded = await loadPackageManifest(cloneRoots.packageRoot, cloneRoots.defaultsRoot);
        const fallbackVersion = await readVersionFromPackageJson(cloneRoots.packageRoot);
        return {
          packageRoot: cloneRoots.packageRoot,
          defaultsRoot: cloneRoots.defaultsRoot,
          manifest: {
            ...loaded.manifest,
            version: loaded.manifest.version ?? fallbackVersion,
          },
          source: loaded.source,
        };
      }
    }

    const session = await getCurrentOAuthSession(storageManager);
    let roots: Awaited<ReturnType<typeof resolveRemoteZipPackageRoots>> = null;
    try {
      roots = await resolveRemoteZipPackageRoots({
        userDataPath: storageManager.userDataPath,
        reference,
        accessToken: session.accessToken,
      });
    } catch (error) {
      console.warn('[WorkspaceRouter] Failed to resolve remote zip package roots', {
        workspaceId: reference.id,
        sourceType: reference.sourceType,
        sourceReference:
          typeof reference.sourceReference === 'string' ? reference.sourceReference : undefined,
        error,
      });
    }
    if (roots) {
      const loaded = await loadPackageManifest(roots.packageRoot, roots.defaultsRoot);
      return {
        packageRoot: roots.packageRoot,
        defaultsRoot: roots.defaultsRoot,
        manifest: loaded.manifest,
        source: loaded.source,
      };
    }
  }

  for (const candidate of candidates) {
    const roots = await resolvePackageRootsFromCandidate(candidate);
    if (!roots) {
      continue;
    }
    const loaded = await loadPackageManifest(roots.packageRoot, roots.defaultsRoot);
    const fallbackVersion = await readVersionFromPackageJson(roots.packageRoot);
    return {
      packageRoot: roots.packageRoot,
      defaultsRoot: roots.defaultsRoot,
      manifest: {
        ...loaded.manifest,
        version: loaded.manifest.version ?? fallbackVersion,
      },
      source: loaded.source,
    };
  }

  return null;
}

async function collectFingerprint(context: LoadedPackageContext): Promise<{
  contentHash: string;
  lastModifiedAt?: string;
}> {
  const candidates = [
    path.join(context.packageRoot, 'package.json'),
    path.join(context.packageRoot, 'dist', 'src', 'manifest.js'),
    path.join(context.defaultsRoot, 'metadata.json'),
    path.join(context.defaultsRoot, 'agents', 'user-agents.json'),
    path.join(context.defaultsRoot, 'tasks', 'tasks.json'),
    path.join(context.defaultsRoot, 'tools', 'custom-tools.json'),
    path.join(context.defaultsRoot, 'skills', 'skills.json'),
    path.join(context.defaultsRoot, 'widgets', 'widgets.json'),
    path.join(context.defaultsRoot, 'browsers', 'browser-profiles.json'),
    path.join(context.defaultsRoot, 'terminals', 'terminal-profiles.json'),
    path.join(context.defaultsRoot, 'desktop-apps', 'desktop-app-profiles.json'),
  ];

  const hash = createHash('sha256');
  hash.update(context.manifest.slug);
  hash.update(context.manifest.version || '');
  hash.update(context.manifest.companyId);
  hash.update(context.manifest.companyName);
  hash.update(context.manifest.organizationId || '');
  hash.update(context.manifest.teamId || '');
  hash.update(context.manifest.organizationName || '');
  hash.update(context.manifest.teamName || '');
  hash.update(context.manifest.companyLogoUrl || '');
  hash.update(JSON.stringify(context.manifest.remoteAccessAllowedEmailPatterns || []));
  hash.update(context.manifest.primaryAssistantAgentId || '');
  hash.update(context.manifest.primaryAssistantName || '');
  hash.update(context.manifest.primaryAssistantShortDescription || '');
  hash.update(JSON.stringify(context.manifest.websiteBranding || null));
  hash.update(String(context.manifest.resources.agents.length));
  hash.update(String(context.manifest.resources.tasks.length));
  hash.update(String(context.manifest.resources.customTools.length));
  hash.update(String(context.manifest.resources.skills.length));
  hash.update(String(context.manifest.resources.widgets.length));
  hash.update(String(context.manifest.resources.browserProfiles.length));
  hash.update(String(context.manifest.resources.containerProfiles.length));
  hash.update(String(context.manifest.resources.desktopAppProfiles.length));

  let latestMtime = 0;

  for (const candidate of candidates) {
    if (!(await pathExists(candidate))) {
      continue;
    }
    try {
      const stat = await fs.stat(candidate);
      hash.update(candidate);
      hash.update(String(stat.size));
      hash.update(String(stat.mtimeMs));
      latestMtime = Math.max(latestMtime, stat.mtimeMs);
    } catch {
      // Ignore individual stat failures.
    }
  }

  return {
    contentHash: hash.digest('hex'),
    lastModifiedAt: latestMtime > 0 ? new Date(latestMtime).toISOString() : undefined,
  };
}

function getStorageManager(deps?: WorkspaceRouterDependencies): FileStorageManager {
  if (deps?.storageManager) {
    return deps.storageManager;
  }

  try {
    return container.resolve<FileStorageManager>('FileStorageManager');
  } catch {
    return container.resolve<FileStorageManager>('StorageManager');
  }
}

function getApiKeyService(): ApiKeyService {
  return container.resolve<ApiKeyService>('ApiKeyService');
}

function toOptionalTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function firstNonEmptyString(...values: unknown[]): string | undefined {
  for (const value of values) {
    const normalized = toOptionalTrimmedString(value);
    if (normalized) {
      return normalized;
    }
  }
  return undefined;
}

function firstDefinedValue<T>(...values: Array<T | undefined>): T | undefined {
  for (const value of values) {
    if (value !== undefined) {
      return value;
    }
  }
  return undefined;
}

function isHttpUrl(value: string): boolean {
  return HTTP_URL_PATTERN.test(value);
}

function isPathWithinRoot(candidatePath: string, rootPath: string): boolean {
  const normalizedRoot = path.resolve(rootPath);
  const normalizedCandidate = path.resolve(candidatePath);
  return (
    normalizedCandidate === normalizedRoot ||
    normalizedCandidate.startsWith(`${normalizedRoot}${path.sep}`)
  );
}

function detectSafeImageMime(buffer: Buffer): string | null {
  // PNG signature.
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // JPEG signature.
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // GIF signature.
  if (
    buffer.length >= 6 &&
    ((buffer[0] === 0x47 &&
      buffer[1] === 0x49 &&
      buffer[2] === 0x46 &&
      buffer[3] === 0x38 &&
      buffer[4] === 0x37 &&
      buffer[5] === 0x61) ||
      (buffer[0] === 0x47 &&
        buffer[1] === 0x49 &&
        buffer[2] === 0x46 &&
        buffer[3] === 0x38 &&
        buffer[4] === 0x39 &&
        buffer[5] === 0x61))
  ) {
    return 'image/gif';
  }

  // WebP signature (RIFF....WEBP).
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return 'image/webp';
  }

  // BMP signature.
  if (buffer.length >= 2 && buffer[0] === 0x42 && buffer[1] === 0x4d) {
    return 'image/bmp';
  }

  // ICO signature.
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x00 &&
    buffer[1] === 0x00 &&
    buffer[2] === 0x01 &&
    buffer[3] === 0x00
  ) {
    return 'image/x-icon';
  }

  return null;
}

async function fetchRemoteIconBuffer(url: string): Promise<Buffer> {
  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Accept: 'image/*',
    },
  });

  if (!response.ok) {
    throw new Error(`Remote logo request failed with status ${response.status}`);
  }

  const declaredContentLength = Number.parseInt(response.headers.get('content-length') || '', 10);
  if (Number.isFinite(declaredContentLength) && declaredContentLength > MAX_REFERENCE_ICON_BYTES) {
    throw new Error('Remote logo is too large.');
  }

  const arrayBuffer = await response.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  if (buffer.length <= 0 || buffer.length > MAX_REFERENCE_ICON_BYTES) {
    throw new Error('Remote logo file size is invalid.');
  }

  return buffer;
}

function resolveReferenceIconPath(
  reference: PackageReferenceRecord,
  context: LoadedPackageContext | null,
  companyLogoUrl: string
): string | null {
  const trimmedPath = companyLogoUrl.trim();
  if (!trimmedPath || trimmedPath.includes('\0')) {
    return null;
  }
  if (isHttpUrl(trimmedPath) || UNSAFE_URL_SCHEME_PATTERN.test(trimmedPath)) {
    return null;
  }

  const allowedRoots = Array.from(
    new Set(
      [
        context?.packageRoot,
        reference.sourceType === 'local_path' ? reference.sourcePath : undefined,
        context?.defaultsRoot,
        reference.packageRoot,
        reference.defaultsRoot,
      ]
        .map(root => (typeof root === 'string' ? root.trim() : ''))
        .filter(root => root.length > 0)
        .map(root => path.resolve(root))
    )
  );

  if (allowedRoots.length === 0) {
    return null;
  }

  const candidates = path.isAbsolute(trimmedPath)
    ? [path.resolve(trimmedPath)]
    : allowedRoots.map(root => path.resolve(root, trimmedPath));

  for (const candidate of candidates) {
    const withinAllowedRoot = allowedRoots.some(root => isPathWithinRoot(candidate, root));
    if (withinAllowedRoot) {
      return candidate;
    }
  }

  return null;
}

function resolveReferenceAssetPath(
  reference: PackageReferenceRecord,
  context: LoadedPackageContext | null,
  relativeAssetPath: string
): string | null {
  const trimmedPath = relativeAssetPath.trim();
  if (
    !trimmedPath ||
    trimmedPath.includes('\0') ||
    UNSAFE_URL_SCHEME_PATTERN.test(trimmedPath) ||
    isHttpUrl(trimmedPath)
  ) {
    return null;
  }

  const normalizedAssetPath = trimmedPath.replace(/^assets[/\\]+/i, '');
  const startsWithAssetsPrefix = /^assets[/\\]+/i.test(trimmedPath);
  const candidateOrder = startsWithAssetsPrefix
    ? [
        trimmedPath,
        normalizedAssetPath,
        normalizedAssetPath ? path.join('assets', normalizedAssetPath) : '',
      ]
    : [
        normalizedAssetPath ? path.join('assets', normalizedAssetPath) : '',
        trimmedPath,
        normalizedAssetPath,
      ];
  const candidates = Array.from(
    new Set(candidateOrder.filter(candidate => candidate.trim().length > 0))
  );

  for (const candidate of candidates) {
    const resolvedPath = resolveReferenceIconPath(reference, context, candidate);
    if (resolvedPath) {
      return resolvedPath;
    }
  }

  return null;
}

function resolveRuntimeWidgetJsonPath(
  storageManager: FileStorageManager,
  dataFilePath: string
): string | null {
  const trimmed = dataFilePath.trim();
  if (!trimmed || trimmed.includes('\0') || UNSAFE_URL_SCHEME_PATTERN.test(trimmed)) {
    return null;
  }

  if (!trimmed.toLowerCase().startsWith('runtime://')) {
    return null;
  }

  const relativePath = trimmed.slice('runtime://'.length).replace(/^\/+/, '');
  if (!relativePath || !relativePath.toLowerCase().startsWith('widgets/')) {
    return null;
  }

  const candidate = path.resolve(storageManager.userDataPath, relativePath);
  const allowedRoot = path.resolve(storageManager.userDataPath, 'widgets');
  if (!isPathWithinRoot(candidate, allowedRoot)) {
    return null;
  }

  if (path.extname(candidate).toLowerCase() !== '.json') {
    return null;
  }

  return candidate;
}

function resolveRuntimeWidgetMediaPath(
  storageManager: FileStorageManager,
  mediaPath: string
): string | null {
  const trimmed = mediaPath.trim();
  if (!trimmed || trimmed.includes('\0') || UNSAFE_URL_SCHEME_PATTERN.test(trimmed)) {
    return null;
  }

  if (!trimmed.toLowerCase().startsWith('runtime://')) {
    return null;
  }
  const relativePath = trimmed.slice('runtime://'.length).replace(/^\/+/, '');
  if (!relativePath || !relativePath.toLowerCase().startsWith('widgets/')) {
    return null;
  }

  const candidate = path.resolve(storageManager.userDataPath, relativePath);
  const allowedRoot = path.resolve(storageManager.userDataPath, 'widgets');
  if (!isPathWithinRoot(candidate, allowedRoot)) {
    return null;
  }
  return candidate;
}

function inferMediaMimeType(filePath: string): string | null {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.bmp') return 'image/bmp';
  if (ext === '.ico') return 'image/x-icon';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.woff') return 'font/woff';
  if (ext === '.woff2') return 'font/woff2';
  if (ext === '.ttf') return 'font/ttf';
  if (ext === '.otf') return 'font/otf';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.webm') return 'video/webm';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.wav') return 'audio/wav';
  if (ext === '.ogg') return 'audio/ogg';
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.json') return 'application/json';
  if (ext === '.csv') return 'text/csv; charset=utf-8';
  if (ext === '.txt') return 'text/plain; charset=utf-8';
  return null;
}

function normalizeWidgetMediaType(
  value: unknown
): 'image' | 'video' | 'audio' | 'file' | 'url' | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (
    normalized === 'image' ||
    normalized === 'video' ||
    normalized === 'audio' ||
    normalized === 'file' ||
    normalized === 'url'
  ) {
    return normalized;
  }
  return undefined;
}

async function readWidgetDataDocument(
  storageManager: FileStorageManager,
  widgetId: string,
  dataFilePath: string
): Promise<{ data: AglitWidgetDataDocument | null; error?: string }> {
  const resolvedPath = resolveRuntimeWidgetJsonPath(storageManager, dataFilePath);
  if (!resolvedPath) {
    return { data: null, error: 'Invalid runtime widget data path.' };
  }

  try {
    const stat = await fs.stat(resolvedPath);
    if (!stat.isFile()) {
      return { data: null, error: 'No data yet.' };
    }
    if (stat.size <= 0 || stat.size > MAX_WIDGET_DATA_BYTES) {
      return { data: null, error: 'Widget data file size is invalid.' };
    }

    const raw = await fs.readFile(resolvedPath, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') {
      return { data: null, error: 'Widget data JSON is invalid.' };
    }

    const schemaVersion =
      typeof parsed.schemaVersion === 'string' && parsed.schemaVersion.trim().length > 0
        ? parsed.schemaVersion.trim()
        : '1';
    const parsedWidgetId =
      typeof parsed.widgetId === 'string' && parsed.widgetId.trim().length > 0
        ? parsed.widgetId.trim()
        : widgetId;
    const sessionId =
      typeof parsed.sessionId === 'string' && parsed.sessionId.trim().length > 0
        ? parsed.sessionId.trim()
        : undefined;
    const updatedAt =
      typeof parsed.updatedAt === 'string' && parsed.updatedAt.trim().length > 0
        ? parsed.updatedAt.trim()
        : new Date(stat.mtimeMs).toISOString();
    const statusRaw =
      typeof parsed.status === 'string' && parsed.status.trim().length > 0
        ? parsed.status.trim().toLowerCase()
        : 'ok';
    const status: AglitWidgetDataDocument['status'] =
      statusRaw === 'ok' ||
      statusRaw === 'stale' ||
      statusRaw === 'error' ||
      statusRaw === 'loading'
        ? statusRaw
        : 'ok';
    const media = Array.isArray(parsed.media)
      ? parsed.media
          .map((entry, index) => {
            const mediaRecord = toRecord(entry);
            if (!mediaRecord) {
              return null;
            }
            const url =
              typeof mediaRecord.url === 'string' && mediaRecord.url.trim().length > 0
                ? mediaRecord.url.trim()
                : undefined;
            const runtimePath =
              typeof mediaRecord.path === 'string' && mediaRecord.path.trim().length > 0
                ? mediaRecord.path.trim()
                : undefined;
            if (!url && !runtimePath) {
              return null;
            }
            if (url && !isHttpUrl(url)) {
              return null;
            }
            return {
              id:
                typeof mediaRecord.id === 'string' && mediaRecord.id.trim().length > 0
                  ? mediaRecord.id.trim()
                  : `media-${index + 1}`,
              label:
                typeof mediaRecord.label === 'string' && mediaRecord.label.trim().length > 0
                  ? mediaRecord.label.trim()
                  : undefined,
              type: normalizeWidgetMediaType(mediaRecord.type),
              url,
              path: runtimePath,
              mimeType:
                typeof mediaRecord.mimeType === 'string' && mediaRecord.mimeType.trim().length > 0
                  ? mediaRecord.mimeType.trim()
                  : undefined,
              description:
                typeof mediaRecord.description === 'string' &&
                mediaRecord.description.trim().length > 0
                  ? mediaRecord.description.trim()
                  : undefined,
              thumbnailUrl:
                typeof mediaRecord.thumbnailUrl === 'string' &&
                mediaRecord.thumbnailUrl.trim().length > 0
                  ? mediaRecord.thumbnailUrl.trim()
                  : undefined,
            };
          })
          .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      : undefined;

    return {
      data: {
        schemaVersion,
        widgetId: parsedWidgetId,
        ...(sessionId ? { sessionId } : {}),
        updatedAt,
        status,
        payload: toRecord(parsed.payload) ?? undefined,
        error:
          typeof parsed.error === 'string' && parsed.error.trim().length > 0
            ? parsed.error.trim()
            : undefined,
        media,
      },
    };
  } catch (error) {
    const errorCode =
      error && typeof error === 'object' ? (error as NodeJS.ErrnoException).code : undefined;
    if (errorCode === 'ENOENT') {
      return {
        data: null,
        error: 'No data yet.',
      };
    }
    return {
      data: null,
      error: error instanceof Error ? error.message : 'Failed to read widget data JSON.',
    };
  }
}

function resolvePublicApiBaseUrl(): string {
  const configured = toOptionalTrimmedString(process.env.AGLIT_PUBLIC_API_BASE_URL);
  const remoteManagementUrl = toOptionalTrimmedString(process.env.AGLIT_REMOTE_MANAGEMENT_URL);
  const baseUrl = configured || remoteManagementUrl || DEFAULT_PUBLIC_API_BASE_URL;
  return baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
}

function buildEffectiveReferencesEndpointCandidates(baseUrl: string): string[] {
  void baseUrl;
  return [];
}

function buildScopedReferencesEndpointCandidates(baseUrl: string): string[] {
  void baseUrl;
  return [];
}

function buildCompanyRolesEndpointCandidates(baseUrl: string): string[] {
  return [createDesktopPublicApiClient(baseUrl).resolveUrl('/companies/me/roles', {})];
}

function buildDemoEligibilityEndpointCandidates(baseUrl: string): string[] {
  return [createDesktopPublicApiClient(baseUrl).resolveUrl('/users/me/demo-eligibility', {})];
}

function buildScopedReferenceArtifactEndpointCandidates(
  baseUrl: string,
  workspaceId: string,
  scopeType: 'company' | 'organization' | 'team',
  scopeId: string
): string[] {
  void baseUrl;
  void workspaceId;
  void scopeType;
  void scopeId;
  return [];
}

function normalizeSourceReferenceForComparison(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    return '';
  }
  try {
    const parsed = new URL(trimmed);
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

function normalizeScopeCriterion(value: string | undefined): string | undefined {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) {
    return undefined;
  }
  return trimmed.toLowerCase();
}

type RequestedReferenceFilters = {
  workspaceId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
};

function readOptionalRequestString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry !== 'string') {
        continue;
      }
      const trimmed = entry.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  return undefined;
}

function extractRequestedReferenceFilters(
  source: Record<string, unknown> | undefined | null
): RequestedReferenceFilters {
  if (!source) {
    return {};
  }

  return {
    workspaceId: readOptionalRequestString(source.workspaceId),
    companyId: normalizeScopeCriterion(readOptionalRequestString(source.companyId)),
    organizationId: normalizeScopeCriterion(readOptionalRequestString(source.organizationId)),
    teamId: normalizeScopeCriterion(readOptionalRequestString(source.teamId)),
  };
}

function hasRequestedReferenceFilters(filters?: RequestedReferenceFilters | null): boolean {
  return Boolean(
    filters?.workspaceId || filters?.companyId || filters?.organizationId || filters?.teamId
  );
}

function extractEffectiveReferenceScopeCriteria(effectiveReference: ScopedReferencePayload): {
  companyId?: string;
  organizationId?: string;
  teamId?: string;
} {
  const metadata = toRecord(effectiveReference.metadata) || {};
  const metadataCompanyId = toOptionalTrimmedString(metadata.companyId);
  const metadataOrganizationId = toOptionalTrimmedString(metadata.organizationId);
  const metadataTeamId = toOptionalTrimmedString(metadata.teamId);

  return {
    companyId:
      normalizeScopeCriterion(
        metadataCompanyId ||
          (effectiveReference.scopeType === 'company'
            ? toOptionalTrimmedString(effectiveReference.scopeId)
            : undefined)
      ) || undefined,
    organizationId:
      normalizeScopeCriterion(
        metadataOrganizationId ||
          (effectiveReference.scopeType === 'organization'
            ? toOptionalTrimmedString(effectiveReference.scopeId)
            : undefined)
      ) || undefined,
    teamId:
      normalizeScopeCriterion(
        metadataTeamId ||
          (effectiveReference.scopeType === 'team'
            ? toOptionalTrimmedString(effectiveReference.scopeId)
            : undefined)
      ) || undefined,
  };
}

function doesScopeCriteriaMatchAllFilters(
  criteria: { companyId?: string; organizationId?: string; teamId?: string },
  filters: { companyId?: string; organizationId?: string; teamId?: string }
): boolean {
  const normalizedCompanyFilter = normalizeScopeCriterion(filters.companyId);
  const normalizedOrganizationFilter = normalizeScopeCriterion(filters.organizationId);
  const normalizedTeamFilter = normalizeScopeCriterion(filters.teamId);

  if (normalizedCompanyFilter && criteria.companyId !== normalizedCompanyFilter) {
    return false;
  }
  if (normalizedOrganizationFilter && criteria.organizationId !== normalizedOrganizationFilter) {
    return false;
  }
  if (normalizedTeamFilter && criteria.teamId !== normalizedTeamFilter) {
    return false;
  }
  return true;
}

function doesReferenceScopeMatchEffectiveReference(
  reference: PackageReferenceRecord,
  effectiveReference: ScopedReferencePayload
): boolean {
  const effectiveCriteria = extractEffectiveReferenceScopeCriteria(effectiveReference);
  const referenceCriteria = {
    companyId: normalizeScopeCriterion(toOptionalTrimmedString(reference.companyId)),
    organizationId: normalizeScopeCriterion(toOptionalTrimmedString(reference.organizationId)),
    teamId: normalizeScopeCriterion(toOptionalTrimmedString(reference.teamId)),
  };

  if (
    !doesScopeCriteriaMatchAllFilters(effectiveCriteria, {
      companyId: referenceCriteria.companyId,
      organizationId: referenceCriteria.organizationId,
      teamId: referenceCriteria.teamId,
    })
  ) {
    return false;
  }

  if (reference.scopeType && reference.scopeId) {
    return (
      effectiveReference.scopeType === reference.scopeType &&
      effectiveReference.scopeId === reference.scopeId
    );
  }

  if (reference.companyId && effectiveReference.scopeType === 'company') {
    return effectiveReference.scopeId === reference.companyId;
  }
  if (reference.organizationId && effectiveReference.scopeType === 'organization') {
    return effectiveReference.scopeId === reference.organizationId;
  }
  if (reference.teamId && effectiveReference.scopeType === 'team') {
    return effectiveReference.scopeId === reference.teamId;
  }

  return (
    !reference.scopeType &&
    !reference.scopeId &&
    !reference.companyId &&
    !reference.organizationId &&
    !reference.teamId
  );
}

function isReferenceAuthorizedForEffectiveReference(
  reference: PackageReferenceRecord,
  effectiveReference: ScopedReferencePayload,
  options?: {
    expectedSourceType?: ReferenceSourceType;
    sourceReference?: string;
    requireSourceMatch?: boolean;
  }
): boolean {
  if (!effectiveReference) {
    return false;
  }

  const effectiveId = toOptionalTrimmedString(effectiveReference.id);
  if (effectiveId && effectiveId === reference.id) {
    return true;
  }

  const expectedSourceType = options?.expectedSourceType || reference.sourceType;
  if (expectedSourceType && effectiveReference.sourceType !== expectedSourceType) {
    return false;
  }

  if (!doesReferenceScopeMatchEffectiveReference(reference, effectiveReference)) {
    return false;
  }

  const shouldRequireSourceMatch = options?.requireSourceMatch ?? false;
  if (shouldRequireSourceMatch) {
    const expectedSourceReference = toOptionalTrimmedString(options?.sourceReference);
    const effectiveSource = toOptionalTrimmedString(effectiveReference.source);
    if (!effectiveSource || !expectedSourceReference) {
      return false;
    }

    const normalizedEffectiveSource = normalizeSourceReferenceForComparison(effectiveSource);
    const normalizedExpectedSource = normalizeSourceReferenceForComparison(expectedSourceReference);
    if (!normalizedEffectiveSource || normalizedEffectiveSource !== normalizedExpectedSource) {
      return false;
    }
  }

  return true;
}

function requiresEffectiveReferenceAuthorization(reference: PackageReferenceRecord): boolean {
  // Local/package pointers should remain usable offline and in local dev.
  // Only server-origin references must be re-authorized against effective scopes.
  if (
    reference.origin !== 'server' &&
    (reference.sourceType === 'local_path' || reference.sourceType === 'package')
  ) {
    return false;
  }

  if (reference.origin === 'server') {
    return true;
  }
  if (reference.scopeType || reference.scopeId) {
    return true;
  }
  return false;
}

function deriveReferenceScopeFilters(reference: PackageReferenceRecord): {
  companyId?: string;
  organizationId?: string;
  teamId?: string;
} {
  const explicitCompanyId = toOptionalTrimmedString(reference.companyId);
  const explicitOrganizationId = toOptionalTrimmedString(reference.organizationId);
  const explicitTeamId = toOptionalTrimmedString(reference.teamId);

  if (explicitCompanyId || explicitOrganizationId || explicitTeamId) {
    return {
      companyId: explicitCompanyId || undefined,
      organizationId: explicitOrganizationId || undefined,
      teamId: explicitTeamId || undefined,
    };
  }

  const scopeId = toOptionalTrimmedString(reference.scopeId);
  if (!scopeId) {
    return {};
  }

  if (reference.scopeType === 'company') {
    return { companyId: scopeId };
  }
  if (reference.scopeType === 'organization') {
    return { organizationId: scopeId };
  }
  if (reference.scopeType === 'team') {
    return { teamId: scopeId };
  }

  return {};
}

function doesReferenceMatchRequestedFilters(
  reference: PackageReferenceRecord,
  filters?: RequestedReferenceFilters | null
): boolean {
  if (!hasRequestedReferenceFilters(filters)) {
    return true;
  }

  const requestedWorkspaceId = toOptionalTrimmedString(filters?.workspaceId);
  if (requestedWorkspaceId && reference.id !== requestedWorkspaceId) {
    return false;
  }

  const hasRequestedScopeFilters = Boolean(
    filters?.companyId || filters?.organizationId || filters?.teamId
  );
  if (!hasRequestedScopeFilters) {
    return true;
  }

  const referenceScopeFilters = deriveReferenceScopeFilters(reference);
  const normalizedReferenceCriteria = {
    companyId: normalizeScopeCriterion(referenceScopeFilters.companyId),
    organizationId: normalizeScopeCriterion(referenceScopeFilters.organizationId),
    teamId: normalizeScopeCriterion(referenceScopeFilters.teamId),
  };

  if (
    !normalizedReferenceCriteria.companyId &&
    !normalizedReferenceCriteria.organizationId &&
    !normalizedReferenceCriteria.teamId
  ) {
    return false;
  }

  return doesScopeCriteriaMatchAllFilters(normalizedReferenceCriteria, {
    companyId: filters?.companyId,
    organizationId: filters?.organizationId,
    teamId: filters?.teamId,
  });
}

async function loadReferenceForRequest(
  storageManager: FileStorageManager,
  workspaceId: string,
  filters?: RequestedReferenceFilters | null
): Promise<PackageReferenceRecord | null> {
  await seedCodeWorkspaceReferencesIfEmpty(storageManager);
  const requestedWorkspaceId = workspaceId.trim();
  let existing = await storageManager.get<PackageReferenceRecord>(
    PACKAGE_TRACKING_DATABASE,
    `${REFERENCE_KEY_PREFIX}${requestedWorkspaceId}`
  );
  if (!existing) {
    const keys = await storageManager.list(PACKAGE_TRACKING_DATABASE, REFERENCE_KEY_PREFIX);
    for (const key of keys) {
      const candidate = await storageManager.get<PackageReferenceRecord>(
        PACKAGE_TRACKING_DATABASE,
        key
      );
      if (!candidate || !isCodeWorkspaceReference(candidate)) {
        continue;
      }
      if (candidate.id.trim() === requestedWorkspaceId) {
        existing = candidate;
        break;
      }
      const context = await loadPackageContextFromReference(storageManager, candidate);
      if (!context) {
        continue;
      }
      const resolvedWorkspaceId = resolvePinnedWorkspaceIdFromManifest(context.manifest);
      if (resolvedWorkspaceId && resolvedWorkspaceId.trim() === requestedWorkspaceId) {
        existing = candidate;
        break;
      }
    }
  }
  if (!existing) {
    return null;
  }
  if (!isCodeWorkspaceReference(existing)) {
    return null;
  }

  if (!doesReferenceMatchRequestedFilters(existing, filters)) {
    return null;
  }

  return existing;
}

async function fetchEffectiveReferencesForReferenceAuthorization(
  storageManager: FileStorageManager,
  reference: PackageReferenceRecord
): Promise<{ email: string; effectiveReferences: ScopedReferencePayload[] }> {
  const session = await getCurrentOAuthSession(storageManager);
  if (!session.accessToken || !session.email) {
    throw new Error('Sign in is required to access this managed reference.');
  }

  const endpointCandidates = buildEffectiveReferencesEndpointCandidates(resolvePublicApiBaseUrl());
  let effectiveReferences: ScopedReferencePayload[] | null = null;
  let lastFailureMessage: string | null = null;
  const { companyId, organizationId, teamId } = deriveReferenceScopeFilters(reference);

  for (const endpointCandidate of endpointCandidates) {
    const endpoint = new URL(endpointCandidate);
    if (companyId) {
      endpoint.searchParams.set('companyId', companyId);
    }
    if (organizationId) {
      endpoint.searchParams.set('organizationId', organizationId);
    }
    if (teamId) {
      endpoint.searchParams.set('teamId', teamId);
    }

    const response = await fetch(endpoint.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${session.accessToken}`,
      },
    });

    if (!response.ok) {
      const bodyText = await response.text();
      lastFailureMessage =
        bodyText || `Failed to verify managed reference access (${response.status}).`;
      continue;
    }

    const payload = (await response.json()) as {
      success?: boolean;
      effectiveReferences?: ScopedReferencePayload[];
      error?: string;
    };
    if (!payload?.success) {
      lastFailureMessage = payload?.error || 'Failed to verify managed reference access.';
      continue;
    }

    effectiveReferences = Array.isArray(payload.effectiveReferences)
      ? payload.effectiveReferences
      : [];
    break;
  }

  if (!effectiveReferences) {
    throw new Error(
      `Unable to verify managed reference access for ${session.email}.${lastFailureMessage ? ` ${lastFailureMessage}` : ''}`
    );
  }

  return {
    email: session.email,
    effectiveReferences,
  };
}

async function authorizeManagedReferenceAccess(
  storageManager: FileStorageManager,
  reference: PackageReferenceRecord
): Promise<void> {
  if (!requiresEffectiveReferenceAuthorization(reference)) {
    return;
  }

  const sourceReference =
    toOptionalTrimmedString(reference.sourceReference) ||
    toOptionalTrimmedString(reference.sourcePath);
  const accessContext = await fetchEffectiveReferencesForReferenceAuthorization(
    storageManager,
    reference
  );
  const authorized = accessContext.effectiveReferences.some(effectiveReference =>
    isReferenceAuthorizedForEffectiveReference(reference, effectiveReference, {
      expectedSourceType: reference.sourceType,
      sourceReference: sourceReference || undefined,
      requireSourceMatch: Boolean(sourceReference),
    })
  );

  if (!authorized) {
    throw new Error(`Managed reference access is not authorized for ${accessContext.email}.`);
  }
}

async function authorizeZipReferenceAccess(
  storageManager: FileStorageManager,
  reference: PackageReferenceRecord
): Promise<{ email: string; sourceReference: string }> {
  if (reference.sourceType !== 'zip_url') {
    throw new Error('This reference does not point to a ZIP source.');
  }

  const sourceReference =
    toOptionalTrimmedString(reference.sourceReference) ||
    toOptionalTrimmedString(reference.sourcePath);
  if (!sourceReference) {
    throw new Error('This ZIP reference does not have a source URL configured.');
  }
  if (!isHttpUrl(sourceReference) || UNSAFE_URL_SCHEME_PATTERN.test(sourceReference)) {
    throw new Error('Unsupported ZIP source URL scheme.');
  }

  const accessContext = await fetchEffectiveReferencesForReferenceAuthorization(
    storageManager,
    reference
  );
  const isAuthorized = accessContext.effectiveReferences.some(effectiveReference =>
    isReferenceAuthorizedForEffectiveReference(reference, effectiveReference, {
      expectedSourceType: 'zip_url',
      sourceReference,
      requireSourceMatch: true,
    })
  );
  if (!isAuthorized) {
    throw new Error(`ZIP source access is not authorized for ${accessContext.email}.`);
  }

  return {
    email: accessContext.email,
    sourceReference,
  };
}

function deriveZipDownloadFilename(
  reference: PackageReferenceRecord,
  sourceReference: string
): string {
  const fallbackName = `${toOptionalTrimmedString(reference.slug) || 'aglit-package'}.zip`;
  try {
    const parsed = new URL(sourceReference);
    const candidate = path.basename(parsed.pathname || '').trim();
    if (candidate) {
      const sanitized = candidate.replace(/[^a-zA-Z0-9._-]+/g, '_');
      return sanitized.toLowerCase().endsWith('.zip') ? sanitized : `${sanitized}.zip`;
    }
  } catch {
    // Use fallback name when source URL cannot be parsed.
  }
  return fallbackName;
}

function parseActorEmail(actor: string): string | undefined {
  const normalized = actor.trim();
  if (!normalized) {
    return undefined;
  }
  if (normalized.includes('<') && normalized.includes('>')) {
    const between = normalized.slice(normalized.indexOf('<') + 1, normalized.lastIndexOf('>'));
    const trimmed = between.trim().toLowerCase();
    return trimmed.includes('@') ? trimmed : undefined;
  }
  const lower = normalized.toLowerCase();
  return lower.includes('@') ? lower : undefined;
}

function toTimestampValue(timestamp: string): number {
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizeLocalHistoryEntry(entry: ReferenceChangeEntry): UnifiedReferenceHistoryEntry {
  return {
    ...entry,
    source: 'local',
    actorEmail: parseActorEmail(entry.actor),
  };
}

function buildReferenceHistoryEndpointCandidates(workspaceId: string): string[] {
  void workspaceId;
  return [];
}

async function fetchServerReferenceAuditHistory(
  storageManager: FileStorageManager,
  reference: PackageReferenceRecord
): Promise<UnifiedReferenceHistoryEntry[]> {
  if (reference.origin !== 'server') {
    return [];
  }
  if (!reference.scopeType || !reference.scopeId) {
    return [];
  }

  const session = await getCurrentOAuthSession(storageManager);
  if (!session.accessToken) {
    return [];
  }

  const endpointCandidates = buildReferenceHistoryEndpointCandidates(reference.id);
  const { companyId, organizationId, teamId } = deriveReferenceScopeFilters(reference);
  for (let index = 0; index < endpointCandidates.length; index += 1) {
    const endpoint = new URL(endpointCandidates[index]);
    endpoint.searchParams.set('scopeType', reference.scopeType);
    endpoint.searchParams.set('scopeId', reference.scopeId);
    if (companyId) {
      endpoint.searchParams.set('companyId', companyId);
    }
    if (organizationId) {
      endpoint.searchParams.set('organizationId', organizationId);
    }
    if (teamId) {
      endpoint.searchParams.set('teamId', teamId);
    }

    const response = await fetch(endpoint.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${session.accessToken}`,
      },
    });

    if (!response.ok) {
      const hasAnotherCandidate = index < endpointCandidates.length - 1;
      if (response.status === 404 && hasAnotherCandidate) {
        continue;
      }
      continue;
    }

    const payload = (await response.json()) as {
      success?: boolean;
      history?: ServerReferenceAuditEntry[];
    };
    if (!payload?.success || !Array.isArray(payload.history)) {
      continue;
    }

    return payload.history
      .filter(entry => entry && typeof entry === 'object')
      .map(entry => {
        const actorEmail =
          typeof entry.actorEmail === 'string' && entry.actorEmail.trim().length > 0
            ? entry.actorEmail.trim().toLowerCase()
            : undefined;
        const actorUserId =
          typeof entry.actorUserId === 'string' && entry.actorUserId.trim().length > 0
            ? entry.actorUserId.trim()
            : undefined;
        return {
          id: `server_${entry.id || createHash('sha256').update(JSON.stringify(entry)).digest('hex').slice(0, 12)}`,
          timestamp:
            typeof entry.timestamp === 'string' && entry.timestamp.trim().length > 0
              ? entry.timestamp
              : new Date().toISOString(),
          actor: actorEmail || actorUserId || 'unknown',
          action: typeof entry.action === 'string' ? entry.action : 'updated',
          summary: typeof entry.summary === 'string' ? entry.summary : 'Reference updated.',
          changedFields: Array.isArray(entry.changedFields)
            ? entry.changedFields.filter(field => typeof field === 'string')
            : [],
          source: 'server_audit',
          actorEmail,
          actorUserId,
        } satisfies UnifiedReferenceHistoryEntry;
      });
  }

  return [];
}

async function resolveHistoryGitPath(reference: PackageReferenceRecord): Promise<string | null> {
  const candidates: string[] = [];
  if (reference.packageRoot) {
    candidates.push(reference.packageRoot);
  }
  if (reference.sourcePath && !HTTP_URL_PATTERN.test(reference.sourcePath)) {
    candidates.push(reference.sourcePath);
  }
  for (const candidate of candidates) {
    const trimmed = candidate.trim();
    if (!trimmed) {
      continue;
    }
    try {
      const stat = await fs.stat(trimmed);
      if (stat.isDirectory()) {
        return trimmed;
      }
      return path.dirname(trimmed);
    } catch {
      // Ignore missing paths and continue.
    }
  }
  return null;
}

async function loadGitReferenceHistory(
  reference: PackageReferenceRecord
): Promise<UnifiedReferenceHistoryEntry[]> {
  const localPath = await resolveHistoryGitPath(reference);
  if (!localPath) {
    return [];
  }

  let repoRoot = '';
  try {
    repoRoot = execFileSync('git', ['-C', localPath, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return [];
  }

  if (!repoRoot) {
    return [];
  }

  let scopedRelativePath: string | null = null;
  const preferredScopePath = reference.packageRoot || localPath;
  if (preferredScopePath && isPathWithinRoot(preferredScopePath, repoRoot)) {
    const relative = path.relative(repoRoot, preferredScopePath).trim();
    scopedRelativePath = relative && relative !== '.' ? relative : null;
  }

  const gitArgs = [
    '-C',
    repoRoot,
    'log',
    `--max-count=${MAX_GIT_HISTORY_ENTRIES}`,
    '--date=iso-strict',
    '--pretty=format:%H%x1f%h%x1f%an%x1f%ae%x1f%ad%x1f%s',
  ];
  if (scopedRelativePath) {
    gitArgs.push('--', scopedRelativePath);
  }

  let rawLog = '';
  try {
    rawLog = execFileSync('git', gitArgs, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return [];
  }

  if (!rawLog.trim()) {
    return [];
  }

  return rawLog
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map((line, index) => {
      const [commitHash, commitShortHash, authorName, authorEmailRaw, authoredAtRaw, subject] =
        line.split('\x1f');
      const authoredAt =
        typeof authoredAtRaw === 'string' && authoredAtRaw.trim().length > 0
          ? authoredAtRaw.trim()
          : new Date().toISOString();
      const actorEmail =
        typeof authorEmailRaw === 'string' && authorEmailRaw.trim().length > 0
          ? authorEmailRaw.trim().toLowerCase()
          : undefined;
      const actorName =
        typeof authorName === 'string' && authorName.trim().length > 0 ? authorName.trim() : 'git';
      return {
        id: `git_${(commitShortHash || String(index)).trim()}`,
        timestamp: authoredAt,
        actor: actorEmail ? `${actorName} <${actorEmail}>` : actorName,
        action: 'git_commit',
        summary:
          typeof subject === 'string' && subject.trim().length > 0 ? subject.trim() : 'Commit',
        changedFields: [],
        source: 'git',
        actorEmail,
        commitHash: typeof commitHash === 'string' ? commitHash.trim() : undefined,
        commitShortHash: typeof commitShortHash === 'string' ? commitShortHash.trim() : undefined,
      } satisfies UnifiedReferenceHistoryEntry;
    });
}

async function getCurrentOAuthSession(
  storageManager: FileStorageManager
): Promise<{ accessToken: string | null; email: string | null }> {
  const sessions = await storageManager.get<UnifiedOAuthStorage>(
    OAuthStorageHelper.STORAGE_KEY,
    'sessions'
  );

  if (!sessions?.userSessions) {
    return { accessToken: null, email: null };
  }

  const activeSession = OAuthStorageHelper.getMostRecentSession(sessions);
  const accessToken =
    (await UserOAuthRouter.getAccessTokenAndRefreshIfExpired(storageManager)) ||
    toOptionalTrimmedString(activeSession?.tokens?.accessToken) ||
    null;
  const email = toOptionalTrimmedString(activeSession?.user?.email) || null;
  return { accessToken, email };
}

async function getActorIdentity(storageManager: FileStorageManager): Promise<string> {
  const session = await getCurrentOAuthSession(storageManager);
  return session.email || 'system';
}

function inferDefaultCompanyIdFromEmail(email: string | null): string | undefined {
  if (!email) {
    return undefined;
  }
  const atIndex = email.lastIndexOf('@');
  if (atIndex <= -1 || atIndex === email.length - 1) {
    return undefined;
  }
  return email.slice(atIndex + 1).toLowerCase();
}

function isInternalAglitCompanyId(value: unknown): boolean {
  return toOptionalTrimmedString(value)?.toLowerCase() === AGLIT_COMPANY_DOMAIN;
}

function isInternalAglitPackageSource(
  sourceReference: unknown,
  slug: unknown,
  companyId: unknown
): boolean {
  const normalizedSource = toOptionalTrimmedString(sourceReference)?.toLowerCase();
  const normalizedSlug = toOptionalTrimmedString(slug)?.toLowerCase();
  return (
    isInternalAglitCompanyId(companyId) ||
    normalizedSlug === DEFAULT_PACKAGE_SLUG ||
    normalizedSource === `package:@aglit-ai/${DEFAULT_PACKAGE_SLUG}`
  );
}

function isInternalServerReferencePayload(reference: ScopedReferencePayload): boolean {
  const scopedNames = resolveScopedNames(reference);
  const companyId = firstNonEmptyString(
    scopedNames.companyId,
    reference.scopeType === 'company' ? reference.scopeId : undefined
  );
  return isInternalAglitPackageSource(reference.source, reference.slug, companyId);
}

function isInternalServerReferenceRecord(record: PackageReferenceRecord): boolean {
  if (record.origin !== 'server') {
    return false;
  }
  const companyId = firstNonEmptyString(
    record.companyId,
    record.scopeType === 'company' ? record.scopeId : undefined
  );
  const sourceReference = firstNonEmptyString(
    record.sourceReference,
    record.sourcePath,
    record.packageName ? `package:${record.packageName}` : undefined
  );
  return isInternalAglitPackageSource(sourceReference, record.slug, companyId);
}

function isInternalReferenceRecord(record: PackageReferenceRecord): boolean {
  const sourceReference = firstNonEmptyString(
    record.sourceReference,
    record.sourcePath,
    record.packageName ? `package:${record.packageName}` : undefined
  );
  return isInternalAglitPackageSource(sourceReference, record.slug, undefined);
}

function emptyReferenceCounts(): PackageReferenceRecord['counts'] {
  return {
    agents: 0,
    tasks: 0,
    browserProfiles: 0,
    terminalProfiles: 0,
    desktopAppProfiles: 0,
    customTools: 0,
    skills: 0,
    widgets: 0,
  };
}

const EMPTY_REFERENCE_RESOURCE_GROUPS: ReferenceResourceGroups = {
  agents: [],
  tasks: [],
  customTools: [],
  skills: [],
  widgets: [],
  browserProfiles: [],
  containerProfiles: [],
  desktopAppProfiles: [],
};

function createHistoryEntry(params: {
  actor: string;
  action: string;
  summary: string;
  changedFields?: string[];
}): ReferenceChangeEntry {
  return {
    id: `hist_${createHash('sha256')
      .update(`${Date.now()}:${Math.random().toString(36).slice(2, 10)}`)
      .digest('hex')
      .slice(0, 12)}`,
    timestamp: new Date().toISOString(),
    actor: params.actor,
    action: params.action,
    summary: params.summary,
    changedFields: Array.isArray(params.changedFields) ? params.changedFields.filter(Boolean) : [],
  };
}

function appendReferenceHistory(
  record: PackageReferenceRecord,
  entry: ReferenceChangeEntry
): PackageReferenceRecord {
  const previous = Array.isArray(record.changeHistory) ? record.changeHistory : [];
  const nextHistory = [entry, ...previous].slice(0, MAX_REFERENCE_HISTORY_ENTRIES);
  return {
    ...record,
    changeHistory: nextHistory,
  };
}

function extractChangedFields(
  previous: PackageReferenceRecord | null,
  next: PackageReferenceRecord
): string[] {
  if (!previous) {
    return ['created'];
  }

  const trackedFields: Array<keyof PackageReferenceRecord> = [
    'slug',
    'displayName',
    'packageName',
    'repositoryUrl',
    'sourceType',
    'sourcePath',
    'sourceReference',
    'clonePath',
    'version',
    'enabled',
    'scopeType',
    'scopeId',
    'companyId',
    'organizationId',
    'teamId',
    'companyName',
    'organizationName',
    'teamName',
    'companyLogoUrl',
    'remoteAccessAllowedEmailPatterns',
    'primaryAssistantAgentId',
    'primaryAssistantName',
    'primaryAssistantShortDescription',
    'websiteBranding',
  ];
  const changed: string[] = [];
  for (const field of trackedFields) {
    const prevValue = previous[field];
    const nextValue = next[field];
    if (JSON.stringify(prevValue) !== JSON.stringify(nextValue)) {
      changed.push(field as string);
    }
  }

  if (JSON.stringify(previous.counts) !== JSON.stringify(next.counts)) {
    changed.push('counts');
  }
  if (previous.contentHash !== next.contentHash) {
    changed.push('contentHash');
  }

  return changed;
}

function buildReferenceScopedResourceId(
  reference: PackageReferenceRecord,
  originalId: string,
  fallbackId: string
): string {
  return buildWorkspaceScopedResourceId(reference.id, originalId, fallbackId);
}

function dedupeReferenceResources(entries: ReferenceResourceSummary[]): ReferenceResourceSummary[] {
  const seenIds = new Set<string>();
  const deduped: ReferenceResourceSummary[] = [];
  for (const entry of entries) {
    if (seenIds.has(entry.id)) {
      continue;
    }
    seenIds.add(entry.id);
    deduped.push(entry);
  }
  return deduped;
}

function buildReferenceResourceGroups(
  reference: PackageReferenceRecord,
  context: LoadedPackageContext
): ReferenceResourceGroups {
  const selection = normalizeReferenceResourceSelection(reference.resourceSelection);
  const selectedAgents = getSelectionSet(selection, 'agents');
  const selectedTasks = getSelectionSet(selection, 'tasks');
  const selectedCustomTools = getSelectionSet(selection, 'customTools');
  const selectedSkills = getSelectionSet(selection, 'skills');
  const selectedWidgets = getSelectionSet(selection, 'widgets');
  const selectedBrowserProfiles = getSelectionSet(selection, 'browserProfiles');
  const selectedContainerProfiles = getSelectionSet(selection, 'containerProfiles');
  const selectedDesktopAppProfiles = getSelectionSet(selection, 'desktopAppProfiles');

  const mapScopedSummary = (
    rawOriginalId: string | undefined,
    fallbackId: string,
    name: string | undefined,
    description?: string,
    icon?: string,
    selected: boolean = true
  ): ReferenceResourceSummary => {
    const originalId = normalizeResourceId(rawOriginalId, fallbackId);
    return {
      id: buildReferenceScopedResourceId(reference, originalId, fallbackId),
      name: name || originalId,
      description,
      icon,
      readOnly: true,
      selected,
    };
  };

  const agents = dedupeReferenceResources(
    context.manifest.resources.agents.map((rawAgent, index) => {
      const record = toRecord(rawAgent) || {};
      const originalId = normalizeResourceId(toTrimmedString(record.id), `agent-${index + 1}`);
      const examplePhrases = normalizePrimaryAssistantExamplePhrases(record.examplePhrases);
      const summary = {
        id: buildReferenceScopedResourceId(reference, originalId, `agent-${index + 1}`),
        name: toTrimmedString(record.name) || originalId,
        description:
          toTrimmedString(record.shortDescription) || toTrimmedString(record.description),
        readOnly: true as const,
        selected: !selectedAgents || selectedAgents.has(originalId),
      };
      return examplePhrases.length > 0 ? { ...summary, examplePhrases } : summary;
    })
  );

  const tasks = dedupeReferenceResources(
    context.manifest.resources.tasks.map((rawTask, index) => {
      const taskRecord = toRecord(rawTask) || {};
      const originalId = normalizeResourceId(toTrimmedString(taskRecord.id), `task-${index + 1}`);
      return {
        id: buildReferenceScopedResourceId(reference, originalId, `task-${index + 1}`),
        name: toTrimmedString(taskRecord.name) || originalId,
        description: toTrimmedString(taskRecord.description),
        readOnly: true,
        selected: !selectedTasks || selectedTasks.has(originalId),
      };
    })
  );

  const customTools = dedupeReferenceResources(
    context.manifest.resources.customTools.map((rawTool, index) => {
      const toolRecord = toRecord(rawTool.tool) || rawTool;
      const originalId = normalizeResourceId(
        toTrimmedString(toolRecord.id) || toTrimmedString(rawTool.id),
        `tool-${index + 1}`
      );
      return mapScopedSummary(
        originalId,
        originalId,
        toTrimmedString(toolRecord.displayName) || toTrimmedString(toolRecord.name),
        toTrimmedString(toolRecord.description),
        undefined,
        !selectedCustomTools || selectedCustomTools.has(originalId)
      );
    })
  );

  const skills = dedupeReferenceResources(
    context.manifest.resources.skills.map((rawSkill, index) => {
      const skillRecord = toRecord(rawSkill) || {};
      const originalId = normalizeResourceId(toTrimmedString(skillRecord.id), `skill-${index + 1}`);
      return mapScopedSummary(
        originalId,
        originalId,
        toTrimmedString(skillRecord.name),
        toTrimmedString(skillRecord.description),
        undefined,
        !selectedSkills || selectedSkills.has(originalId)
      );
    })
  );

  const widgets = dedupeReferenceResources(
    context.manifest.resources.widgets.map((rawWidget, index) => {
      const widgetRecord = toRecord(rawWidget) || {};
      const originalId = normalizeResourceId(
        toTrimmedString(widgetRecord.id),
        `widget-${index + 1}`
      );
      const scopedId = buildReferenceScopedResourceId(reference, originalId, `widget-${index + 1}`);
      return {
        id: scopedId,
        name: toTrimmedString(widgetRecord.name) || originalId,
        description: toTrimmedString(widgetRecord.description),
        icon: toTrimmedString(widgetRecord.icon)
          ? `/workspaces/${encodeURIComponent(reference.id)}/widgets/${encodeURIComponent(scopedId)}/icon`
          : undefined,
        readOnly: true,
        selected: !selectedWidgets || selectedWidgets.has(originalId),
      };
    })
  );

  const browserProfiles = dedupeReferenceResources(
    context.manifest.resources.browserProfiles.map((rawProfile, index) => {
      const originalId = normalizeResourceId(
        toTrimmedString(rawProfile.id) || toTrimmedString(rawProfile.name),
        `browser-profile-${index + 1}`
      );
      return mapScopedSummary(
        originalId,
        originalId,
        toTrimmedString(rawProfile.name),
        toTrimmedString(rawProfile.description),
        undefined,
        !selectedBrowserProfiles || selectedBrowserProfiles.has(originalId)
      );
    })
  );

  const containerProfiles = dedupeReferenceResources(
    context.manifest.resources.containerProfiles.map((rawProfile, index) => {
      const originalId = normalizeResourceId(
        toTrimmedString(rawProfile.id) || toTrimmedString(rawProfile.name),
        `container-profile-${index + 1}`
      );
      return mapScopedSummary(
        originalId,
        originalId,
        toTrimmedString(rawProfile.name),
        toTrimmedString(rawProfile.description),
        undefined,
        !selectedContainerProfiles || selectedContainerProfiles.has(originalId)
      );
    })
  );

  const desktopAppProfiles = dedupeReferenceResources(
    context.manifest.resources.desktopAppProfiles.map((rawProfile, index) => {
      const originalId = normalizeResourceId(
        toTrimmedString(rawProfile.id) || toTrimmedString(rawProfile.name),
        `desktop-app-profile-${index + 1}`
      );
      return mapScopedSummary(
        originalId,
        originalId,
        toTrimmedString(rawProfile.name),
        toTrimmedString(rawProfile.description),
        undefined,
        !selectedDesktopAppProfiles || selectedDesktopAppProfiles.has(originalId)
      );
    })
  );

  return {
    agents,
    tasks,
    customTools,
    skills,
    widgets,
    browserProfiles,
    containerProfiles,
    desktopAppProfiles,
  };
}

function stripVolatileDigestFields(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(entry => stripVolatileDigestFields(entry));
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  const record = value as Record<string, unknown>;
  const volatileKeys = new Set([
    'createdAt',
    'updatedAt',
    'lastUsed',
    'lastRunAt',
    'nextRunAt',
    'managedSourceUrl',
    'generatedAt',
  ]);
  const normalized: Record<string, unknown> = {};
  for (const key of Object.keys(record)) {
    if (volatileKeys.has(key)) {
      continue;
    }
    normalized[key] = stripVolatileDigestFields(record[key]);
  }
  return normalized;
}

function buildReferenceDigestResourceEntry(
  id: string,
  name: string | undefined,
  payload: unknown
): ReferenceDigestResourceEntry {
  return {
    id,
    ...(name ? { name } : {}),
    hash: hashSerialized(stripVolatileDigestFields(payload)),
  };
}

async function buildReferenceResourceDigest(
  storageManager: FileStorageManager,
  reference: PackageReferenceRecord
): Promise<ReferenceResourceDigest> {
  const selection = normalizeReferenceResourceSelection(reference.resourceSelection);
  const selectionHash = computeSelectionHash(selection);
  const snapshot = await getManagedResourcesSnapshot(storageManager, { bustCache: true });
  const context = await loadPackageContextFromReference(storageManager, reference);
  const groups = context
    ? buildReferenceResourceGroups(reference, context)
    : EMPTY_REFERENCE_RESOURCE_GROUPS;

  const agents = snapshot.agents
    .filter(entry => entry.source.workspaceId === reference.id)
    .map(entry => buildReferenceDigestResourceEntry(entry.id, entry.agent.name, entry.agent))
    .sort((left, right) => left.id.localeCompare(right.id));
  const tasks = snapshot.tasks
    .filter(entry => entry.source.workspaceId === reference.id)
    .map(entry => buildReferenceDigestResourceEntry(entry.id, entry.task.name, entry.task))
    .sort((left, right) => left.id.localeCompare(right.id));
  const customTools = snapshot.customTools
    .filter(entry => entry.source.workspaceId === reference.id)
    .map(entry => {
      const toolRecord = toRecord(entry.record?.tool);
      const toolName = toTrimmedString(toolRecord?.name);
      return buildReferenceDigestResourceEntry(entry.id, toolName, entry.record);
    })
    .sort((left, right) => left.id.localeCompare(right.id));
  const skills = snapshot.skills
    .filter(entry => entry.source.workspaceId === reference.id)
    .map(entry =>
      buildReferenceDigestResourceEntry(
        entry.id,
        typeof entry.skill?.name === 'string' ? (entry.skill.name as string) : undefined,
        entry.skill
      )
    )
    .sort((left, right) => left.id.localeCompare(right.id));
  const widgets = snapshot.widgets
    .filter(entry => entry.source.workspaceId === reference.id)
    .map(entry => buildReferenceDigestResourceEntry(entry.id, entry.widget.name, entry.widget))
    .sort((left, right) => left.id.localeCompare(right.id));

  const mapGroup = (values: ReferenceResourceSummary[]): ReferenceDigestResourceEntry[] =>
    values
      .filter(entry => entry.selected)
      .map(entry => buildReferenceDigestResourceEntry(entry.id, entry.name, entry))
      .sort((left, right) => left.id.localeCompare(right.id));

  const browserProfiles = mapGroup(groups.browserProfiles);
  const containerProfiles = mapGroup(groups.containerProfiles);
  const desktopAppProfiles = mapGroup(groups.desktopAppProfiles);

  const resources: Record<ReferenceResourceSelectionKind, ReferenceDigestResourceEntry[]> = {
    agents,
    tasks,
    customTools,
    skills,
    widgets,
    browserProfiles,
    containerProfiles,
    desktopAppProfiles,
  };

  const digestHash = createHash('sha256');
  digestHash.update(selectionHash);
  for (const kind of RESOURCE_SELECTION_KINDS) {
    digestHash.update(kind);
    for (const entry of resources[kind]) {
      digestHash.update(entry.id);
      digestHash.update(entry.hash);
    }
  }

  return {
    hash: digestHash.digest('hex'),
    generatedAt: new Date().toISOString(),
    selectionHash,
    resources,
  };
}

function getReferencePublishStatus(
  reference: PackageReferenceRecord,
  digest: ReferenceResourceDigest
): {
  hasUnpublishedChanges: boolean;
  lastPublishedAt?: string;
} {
  const lastPublishedDigestHash = reference.lastPublishedResourceDigest?.hash;
  const hasDigestChanges = !lastPublishedDigestHash || lastPublishedDigestHash !== digest.hash;
  const hasContentHashChanges =
    !reference.lastPublishedContentHash ||
    reference.lastPublishedContentHash !== reference.contentHash;
  return {
    hasUnpublishedChanges: hasDigestChanges || hasContentHashChanges,
    ...(reference.lastPublishedAt ? { lastPublishedAt: reference.lastPublishedAt } : {}),
  };
}

type ReferenceDigestChange = {
  kind: ReferenceResourceSelectionKind;
  changeType: 'added' | 'removed' | 'updated';
  id: string;
  name?: string;
};

function diffReferenceResourceDigests(
  previous: ReferenceResourceDigest | undefined,
  current: ReferenceResourceDigest
): ReferenceDigestChange[] {
  if (!previous) {
    const initial: ReferenceDigestChange[] = [];
    for (const kind of RESOURCE_SELECTION_KINDS) {
      for (const entry of current.resources[kind]) {
        initial.push({
          kind,
          changeType: 'added',
          id: entry.id,
          ...(entry.name ? { name: entry.name } : {}),
        });
      }
    }
    return initial;
  }

  const changes: ReferenceDigestChange[] = [];
  for (const kind of RESOURCE_SELECTION_KINDS) {
    const previousById = new Map((previous.resources[kind] || []).map(entry => [entry.id, entry]));
    const currentById = new Map((current.resources[kind] || []).map(entry => [entry.id, entry]));

    for (const [id, entry] of currentById.entries()) {
      const prior = previousById.get(id);
      if (!prior) {
        changes.push({
          kind,
          changeType: 'added',
          id,
          ...(entry.name ? { name: entry.name } : {}),
        });
        continue;
      }
      if (prior.hash !== entry.hash) {
        changes.push({
          kind,
          changeType: 'updated',
          id,
          ...(entry.name ? { name: entry.name } : {}),
        });
      }
    }

    for (const [id, entry] of previousById.entries()) {
      if (!currentById.has(id)) {
        changes.push({
          kind,
          changeType: 'removed',
          id,
          ...(entry.name ? { name: entry.name } : {}),
        });
      }
    }
  }

  return changes;
}

function buildReferenceApiKeyScopeId(workspaceId: string): string {
  return `${AGLIT_REFERENCE_API_KEY_NAMESPACE_PREFIX}:${workspaceId}`;
}

function sanitizeApiKeysForList(
  keys: Array<{ id: string; name: string; createdAt: string; lastUsed?: string; key?: string }>
): Array<{
  id: string;
  name: string;
  createdAt: string;
  lastUsed?: string;
  keyPreview: string;
  key?: string;
}> {
  return keys.map(entry => {
    const rawKey = typeof entry.key === 'string' ? entry.key : '';
    const keyPreview =
      rawKey.length >= 12 ? `${rawKey.slice(0, 8)}••••${rawKey.slice(-4)}` : '••••••••';
    return {
      id: entry.id,
      name: entry.name,
      createdAt: entry.createdAt,
      lastUsed: entry.lastUsed,
      keyPreview,
      key: rawKey || undefined,
    };
  });
}

function normalizePathForComparison(value: string): string {
  const resolved = path.resolve(value.trim());
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function resolveCanonicalCompanyName(
  companyId: string | undefined,
  companyName: string | undefined
): string | undefined {
  const normalizedCompanyId = toOptionalTrimmedString(companyId)?.toLowerCase();
  if (normalizedCompanyId) {
    const overrideName = COMPANY_NAME_OVERRIDES_BY_ID[normalizedCompanyId];
    if (overrideName) {
      return overrideName;
    }
  }
  return toOptionalTrimmedString(companyName);
}

function resolveCanonicalCompanyLogoUrl(
  companyId: string | undefined,
  companyLogoUrl: string | undefined
): string | undefined {
  const normalizedLogoUrl = toOptionalTrimmedString(companyLogoUrl);
  if (normalizedLogoUrl) {
    return normalizedLogoUrl;
  }

  const normalizedCompanyId = toOptionalTrimmedString(companyId)?.toLowerCase();
  if (normalizedCompanyId === AGLIT_COMPANY_DOMAIN) {
    return AGLIT_COMPANY_LOGO_URL;
  }

  return undefined;
}

function resolveCanonicalPrimaryAssistantName(
  slug: string | undefined,
  primaryAssistantName: string | undefined
): string | undefined {
  const normalizedSlug = toOptionalTrimmedString(slug)?.toLowerCase();
  if (normalizedSlug) {
    const overrideName = PRIMARY_ASSISTANT_NAME_OVERRIDES_BY_SLUG[normalizedSlug];
    if (overrideName) {
      return overrideName;
    }
  }
  return toOptionalTrimmedString(primaryAssistantName);
}

function parseReferenceRecency(record: PackageReferenceRecord): number {
  return Date.parse(record.lastCheckedAt || record.lastSyncedAt || '') || 0;
}

function buildReferenceScopeKey(record: PackageReferenceRecord): string {
  return [
    record.scopeType || '',
    record.scopeId || '',
    record.companyId || '',
    record.organizationId || '',
    record.teamId || '',
  ].join('|');
}

function buildReferenceIdentityKey(record: PackageReferenceRecord): string | null {
  const normalizedSlug = toOptionalTrimmedString(record.slug)?.toLowerCase();
  if (!normalizedSlug) {
    return null;
  }

  return `${buildReferenceScopeKey(record)}:${normalizedSlug}`;
}

function buildLocalReferenceDedupKey(record: PackageReferenceRecord): string | null {
  if (record.sourceType !== 'local_path' && record.sourceType !== 'package') {
    return null;
  }

  const packageRoot = firstNonEmptyString(record.packageRoot, record.sourcePath);
  if (!packageRoot || isHttpUrl(packageRoot)) {
    return null;
  }

  return `${buildReferenceScopeKey(record)}:${normalizePathForComparison(packageRoot)}`;
}

function isCodeWorkspaceReference(record: PackageReferenceRecord): boolean {
  return record.sourceType === 'local_path' || record.sourceType === 'package';
}

async function listReferences(
  storageManager: FileStorageManager,
  options?: {
    includeInternal?: boolean;
    requestedFilters?: RequestedReferenceFilters;
  }
): Promise<PackageReferenceRecord[]> {
  await seedCodeWorkspaceReferencesIfEmpty(storageManager);
  const keys = await storageManager.list(PACKAGE_TRACKING_DATABASE, REFERENCE_KEY_PREFIX);
  const records =
    (await listEffectivePackageReferences(
      storageManager
    )) as unknown as PackageReferenceRecord[];

  const baseRecords = records.filter(
    (record): record is PackageReferenceRecord => !!record && isCodeWorkspaceReference(record)
  );
  const normalizedWithManifest = await Promise.all(
    baseRecords.map(async record => {
      const context = await loadPackageContextFromReference(storageManager, record);
      if (!context) {
        return record;
      }
      const packageName = await readPackageNameFromPackageJson(context.packageRoot);
      const repositoryUrl = await readRepositoryUrlFromPackageJson(context.packageRoot);

      const defaultScopeType: PackageReferenceRecord['scopeType'] = context.manifest.teamId
        ? 'team'
        : context.manifest.organizationId
          ? 'organization'
          : 'company';
      const defaultScopeId =
        defaultScopeType === 'team'
          ? context.manifest.teamId
          : defaultScopeType === 'organization'
            ? context.manifest.organizationId
            : context.manifest.companyId;
      const counts = buildCounts(context);
      const scopeType =
        record.scopeType === 'company' ||
        record.scopeType === 'organization' ||
        record.scopeType === 'team'
          ? record.scopeType
          : defaultScopeType;

      return {
        ...record,
        id: resolvePinnedWorkspaceIdFromManifest(context.manifest) || record.id,
        slug: context.manifest.slug,
        displayName: context.manifest.displayName,
        packageName: firstNonEmptyString(packageName, record.packageName),
        repositoryUrl: firstNonEmptyString(repositoryUrl, record.repositoryUrl),
        version: context.manifest.version ?? record.version,
        source: context.source,
        counts,
        scopeType,
        scopeId: firstNonEmptyString(record.scopeId, defaultScopeId),
        companyId: context.manifest.companyId,
        companyName: resolveCanonicalCompanyName(
          context.manifest.companyId,
          context.manifest.companyName
        ),
        organizationId: firstNonEmptyString(
          context.manifest.organizationId,
          record.organizationId,
          scopeType === 'organization' ? record.scopeId : undefined
        ),
        teamId: firstNonEmptyString(
          context.manifest.teamId,
          record.teamId,
          scopeType === 'team' ? record.scopeId : undefined
        ),
        organizationName: firstNonEmptyString(
          context.manifest.organizationName,
          record.organizationName
        ),
        teamName: firstNonEmptyString(context.manifest.teamName, record.teamName),
        companyLogoUrl: resolveCanonicalCompanyLogoUrl(
          context.manifest.companyId,
          firstNonEmptyString(context.manifest.companyLogoUrl, record.companyLogoUrl)
        ),
        remoteAccessAllowedEmailPatterns: normalizeRemoteAccessAllowedEmailPatterns(
          firstDefinedValue(
            context.manifest.remoteAccessAllowedEmailPatterns,
            record.remoteAccessAllowedEmailPatterns
          ),
          context.manifest.companyId
        ),
        primaryAssistantAgentId: scopeReferencePrimaryAssistantAgentId(
          resolvePinnedWorkspaceIdFromManifest(context.manifest) || record.id,
          firstNonEmptyString(
            context.manifest.primaryAssistantAgentId,
            record.primaryAssistantAgentId
          )
        ),
        primaryAssistantName: resolveCanonicalPrimaryAssistantName(
          context.manifest.slug,
          firstNonEmptyString(context.manifest.primaryAssistantName, record.primaryAssistantName)
        ),
        primaryAssistantShortDescription: firstNonEmptyString(
          context.manifest.primaryAssistantShortDescription,
          record.primaryAssistantShortDescription
        ),
        primaryAssistantExamplePhrases:
          resolveManifestPrimaryAssistantExamplePhrases(context.manifest).length > 0
            ? resolveManifestPrimaryAssistantExamplePhrases(context.manifest)
            : record.primaryAssistantExamplePhrases,
        websiteBranding:
          normalizeWebsiteBranding(context.manifest.websiteBranding) ||
          normalizeWebsiteBranding(record.websiteBranding),
      };
    })
  );

  const normalized = normalizedWithManifest.map(record => {
    const scopeType =
      record.scopeType === 'team' ||
      record.scopeType === 'organization' ||
      record.scopeType === 'company'
        ? record.scopeType
        : undefined;
    const scopeId = toOptionalTrimmedString(record.scopeId);
    const inferredCompanyId = scopeType === 'company' ? scopeId : undefined;
    const inferredOrganizationId = scopeType === 'organization' ? scopeId : undefined;
    const inferredTeamId = scopeType === 'team' ? scopeId : undefined;
    const companyId = firstNonEmptyString(record.companyId, inferredCompanyId);
    const organizationId = firstNonEmptyString(record.organizationId, inferredOrganizationId);
    const teamId = firstNonEmptyString(record.teamId, inferredTeamId);

    return {
      ...record,
      scopeType,
      scopeId,
      packageName: firstNonEmptyString(record.packageName),
      repositoryUrl: firstNonEmptyString(record.repositoryUrl),
      clonePath: firstNonEmptyString(record.clonePath),
      companyId,
      organizationId,
      teamId,
      resourceSelection: normalizeReferenceResourceSelection(record.resourceSelection),
      companyName: resolveCanonicalCompanyName(
        companyId,
        firstNonEmptyString(
          record.companyName,
          companyId === AGLIT_COMPANY_DOMAIN ? AGLIT_COMPANY_NAME : undefined
        )
      ),
      organizationName: firstNonEmptyString(record.organizationName),
      teamName: firstNonEmptyString(record.teamName),
      companyLogoUrl: resolveCanonicalCompanyLogoUrl(companyId, record.companyLogoUrl),
      remoteAccessAllowedEmailPatterns: normalizeRemoteAccessAllowedEmailPatterns(
        record.remoteAccessAllowedEmailPatterns,
        companyId
      ),
      primaryAssistantAgentId: scopeReferencePrimaryAssistantAgentId(
        record.id,
        firstNonEmptyString(record.primaryAssistantAgentId)
      ),
      primaryAssistantName: resolveCanonicalPrimaryAssistantName(
        record.slug,
        firstNonEmptyString(record.primaryAssistantName)
      ),
      primaryAssistantShortDescription: firstNonEmptyString(
        record.primaryAssistantShortDescription
      ),
      primaryAssistantExamplePhrases: normalizePrimaryAssistantExamplePhrases(
        record.primaryAssistantExamplePhrases
      ),
      websiteBranding: normalizeWebsiteBranding(record.websiteBranding),
    };
  });

  const dedupedByIdentity = new Map<string, PackageReferenceRecord>();
  const passthroughByIdentity: PackageReferenceRecord[] = [];
  for (const record of normalized) {
    const identityKey = buildReferenceIdentityKey(record);
    if (!identityKey) {
      passthroughByIdentity.push(record);
      continue;
    }

    const existing = dedupedByIdentity.get(identityKey);
    if (!existing) {
      dedupedByIdentity.set(identityKey, record);
      continue;
    }

    const existingIsCodeReference = isCodeWorkspaceReference(existing);
    const nextIsCodeReference = isCodeWorkspaceReference(record);
    if (nextIsCodeReference && !existingIsCodeReference) {
      dedupedByIdentity.set(identityKey, record);
      continue;
    }
    if (existingIsCodeReference && !nextIsCodeReference) {
      continue;
    }
    if (parseReferenceRecency(record) > parseReferenceRecency(existing)) {
      dedupedByIdentity.set(identityKey, record);
    }
  }

  const identityDeduped = [...passthroughByIdentity, ...Array.from(dedupedByIdentity.values())];
  const dedupedLocals = new Map<string, PackageReferenceRecord>();
  const passthrough: PackageReferenceRecord[] = [];
  for (const record of identityDeduped) {
    const dedupKey = buildLocalReferenceDedupKey(record);
    if (!dedupKey) {
      passthrough.push(record);
      continue;
    }

    const existing = dedupedLocals.get(dedupKey);
    if (!existing || parseReferenceRecency(record) > parseReferenceRecency(existing)) {
      dedupedLocals.set(dedupKey, record);
    }
  }

  const deduped = [...passthrough, ...Array.from(dedupedLocals.values())];
  const filtered = hasRequestedReferenceFilters(options?.requestedFilters)
    ? deduped.filter(record =>
        doesReferenceMatchRequestedFilters(record, options?.requestedFilters)
      )
    : deduped;

  const finalReferences = filtered
    .filter(record => (options?.includeInternal ? true : !isInternalReferenceRecord(record)))
    .sort((a, b) => parseReferenceRecency(b) - parseReferenceRecency(a));

  console.info('[workspaces:listReferences]', {
    userDataPath: storageManager.userDataPath,
    keyCount: keys.length,
    baseRecordCount: baseRecords.length,
    normalizedCount: normalized.length,
    dedupedCount: deduped.length,
    finalCount: finalReferences.length,
    includeInternal: options?.includeInternal === true,
    requestedFilters: options?.requestedFilters ?? null,
    sample: finalReferences.slice(0, 8).map(record => ({
      id: record.id,
      slug: record.slug,
      sourceType: record.sourceType,
      origin: record.origin,
      companyId: record.companyId,
      scopeType: record.scopeType,
      scopeId: record.scopeId,
    })),
  });

  return finalReferences;
}

async function findLatestLocalReferenceByPackageRoot(
  storageManager: FileStorageManager,
  packageRoot: string
): Promise<PackageReferenceRecord | null> {
  const targetRoot = normalizePathForComparison(packageRoot);
  const keys = await storageManager.list(PACKAGE_TRACKING_DATABASE, REFERENCE_KEY_PREFIX);

  let latest: PackageReferenceRecord | null = null;
  for (const key of keys) {
    const record = await storageManager.get<PackageReferenceRecord>(PACKAGE_TRACKING_DATABASE, key);
    if (!record) {
      continue;
    }
    if (record.sourceType !== 'local_path' && record.sourceType !== 'package') {
      continue;
    }

    const candidateRoot = firstNonEmptyString(record.packageRoot, record.sourcePath);
    if (!candidateRoot || isHttpUrl(candidateRoot)) {
      continue;
    }
    if (normalizePathForComparison(candidateRoot) !== targetRoot) {
      continue;
    }

    if (!latest || parseReferenceRecency(record) > parseReferenceRecency(latest)) {
      latest = record;
    }
  }

  return latest;
}

async function findExistingScopedReference(
  storageManager: FileStorageManager,
  params: {
    scopeType: 'company' | 'organization' | 'team';
    scopeId: string;
    sourceType: 'local_path' | 'zip_url' | 'package';
    sourceReference: string;
    slug?: string;
  }
): Promise<PackageReferenceRecord | null> {
  const normalizedScopeType = params.scopeType;
  const normalizedScopeId = params.scopeId.trim();
  const normalizedSourceReference = normalizeSourceReferenceForComparison(params.sourceReference);
  const normalizedSlug = toOptionalTrimmedString(params.slug)?.toLowerCase();
  const keys = await storageManager.list(PACKAGE_TRACKING_DATABASE, REFERENCE_KEY_PREFIX);

  let latest: PackageReferenceRecord | null = null;
  for (const key of keys) {
    const record = await storageManager.get<PackageReferenceRecord>(PACKAGE_TRACKING_DATABASE, key);
    if (!record) {
      continue;
    }
    if (record.scopeType !== normalizedScopeType) {
      continue;
    }
    if ((record.scopeId || '').trim() !== normalizedScopeId) {
      continue;
    }
    if (record.sourceType !== params.sourceType) {
      continue;
    }
    const recordSourceReference = firstNonEmptyString(record.sourceReference, record.sourcePath);
    if (!recordSourceReference) {
      continue;
    }
    if (
      normalizeSourceReferenceForComparison(recordSourceReference) !== normalizedSourceReference
    ) {
      continue;
    }
    if (normalizedSlug && (record.slug || '').trim().toLowerCase() !== normalizedSlug) {
      continue;
    }
    if (!latest || parseReferenceRecency(record) > parseReferenceRecency(latest)) {
      latest = record;
    }
  }

  return latest;
}

async function disableDuplicateLocalReferencesForPackageRoot(
  storageManager: FileStorageManager,
  keepRecord: PackageReferenceRecord,
  packageRoot: string,
  actor: string
): Promise<number> {
  const keepDedupKey = `${buildReferenceScopeKey(keepRecord)}:${normalizePathForComparison(packageRoot)}`;
  const keys = await storageManager.list(PACKAGE_TRACKING_DATABASE, REFERENCE_KEY_PREFIX);
  let disabledCount = 0;

  for (const key of keys) {
    const record = await storageManager.get<PackageReferenceRecord>(PACKAGE_TRACKING_DATABASE, key);
    if (!record || record.id === keepRecord.id) {
      continue;
    }
    if (record.enabled === false) {
      continue;
    }

    const dedupKey = buildLocalReferenceDedupKey(record);
    if (!dedupKey || dedupKey !== keepDedupKey) {
      continue;
    }

    const updated = appendReferenceHistory(
      {
        ...record,
        enabled: false,
        lastCheckedAt: new Date().toISOString(),
      },
      createHistoryEntry({
        actor,
        action: 'reference_auto_disabled_duplicate',
        summary: `Disabled duplicate local package pointer in favor of ${keepRecord.id}.`,
        changedFields: ['enabled'],
      })
    );

    await storageManager.put(PACKAGE_TRACKING_DATABASE, key, updated);
    disabledCount += 1;
  }

  return disabledCount;
}

async function disableDuplicateReferencesForIdentity(
  storageManager: FileStorageManager,
  keepRecord: PackageReferenceRecord,
  actor: string
): Promise<number> {
  const keepIdentityKey = buildReferenceIdentityKey(keepRecord);
  if (!keepIdentityKey) {
    return 0;
  }

  const keys = await storageManager.list(PACKAGE_TRACKING_DATABASE, REFERENCE_KEY_PREFIX);
  let disabledCount = 0;

  for (const key of keys) {
    const record = await storageManager.get<PackageReferenceRecord>(PACKAGE_TRACKING_DATABASE, key);
    if (!record || record.id === keepRecord.id || record.enabled === false) {
      continue;
    }
    if (buildReferenceIdentityKey(record) !== keepIdentityKey) {
      continue;
    }

    const updated = appendReferenceHistory(
      {
        ...record,
        enabled: false,
        lastCheckedAt: new Date().toISOString(),
      },
      createHistoryEntry({
        actor,
        action: 'reference_auto_disabled_duplicate',
        summary: `Disabled duplicate workspace reference in favor of ${keepRecord.id}.`,
        changedFields: ['enabled'],
      })
    );

    await storageManager.put(PACKAGE_TRACKING_DATABASE, key, updated);
    disabledCount += 1;
  }

  return disabledCount;
}

async function getAutoRefreshState(
  storageManager: FileStorageManager
): Promise<PackageAutoRefreshState> {
  const state = await storageManager.get<PackageAutoRefreshState>(
    PACKAGE_TRACKING_DATABASE,
    AUTO_REFRESH_STATE_KEY
  );
  if (!state || typeof state !== 'object') {
    return {};
  }
  return state;
}

async function putAutoRefreshState(
  storageManager: FileStorageManager,
  state: PackageAutoRefreshState
): Promise<void> {
  await storageManager.put(PACKAGE_TRACKING_DATABASE, AUTO_REFRESH_STATE_KEY, state);
}

function buildCounts(context: LoadedPackageContext): PackageReferenceRecord['counts'] {
  return {
    agents: context.manifest.resources.agents.length,
    tasks: context.manifest.resources.tasks.length,
    browserProfiles: context.manifest.resources.browserProfiles.length,
    terminalProfiles: context.manifest.resources.containerProfiles.length,
    desktopAppProfiles: context.manifest.resources.desktopAppProfiles.length,
    customTools: context.manifest.resources.customTools.length,
    skills: context.manifest.resources.skills.length,
    widgets: context.manifest.resources.widgets.length,
  };
}

async function buildReferenceRecordFromContext(
  context: LoadedPackageContext,
  updatePreference: UpdatePreference,
  existing: PackageReferenceRecord | null,
  options?: {
    workspaceId?: string;
  }
): Promise<PackageReferenceRecord> {
  const nowIso = new Date().toISOString();
  const pinnedWorkspaceId = resolvePinnedWorkspaceIdFromManifest(context.manifest);
  const workspaceId =
    toOptionalTrimmedString(options?.workspaceId) ||
    pinnedWorkspaceId ||
    toOptionalTrimmedString(existing?.id) ||
    createDeterministicReferenceIdFromSeed(
      `local:${context.packageRoot}:${context.manifest.slug}:${context.manifest.companyId || ''}`
    );
  const fingerprint = await collectFingerprint(context);
  const defaultScopeType: PackageReferenceRecord['scopeType'] = context.manifest.teamId
    ? 'team'
    : context.manifest.organizationId
      ? 'organization'
      : 'company';
  const defaultScopeId =
    defaultScopeType === 'team'
      ? context.manifest.teamId
      : defaultScopeType === 'organization'
        ? context.manifest.organizationId
        : context.manifest.companyId;
  const existingScopeType =
    existing?.scopeType === 'company' ||
    existing?.scopeType === 'organization' ||
    existing?.scopeType === 'team'
      ? existing.scopeType
      : undefined;
  const existingScopeId = toOptionalTrimmedString(existing?.scopeId);
  const existingCompanyId = toOptionalTrimmedString(existing?.companyId);
  const existingOrganizationId = toOptionalTrimmedString(existing?.organizationId);
  const existingTeamId = toOptionalTrimmedString(existing?.teamId);
  const packageName = await readPackageNameFromPackageJson(context.packageRoot);
  const repositoryUrl = await readRepositoryUrlFromPackageJson(context.packageRoot);

  return {
    id: workspaceId,
    slug: context.manifest.slug,
    displayName: context.manifest.displayName,
    packageName: firstNonEmptyString(packageName, existing?.packageName),
    repositoryUrl: firstNonEmptyString(repositoryUrl, existing?.repositoryUrl),
    sourceType: 'local_path',
    sourcePath: context.packageRoot,
    sourceReference: context.packageRoot,
    packageRoot: context.packageRoot,
    defaultsRoot: context.defaultsRoot,
    clonePath: firstNonEmptyString(existing?.clonePath, context.packageRoot),
    origin: existing?.origin || 'local',
    version: context.manifest.version,
    source: context.source,
    updatePreference,
    enabled: existing?.enabled ?? true,
    lastCheckedAt: nowIso,
    lastSyncedAt: nowIso,
    lastModifiedAt: fingerprint.lastModifiedAt,
    contentHash: fingerprint.contentHash,
    counts: buildCounts(context),
    lastError: undefined,
    scopeType: existingScopeType ?? defaultScopeType,
    scopeId: firstNonEmptyString(existingScopeId, defaultScopeId),
    companyId: firstNonEmptyString(context.manifest.companyId, existingCompanyId),
    organizationId: firstNonEmptyString(context.manifest.organizationId, existingOrganizationId),
    teamId: firstNonEmptyString(context.manifest.teamId, existingTeamId),
    companyName: resolveCanonicalCompanyName(
      context.manifest.companyId,
      firstNonEmptyString(context.manifest.companyName, existing?.companyName)
    ),
    organizationName: firstNonEmptyString(
      context.manifest.organizationName,
      existing?.organizationName
    ),
    teamName: firstNonEmptyString(context.manifest.teamName, existing?.teamName),
    companyLogoUrl: firstNonEmptyString(context.manifest.companyLogoUrl, existing?.companyLogoUrl),
    remoteAccessAllowedEmailPatterns: normalizeRemoteAccessAllowedEmailPatterns(
      firstDefinedValue(
        context.manifest.remoteAccessAllowedEmailPatterns,
        existing?.remoteAccessAllowedEmailPatterns
      ),
      context.manifest.companyId
    ),
    primaryAssistantAgentId: scopeReferencePrimaryAssistantAgentId(
      workspaceId,
      firstNonEmptyString(
        context.manifest.primaryAssistantAgentId,
        existing?.primaryAssistantAgentId
      )
    ),
    primaryAssistantName: resolveCanonicalPrimaryAssistantName(
      context.manifest.slug,
      firstNonEmptyString(context.manifest.primaryAssistantName, existing?.primaryAssistantName)
    ),
    primaryAssistantShortDescription: firstNonEmptyString(
      context.manifest.primaryAssistantShortDescription,
      existing?.primaryAssistantShortDescription
    ),
    primaryAssistantExamplePhrases:
      resolveManifestPrimaryAssistantExamplePhrases(context.manifest).length > 0
        ? resolveManifestPrimaryAssistantExamplePhrases(context.manifest)
        : existing?.primaryAssistantExamplePhrases,
    websiteBranding:
      normalizeWebsiteBranding(context.manifest.websiteBranding) ||
      normalizeWebsiteBranding(existing?.websiteBranding),
    resourceSelection: normalizeReferenceResourceSelection(existing?.resourceSelection),
    lastPublishedAt: existing?.lastPublishedAt,
    lastPublishedContentHash: existing?.lastPublishedContentHash,
    lastPublishedResourceDigest: existing?.lastPublishedResourceDigest,
    changeHistory: existing?.changeHistory || [],
  };
}

async function refreshReference(
  storageManager: FileStorageManager,
  record: PackageReferenceRecord,
  options?: {
    applyUpdates?: boolean;
    actor?: string;
  }
): Promise<RefreshReferenceResult> {
  const applyUpdates = options?.applyUpdates ?? true;
  const actor = toOptionalTrimmedString(options?.actor) || 'system';

  const context = await loadPackageContextFromReference(storageManager, record);
  if (!context) {
    const shouldPruneMissingReference =
      record.sourceType === 'local_path' || record.sourceType === 'package';

    if (shouldPruneMissingReference) {
      await storageManager.delete(PACKAGE_TRACKING_DATABASE, `${REFERENCE_KEY_PREFIX}${record.id}`);

      return {
        workspaceId: record.id,
        slug: record.slug,
        changed: true,
        applied: true,
        removed: true,
        latestHash: record.contentHash,
        latestVersion: record.version,
        lastModifiedAt: record.lastModifiedAt,
        counts: record.counts || emptyReferenceCounts(),
        error:
          record.sourceType === 'local_path'
            ? `Pruned missing local reference: ${record.sourcePath || 'unknown'}`
            : 'Pruned missing package reference.',
      };
    }

    let updatedRecord: PackageReferenceRecord = {
      ...record,
      lastCheckedAt: new Date().toISOString(),
      lastError:
        record.sourceType === 'local_path'
          ? `Source path no longer resolves: ${record.sourcePath || 'unknown'}`
          : undefined,
    };
    updatedRecord = appendReferenceHistory(
      updatedRecord,
      createHistoryEntry({
        actor,
        action: 'refresh_failed',
        summary: 'Refresh check failed because source was unavailable.',
        changedFields: ['lastError'],
      })
    );

    await storageManager.put(
      PACKAGE_TRACKING_DATABASE,
      `${REFERENCE_KEY_PREFIX}${record.id}`,
      updatedRecord
    );

    return {
      workspaceId: record.id,
      slug: record.slug,
      changed: false,
      applied: true,
      latestHash: record.contentHash,
      latestVersion: record.version,
      lastModifiedAt: record.lastModifiedAt,
      counts: record.counts || emptyReferenceCounts(),
      error: updatedRecord.lastError,
    };
  }

  const nowIso = new Date().toISOString();
  const fingerprint = await collectFingerprint(context);
  const latestVersion = context.manifest.version;
  const latestHash = fingerprint.contentHash;
  const changed =
    latestHash !== record.contentHash ||
    (latestVersion || '') !== (record.version || '') ||
    context.source !== record.source;

  if (changed && applyUpdates) {
    const nextResolvedPath = context.packageRoot;
    const packageName = await readPackageNameFromPackageJson(context.packageRoot);
    const repositoryUrl = await readRepositoryUrlFromPackageJson(context.packageRoot);
    let updatedRecord: PackageReferenceRecord = {
      ...record,
      slug: context.manifest.slug,
      displayName: context.manifest.displayName,
      packageName: firstNonEmptyString(packageName, record.packageName),
      repositoryUrl: firstNonEmptyString(repositoryUrl, record.repositoryUrl),
      sourcePath:
        record.sourceType === 'local_path'
          ? nextResolvedPath
          : record.sourcePath || nextResolvedPath,
      sourceReference:
        record.sourceType === 'local_path'
          ? nextResolvedPath
          : record.sourceReference || `package:${context.manifest.slug}`,
      packageRoot: context.packageRoot,
      defaultsRoot: context.defaultsRoot,
      version: latestVersion,
      source: context.source,
      lastCheckedAt: nowIso,
      lastSyncedAt: nowIso,
      lastModifiedAt: fingerprint.lastModifiedAt,
      contentHash: latestHash,
      counts: buildCounts(context),
      companyId: firstNonEmptyString(context.manifest.companyId, record.companyId),
      organizationId: firstNonEmptyString(context.manifest.organizationId, record.organizationId),
      teamId: firstNonEmptyString(context.manifest.teamId, record.teamId),
      companyName: resolveCanonicalCompanyName(
        context.manifest.companyId,
        firstNonEmptyString(context.manifest.companyName, record.companyName)
      ),
      organizationName: firstNonEmptyString(
        context.manifest.organizationName,
        record.organizationName
      ),
      teamName: firstNonEmptyString(context.manifest.teamName, record.teamName),
      companyLogoUrl: firstNonEmptyString(context.manifest.companyLogoUrl, record.companyLogoUrl),
      remoteAccessAllowedEmailPatterns: normalizeRemoteAccessAllowedEmailPatterns(
        firstDefinedValue(
          context.manifest.remoteAccessAllowedEmailPatterns,
          record.remoteAccessAllowedEmailPatterns
        ),
        context.manifest.companyId
      ),
      primaryAssistantAgentId: scopeReferencePrimaryAssistantAgentId(
        record.id,
        firstNonEmptyString(
          context.manifest.primaryAssistantAgentId,
          record.primaryAssistantAgentId
        )
      ),
      primaryAssistantName: resolveCanonicalPrimaryAssistantName(
        context.manifest.slug,
        firstNonEmptyString(context.manifest.primaryAssistantName, record.primaryAssistantName)
      ),
      primaryAssistantShortDescription: firstNonEmptyString(
        context.manifest.primaryAssistantShortDescription,
        record.primaryAssistantShortDescription
      ),
      primaryAssistantExamplePhrases:
        resolveManifestPrimaryAssistantExamplePhrases(context.manifest).length > 0
          ? resolveManifestPrimaryAssistantExamplePhrases(context.manifest)
          : record.primaryAssistantExamplePhrases,
      websiteBranding:
        normalizeWebsiteBranding(context.manifest.websiteBranding) ||
        normalizeWebsiteBranding(record.websiteBranding),
      lastError: undefined,
    };
    updatedRecord = appendReferenceHistory(
      updatedRecord,
      createHistoryEntry({
        actor,
        action: 'refresh_applied',
        summary: 'Applied latest package pointer state.',
        changedFields: extractChangedFields(record, updatedRecord),
      })
    );

    await storageManager.put(
      PACKAGE_TRACKING_DATABASE,
      `${REFERENCE_KEY_PREFIX}${record.id}`,
      updatedRecord
    );

    return {
      workspaceId: updatedRecord.id,
      slug: updatedRecord.slug,
      changed,
      applied: true,
      latestVersion: updatedRecord.version,
      latestHash: updatedRecord.contentHash,
      lastModifiedAt: updatedRecord.lastModifiedAt,
      counts: updatedRecord.counts || emptyReferenceCounts(),
    };
  }

  if (!changed) {
    let updatedRecord: PackageReferenceRecord = {
      ...record,
      lastCheckedAt: nowIso,
      lastError: undefined,
    };
    updatedRecord = appendReferenceHistory(
      updatedRecord,
      createHistoryEntry({
        actor,
        action: 'refresh_checked',
        summary: 'Checked for updates. No changes found.',
        changedFields: [],
      })
    );

    await storageManager.put(
      PACKAGE_TRACKING_DATABASE,
      `${REFERENCE_KEY_PREFIX}${record.id}`,
      updatedRecord
    );
  }

  return {
    workspaceId: record.id,
    slug: context.manifest.slug,
    changed,
    applied: changed ? applyUpdates : true,
    latestVersion,
    latestHash,
    lastModifiedAt: fingerprint.lastModifiedAt,
    counts: buildCounts(context) || emptyReferenceCounts(),
  };
}

function resolveScopedNames(payload: ScopedReferencePayload): {
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  remoteAccessAllowedEmailPatterns?: string[];
} {
  const metadata = toRecord(payload.metadata) || {};
  const companyId =
    payload.scopeType === 'company' ? payload.scopeId : toOptionalTrimmedString(metadata.companyId);
  const organizationId =
    payload.scopeType === 'organization'
      ? payload.scopeId
      : toOptionalTrimmedString(metadata.organizationId);
  const teamId =
    payload.scopeType === 'team' ? payload.scopeId : toOptionalTrimmedString(metadata.teamId);

  const companyName = toOptionalTrimmedString(metadata.companyName);
  const organizationName = toOptionalTrimmedString(metadata.organizationName);
  const teamName = toOptionalTrimmedString(metadata.teamName);
  const companyLogoUrl = toOptionalTrimmedString(metadata.companyLogoUrl);
  const hasExplicitRemoteAccessAllowedEmailPatterns = Object.prototype.hasOwnProperty.call(
    metadata,
    'remoteAccessAllowedEmailPatterns'
  );
  const remoteAccessAllowedEmailPatterns = normalizeRemoteAccessAllowedEmailPatterns(
    metadata.remoteAccessAllowedEmailPatterns,
    companyId
  );

  return {
    ...(companyId ? { companyId } : {}),
    ...(organizationId ? { organizationId } : {}),
    ...(teamId ? { teamId } : {}),
    ...(companyName ? { companyName } : {}),
    ...(organizationName ? { organizationName } : {}),
    ...(teamName ? { teamName } : {}),
    ...(companyLogoUrl ? { companyLogoUrl } : {}),
    ...(hasExplicitRemoteAccessAllowedEmailPatterns ? { remoteAccessAllowedEmailPatterns } : {}),
  };
}

async function buildServerReferenceRecord(
  storageManager: FileStorageManager,
  payload: ScopedReferencePayload,
  existing: PackageReferenceRecord | null
): Promise<PackageReferenceRecord> {
  const nowIso = new Date().toISOString();
  const normalizedSlug = toOptionalTrimmedString(payload.slug) || DEFAULT_PACKAGE_SLUG;
  const sourceReference = payload.source.trim();
  const sourceType = payload.sourceType;
  const seed = `${payload.scopeType}:${payload.scopeId}:${sourceType}:${sourceReference}:${normalizedSlug}`;
  const requestedWorkspaceId =
    toOptionalTrimmedString(payload.id) ||
    toOptionalTrimmedString(existing?.id) ||
    createDeterministicReferenceIdFromSeed(`server:${seed}`);

  let resolvedContext: LoadedPackageContext | null = null;
  let sourcePath =
    sourceType === 'local_path'
      ? toOptionalTrimmedString(sourceReference) || sourceReference
      : undefined;
  let packageRoot = existing?.packageRoot;
  let defaultsRoot = existing?.defaultsRoot;
  let source = existing?.source;
  let counts = existing?.counts || emptyReferenceCounts();
  let contentHash = existing?.contentHash || createHash('sha256').update(seed).digest('hex');
  let lastModifiedAt = existing?.lastModifiedAt;

  if (sourceType === 'local_path') {
    const context = await loadPackageContext(sourcePath);
    if (context) {
      resolvedContext = context;
      packageRoot = context.packageRoot;
      defaultsRoot = context.defaultsRoot;
      source = context.source;
      counts = buildCounts(context);
      const fingerprint = await collectFingerprint(context);
      contentHash = fingerprint.contentHash;
      lastModifiedAt = fingerprint.lastModifiedAt;
      sourcePath = context.packageRoot;
    }
  } else if (sourceType === 'package') {
    const sourceContext = await loadPackageContextFromReference(storageManager, {
      id: requestedWorkspaceId,
      slug: normalizedSlug,
      sourceType,
      sourceReference,
      updatePreference: 'latest',
      enabled: true,
      lastCheckedAt: nowIso,
      lastSyncedAt: nowIso,
      contentHash,
      counts,
    });
    if (sourceContext) {
      resolvedContext = sourceContext;
      packageRoot = sourceContext.packageRoot;
      defaultsRoot = sourceContext.defaultsRoot;
      source = sourceContext.source;
      counts = buildCounts(sourceContext);
      const fingerprint = await collectFingerprint(sourceContext);
      contentHash = fingerprint.contentHash;
      lastModifiedAt = fingerprint.lastModifiedAt;
    }
  }

  const displayName =
    toOptionalTrimmedString(payload.displayName) ||
    resolvedContext?.manifest.displayName ||
    existing?.displayName;
  const version =
    toOptionalTrimmedString(payload.version) ||
    resolvedContext?.manifest.version ||
    existing?.version;
  const slug = resolvedContext?.manifest.slug || normalizedSlug;
  const workspaceId =
    (resolvedContext
      ? resolvePinnedWorkspaceIdFromManifest(resolvedContext.manifest)
      : undefined) || requestedWorkspaceId;

  const scopedNames = resolveScopedNames(payload);
  const companyId = scopedNames.companyId;
  const companyName =
    scopedNames.companyName ||
    (companyId === AGLIT_COMPANY_DOMAIN ? AGLIT_COMPANY_NAME : existing?.companyName);
  const companyLogoUrl =
    scopedNames.companyLogoUrl ||
    (companyId === AGLIT_COMPANY_DOMAIN ? AGLIT_COMPANY_LOGO_URL : existing?.companyLogoUrl);
  const remoteAccessAllowedEmailPatterns = normalizeRemoteAccessAllowedEmailPatterns(
    firstDefinedValue(
      scopedNames.remoteAccessAllowedEmailPatterns,
      resolvedContext?.manifest.remoteAccessAllowedEmailPatterns,
      existing?.remoteAccessAllowedEmailPatterns
    ),
    companyId
  );

  return {
    id: workspaceId,
    slug,
    displayName,
    sourceType,
    sourcePath,
    sourceReference,
    packageRoot,
    defaultsRoot,
    origin: 'server',
    version,
    source,
    updatePreference: existing?.updatePreference || 'latest',
    enabled: typeof payload.enabled === 'boolean' ? payload.enabled : (existing?.enabled ?? true),
    lastCheckedAt: nowIso,
    lastSyncedAt: nowIso,
    lastModifiedAt,
    contentHash,
    counts,
    lastError: undefined,
    scopeType: payload.scopeType,
    scopeId: payload.scopeId,
    companyId,
    organizationId: scopedNames.organizationId,
    teamId: scopedNames.teamId,
    companyName,
    organizationName: scopedNames.organizationName || existing?.organizationName,
    teamName: scopedNames.teamName || existing?.teamName,
    companyLogoUrl,
    remoteAccessAllowedEmailPatterns,
    primaryAssistantAgentId: scopeReferencePrimaryAssistantAgentId(
      workspaceId,
      firstNonEmptyString(
        resolvedContext?.manifest.primaryAssistantAgentId,
        existing?.primaryAssistantAgentId
      )
    ),
    primaryAssistantName: resolveCanonicalPrimaryAssistantName(
      slug,
      firstNonEmptyString(
        resolvedContext?.manifest.primaryAssistantName,
        existing?.primaryAssistantName
      )
    ),
    primaryAssistantShortDescription: firstNonEmptyString(
      resolvedContext?.manifest.primaryAssistantShortDescription,
      existing?.primaryAssistantShortDescription
    ),
    primaryAssistantExamplePhrases: resolvedContext?.manifest
      ? resolveManifestPrimaryAssistantExamplePhrases(resolvedContext.manifest)
      : existing?.primaryAssistantExamplePhrases,
    websiteBranding:
      normalizeWebsiteBranding(resolvedContext?.manifest.websiteBranding) ||
      normalizeWebsiteBranding((toRecord(payload.metadata) || {}).websiteBranding) ||
      normalizeWebsiteBranding(existing?.websiteBranding),
    packageName: firstNonEmptyString(
      resolvedContext
        ? await readPackageNameFromPackageJson(resolvedContext.packageRoot)
        : undefined,
      toOptionalTrimmedString((toRecord(payload.metadata) || {}).packageName),
      existing?.packageName
    ),
    repositoryUrl: firstNonEmptyString(
      resolvedContext
        ? await readRepositoryUrlFromPackageJson(resolvedContext.packageRoot)
        : undefined,
      toOptionalTrimmedString((toRecord(payload.metadata) || {}).repositoryUrl),
      existing?.repositoryUrl
    ),
    clonePath: firstNonEmptyString(existing?.clonePath),
    resourceSelection: normalizeReferenceResourceSelection(existing?.resourceSelection),
    lastPublishedAt: existing?.lastPublishedAt,
    lastPublishedContentHash: existing?.lastPublishedContentHash,
    lastPublishedResourceDigest: existing?.lastPublishedResourceDigest,
    changeHistory: existing?.changeHistory || [],
  };
}

async function syncServerReferences(
  storageManager: FileStorageManager,
  options?: {
    companyId?: string;
    organizationId?: string;
    teamId?: string;
  }
): Promise<SyncServerReferencesResult> {
  const session = await getCurrentOAuthSession(storageManager);
  if (!session.accessToken) {
    throw new Error('No active OAuth session. Sign in to sync server packages.');
  }

  const inferredCompanyId = inferDefaultCompanyIdFromEmail(session.email);
  const explicitCompanyId = toOptionalTrimmedString(options?.companyId);
  const companyId = isInternalAglitCompanyId(explicitCompanyId)
    ? undefined
    : explicitCompanyId ||
      (isInternalAglitCompanyId(inferredCompanyId) ? undefined : inferredCompanyId);
  const organizationId = toOptionalTrimmedString(options?.organizationId);
  const teamId = toOptionalTrimmedString(options?.teamId);

  if (!companyId && !organizationId && !teamId) {
    return {
      references: [],
      fetched: 0,
      created: 0,
      updated: 0,
    };
  }

  const scopedRoles = await fetchCurrentScopedCompanyRoles(storageManager);
  const scopeQueries = new Map<
    string,
    { companyId?: string; organizationId?: string; teamId?: string }
  >();

  if (companyId) {
    scopeQueries.set(`company:${companyId}`, { companyId });
  }
  if (organizationId) {
    scopeQueries.set(`organization:${organizationId}`, { companyId, organizationId });
  }
  if (teamId) {
    scopeQueries.set(`team:${teamId}`, { companyId, organizationId, teamId });
  }

  for (const role of scopedRoles) {
    const roleCompanyId = toOptionalTrimmedString(role.companyId);
    if (isInternalAglitCompanyId(roleCompanyId)) {
      continue;
    }
    if (companyId && roleCompanyId && roleCompanyId !== companyId) {
      continue;
    }
    if (role.scopeType === 'company' && roleCompanyId) {
      scopeQueries.set(`company:${roleCompanyId}`, { companyId: roleCompanyId });
    }
    if (role.scopeType === 'organization') {
      const roleOrganizationId =
        toOptionalTrimmedString(role.organizationId) || toOptionalTrimmedString(role.scopeId);
      if (roleOrganizationId) {
        scopeQueries.set(`organization:${roleOrganizationId}`, {
          companyId: roleCompanyId || companyId,
          organizationId: roleOrganizationId,
        });
      }
    }
    if (role.scopeType === 'team') {
      const roleTeamId =
        toOptionalTrimmedString(role.teamId) || toOptionalTrimmedString(role.scopeId);
      if (roleTeamId) {
        scopeQueries.set(`team:${roleTeamId}`, {
          companyId: roleCompanyId || companyId,
          organizationId: toOptionalTrimmedString(role.organizationId) || organizationId,
          teamId: roleTeamId,
        });
      }
    }
  }

  const mergedEffectiveReferences = new Map<string, ScopedReferencePayload>();
  const precedenceOrderedQueries = Array.from(scopeQueries.values()).sort((left, right) => {
    const score = (criteria: {
      companyId?: string;
      organizationId?: string;
      teamId?: string;
    }): number => {
      if (criteria.teamId) return 3;
      if (criteria.organizationId) return 2;
      if (criteria.companyId) return 1;
      return 0;
    };
    return score(left) - score(right);
  });

  for (const criteria of precedenceOrderedQueries) {
    let fetchedReferences: ScopedReferencePayload[] = [];
    try {
      fetchedReferences = await fetchEffectiveReferencesForCriteria(session.accessToken, criteria);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/404/.test(message)) {
        return {
          references: [],
          fetched: 0,
          created: 0,
          updated: 0,
        };
      }
      throw error;
    }

    for (const effectiveReference of fetchedReferences) {
      mergedEffectiveReferences.set(
        buildEffectiveReferenceMergeKey(effectiveReference),
        effectiveReference
      );
    }
  }

  const effectiveReferences = Array.from(mergedEffectiveReferences.values());
  const normalizedFilters = {
    companyId: normalizeScopeCriterion(companyId),
    organizationId: normalizeScopeCriterion(organizationId),
    teamId: normalizeScopeCriterion(teamId),
  };
  const filteredEffectiveReferences = effectiveReferences.filter(
    effectiveReference =>
      doesScopeCriteriaMatchAllFilters(
        extractEffectiveReferenceScopeCriteria(effectiveReference),
        normalizedFilters
      ) && !isInternalServerReferencePayload(effectiveReference)
  );

  const synced: PackageReferenceRecord[] = [];
  let created = 0;
  let updated = 0;
  const actor = session.email || 'system';

  for (const reference of filteredEffectiveReferences) {
    if (!reference || typeof reference !== 'object') {
      continue;
    }
    if (
      reference.scopeType !== 'company' &&
      reference.scopeType !== 'organization' &&
      reference.scopeType !== 'team'
    ) {
      continue;
    }
    if (
      reference.sourceType !== 'local_path' &&
      reference.sourceType !== 'zip_url' &&
      reference.sourceType !== 'package'
    ) {
      continue;
    }
    if (
      typeof reference.source !== 'string' ||
      reference.source.trim().length === 0 ||
      typeof reference.scopeId !== 'string' ||
      reference.scopeId.trim().length === 0
    ) {
      continue;
    }

    const seedSlug = toOptionalTrimmedString(reference.slug) || DEFAULT_PACKAGE_SLUG;
    const explicitReferenceId = toOptionalTrimmedString(reference.id);
    const existing = explicitReferenceId
      ? await storageManager.get<PackageReferenceRecord>(
          PACKAGE_TRACKING_DATABASE,
          `${REFERENCE_KEY_PREFIX}${explicitReferenceId}`
        )
      : await findExistingScopedReference(storageManager, {
          scopeType: reference.scopeType,
          scopeId: reference.scopeId.trim(),
          sourceType: reference.sourceType,
          sourceReference: reference.source,
          slug: seedSlug,
        });
    let normalized = await buildServerReferenceRecord(
      storageManager,
      {
        ...reference,
        ...(explicitReferenceId ? { id: explicitReferenceId } : {}),
      },
      existing
    );
    try {
      normalized = await ensureReferenceLocalGitClone(normalized);
    } catch (error) {
      console.warn('[WorkspaceRouter] Failed to hydrate local git clone for workspace', {
        workspaceId: normalized.id,
        repositoryUrl: normalized.repositoryUrl,
        error,
      });
    }
    normalized = appendReferenceHistory(
      normalized,
      createHistoryEntry({
        actor,
        action: existing ? 'sync_server_updated' : 'sync_server_created',
        summary: existing
          ? 'Updated package pointer from server scope sync.'
          : 'Added package pointer from server scope sync.',
        changedFields: extractChangedFields(existing, normalized),
      })
    );

    await storageManager.put(
      PACKAGE_TRACKING_DATABASE,
      `${REFERENCE_KEY_PREFIX}${normalized.id}`,
      normalized
    );
    await disableDuplicateReferencesForIdentity(storageManager, normalized, actor);

    if (existing) {
      updated += 1;
    } else {
      created += 1;
    }
    synced.push(normalized);
  }

  return {
    references: synced,
    fetched: filteredEffectiveReferences.length,
    created,
    updated,
  };
}

function encodeArtifactPublishMetadata(value: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64');
}

type CompanyRolePayload = {
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  role?: 'company_admin' | 'organization_admin' | 'team_admin' | 'member';
};

type PublishEligibilityPayload = {
  success: boolean;
  eligible: boolean;
  companyDomain?: string | null;
  companyId?: string | null;
  companyName?: string | null;
  userEmail?: string | null;
};

const ADMIN_ROLE_SET = new Set<NonNullable<CompanyRolePayload['role']>>([
  'company_admin',
  'organization_admin',
  'team_admin',
]);
const DEMO_WORKSPACE_PUBLISHER_EMAIL = 'allen@aglit.ai';

function isAglitEmployeeEmail(email?: string): boolean {
  return isInternalAdminEmail(email);
}

function isDemoWorkspacePublisherEmail(email?: string): boolean {
  const normalized = toOptionalTrimmedString(email);
  if (!normalized) {
    return false;
  }
  return normalized.toLowerCase() === DEMO_WORKSPACE_PUBLISHER_EMAIL;
}

function hasAdminRole(roles: CompanyRolePayload[]): boolean {
  return roles.some(role => {
    const normalizedRole = role.role;
    return !!normalizedRole && ADMIN_ROLE_SET.has(normalizedRole);
  });
}

function hasTeamAdminRoleForScope(roles: CompanyRolePayload[], scopeId: string): boolean {
  const normalizedScopeId = normalizeScopeCriterion(scopeId);
  if (!normalizedScopeId) {
    return false;
  }

  return roles.some(role => {
    if (role.role !== 'team_admin') {
      return false;
    }
    const roleTeamId =
      toOptionalTrimmedString(role.teamId) ||
      (role.scopeType === 'team' ? toOptionalTrimmedString(role.scopeId) : undefined);
    return normalizeScopeCriterion(roleTeamId) === normalizedScopeId;
  });
}

async function fetchCurrentScopedCompanyRoles(
  storageManager: FileStorageManager
): Promise<CompanyRolePayload[]> {
  const session = await getCurrentOAuthSession(storageManager);
  if (!session.accessToken) {
    return [];
  }

  const cacheKey = buildScopedCompanyRolesCacheKey(session);
  const now = Date.now();
  if (cacheKey) {
    const cached = scopedCompanyRolesCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.roles;
    }
    if (cached) {
      scopedCompanyRolesCache.delete(cacheKey);
    }
  }

  const endpointCandidates = buildCompanyRolesEndpointCandidates(resolvePublicApiBaseUrl());
  for (let index = 0; index < endpointCandidates.length; index += 1) {
    const endpoint = endpointCandidates[index];
    const response = await fetch(endpoint, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${session.accessToken}`,
      },
    });

    if (!response.ok) {
      if (response.status === 404 && index < endpointCandidates.length - 1) {
        continue;
      }
      if (cacheKey) {
        scopedCompanyRolesCache.set(cacheKey, {
          roles: [],
          expiresAt: now + SCOPED_COMPANY_ROLES_ERROR_BACKOFF_MS,
        });
      }
      return [];
    }

    const payload = (await response.json()) as {
      success?: boolean;
      roles?: CompanyRolePayload[];
    };
    const roles = Array.isArray(payload.roles) ? payload.roles : [];
    if (cacheKey) {
      scopedCompanyRolesCache.set(cacheKey, {
        roles,
        expiresAt: now + SCOPED_COMPANY_ROLES_CACHE_TTL_MS,
      });
    }
    return roles;
  }

  return [];
}

async function fetchCurrentPublishEligibility(
  storageManager: FileStorageManager
): Promise<PublishEligibilityPayload> {
  const session = await getCurrentOAuthSession(storageManager);
  const userEmail = session.email || null;
  if (!session.accessToken || !userEmail) {
    return {
      success: false,
      eligible: false,
      userEmail,
    };
  }

  if (isAglitEmployeeEmail(userEmail) || isDemoWorkspacePublisherEmail(userEmail)) {
    return {
      success: true,
      eligible: true,
      companyDomain: inferDefaultCompanyIdFromEmail(userEmail) || null,
      companyId: inferDefaultCompanyIdFromEmail(userEmail) || null,
      companyName: null,
      userEmail,
    };
  }

  const endpointCandidates = buildDemoEligibilityEndpointCandidates(resolvePublicApiBaseUrl());
  for (let index = 0; index < endpointCandidates.length; index += 1) {
    const endpoint = endpointCandidates[index];
    const response = await fetch(endpoint, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${session.accessToken}`,
      },
    });

    if (!response.ok) {
      if (response.status === 404 && index < endpointCandidates.length - 1) {
        continue;
      }
      const bodyText = (await response.text().catch(() => '')).trim();
      throw new Error(
        bodyText ||
          `Failed to verify workspace publish eligibility (${response.status} ${response.statusText}).`
      );
    }

    const payload = (await response.json()) as Partial<PublishEligibilityPayload>;
    return {
      success: payload.success !== false,
      eligible: payload.eligible === true,
      companyDomain:
        typeof payload.companyDomain === 'string'
          ? payload.companyDomain
          : inferDefaultCompanyIdFromEmail(userEmail) || null,
      companyId: typeof payload.companyId === 'string' ? payload.companyId : null,
      companyName: typeof payload.companyName === 'string' ? payload.companyName : null,
      userEmail,
    };
  }

  throw new Error('Failed to verify workspace publish eligibility.');
}

function buildEffectiveReferenceMergeKey(reference: ScopedReferencePayload): string {
  const slug = toOptionalTrimmedString(reference.slug);
  if (slug) {
    return `slug:${slug.toLowerCase()}`;
  }
  return `source:${reference.sourceType}:${reference.source}`;
}

async function fetchEffectiveReferencesForCriteria(
  accessToken: string,
  criteria: { companyId?: string; organizationId?: string; teamId?: string }
): Promise<ScopedReferencePayload[]> {
  const endpointCandidates = buildEffectiveReferencesEndpointCandidates(resolvePublicApiBaseUrl());

  for (let index = 0; index < endpointCandidates.length; index += 1) {
    const endpoint = new URL(endpointCandidates[index]);
    if (criteria.companyId) {
      endpoint.searchParams.set('companyId', criteria.companyId);
    }
    if (criteria.organizationId) {
      endpoint.searchParams.set('organizationId', criteria.organizationId);
    }
    if (criteria.teamId) {
      endpoint.searchParams.set('teamId', criteria.teamId);
    }

    const response = await fetch(endpoint.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!response.ok) {
      const bodyText = await response.text();
      const isNotFound = response.status === 404 && index < endpointCandidates.length - 1;
      if (isNotFound) {
        continue;
      }
      throw new Error(
        `Failed to fetch effective package pointers (${response.status} ${response.statusText})${
          bodyText ? `: ${bodyText}` : ''
        }`
      );
    }

    const payload = (await response.json()) as {
      success?: boolean;
      effectiveReferences?: ScopedReferencePayload[];
      error?: string;
    };
    if (!payload?.success || !Array.isArray(payload.effectiveReferences)) {
      throw new Error(payload?.error || 'Failed to fetch effective package pointers.');
    }
    return payload.effectiveReferences;
  }

  return [];
}

async function uploadReferenceArtifactToServer(options: {
  accessToken: string;
  endpointCandidates: string[];
  artifactBuffer: Buffer;
  metadata: Record<string, unknown>;
}): Promise<ScopedReferencePayload> {
  let lastErrorMessage: string | null = null;

  for (let index = 0; index < options.endpointCandidates.length; index += 1) {
    const endpoint = options.endpointCandidates[index];
    const response = await fetch(endpoint, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${options.accessToken}`,
        'Content-Type': 'application/zip',
        'X-Aglit-Reference-Metadata': encodeArtifactPublishMetadata(options.metadata),
      },
      body: new Uint8Array(options.artifactBuffer),
    });

    if (!response.ok) {
      const bodyText = await response.text();
      lastErrorMessage =
        bodyText ||
        `Failed to upload package artifact (${response.status} ${response.statusText}).`;
      const isNotFound = response.status === 404;
      const hasAnotherCandidate = index < options.endpointCandidates.length - 1;
      if (isNotFound && hasAnotherCandidate) {
        continue;
      }
      throw new Error(lastErrorMessage);
    }

    const responseJson = (await response.json()) as {
      success?: boolean;
      reference?: ScopedReferencePayload;
      error?: string;
    };
    if (!responseJson?.success || !responseJson.reference) {
      throw new Error(responseJson?.error || 'Failed to upload package artifact.');
    }

    return responseJson.reference;
  }

  throw new Error(lastErrorMessage || 'Failed to upload package artifact.');
}

async function publishReferenceToServer(
  storageManager: FileStorageManager,
  reference: PackageReferenceRecord,
  payload?: {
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
    sourceType?: ReferenceSourceType;
    source?: string;
    displayName?: string;
    version?: string;
    slug?: string;
  }
): Promise<{
  publishedReference: ScopedReferencePayload;
  updatedLocalReference: PackageReferenceRecord;
}> {
  const session = await getCurrentOAuthSession(storageManager);
  const userEmail = toOptionalTrimmedString(session.email);
  if (!session.accessToken || !userEmail) {
    throw new Error('Sign in is required to publish package pointers.');
  }
  const publishEligibility = await fetchCurrentPublishEligibility(storageManager);
  if (!publishEligibility.eligible) {
    throw new Error('Publishing workspaces is restricted to allow-listed company emails.');
  }
  const isAglitEmployee = isAglitEmployeeEmail(userEmail);

  const requestedSourceType =
    payload?.sourceType === 'local_path' ||
    payload?.sourceType === 'zip_url' ||
    payload?.sourceType === 'package'
      ? payload.sourceType
      : undefined;
  let sourceType = requestedSourceType || reference.sourceType;
  const resolvedSource =
    toOptionalTrimmedString(payload?.source) ||
    toOptionalTrimmedString(reference.sourceReference) ||
    toOptionalTrimmedString(reference.sourcePath) ||
    toOptionalTrimmedString(reference.packageRoot);
  if (!resolvedSource) {
    throw new Error('Could not determine package source for publishing.');
  }
  let source = resolvedSource;
  if (
    sourceType === 'local_path' ||
    (sourceType === 'package' && !source.startsWith('package:') && isLikelyFilesystemPath(source))
  ) {
    const normalizedPath =
      toOptionalTrimmedString(payload?.source) ||
      toOptionalTrimmedString(reference.sourcePath) ||
      toOptionalTrimmedString(reference.packageRoot) ||
      toOptionalTrimmedString(reference.sourceReference);
    if (!normalizedPath) {
      throw new Error('A local package path is required to publish this reference.');
    }
    const resolvedPackageSource = await resolvePublishablePackageSourceFromPath(
      normalizedPath,
      toOptionalTrimmedString(payload?.slug) || toOptionalTrimmedString(reference.slug)
    );
    if (!resolvedPackageSource) {
      throw new Error(`Could not resolve package metadata from local path: ${normalizedPath}`);
    }
    sourceType = 'package';
    source = resolvedPackageSource;
  } else if (sourceType === 'package' && !source.startsWith('package:')) {
    source = `package:${source}`;
  }
  if (sourceType === 'zip_url' && !/^https:\/\//i.test(source)) {
    throw new Error('ZIP source URLs must use https://');
  }
  if (sourceType === 'package' && !source.startsWith('package:')) {
    throw new Error('Package sources must use the package: prefix.');
  }

  const companyId = firstNonEmptyString(
    toOptionalTrimmedString(payload?.companyId),
    toOptionalTrimmedString(reference.companyId)
  );
  const organizationId = firstNonEmptyString(
    toOptionalTrimmedString(payload?.organizationId),
    toOptionalTrimmedString(reference.organizationId)
  );
  const teamId = firstNonEmptyString(
    toOptionalTrimmedString(payload?.teamId),
    toOptionalTrimmedString(reference.teamId)
  );

  const scopeType: 'company' | 'organization' | 'team' =
    payload?.scopeType ||
    (teamId
      ? 'team'
      : organizationId
        ? 'organization'
        : companyId
          ? 'company'
          : reference.scopeType || 'company');
  const scopeId = firstNonEmptyString(
    toOptionalTrimmedString(payload?.scopeId),
    scopeType === 'team' ? teamId : undefined,
    scopeType === 'organization' ? organizationId : undefined,
    scopeType === 'company' ? companyId : undefined,
    toOptionalTrimmedString(reference.scopeId)
  );
  if (!scopeId) {
    throw new Error(`A ${scopeType} scopeId is required to publish this package pointer.`);
  }

  if (!isAglitEmployee) {
    if (scopeType !== 'team') {
      throw new Error(
        'Publishing package pointers is restricted to team-admin users on a team scope.'
      );
    }

    const scopedRoles = await fetchCurrentScopedCompanyRoles(storageManager);
    const hasTeamAdminScopeAccess = hasTeamAdminRoleForScope(scopedRoles, scopeId);
    if (!hasTeamAdminScopeAccess) {
      throw new Error(
        `Publishing package pointers is restricted to team-admin users for team scope ${scopeId}.`
      );
    }
  }

  const metadata = {
    ...(companyId ? { companyId } : {}),
    ...(organizationId ? { organizationId } : {}),
    ...(teamId ? { teamId } : {}),
    ...(resolveCanonicalCompanyName(
      companyId,
      firstNonEmptyString(
        toOptionalTrimmedString(payload?.companyName),
        toOptionalTrimmedString(reference.companyName)
      )
    )
      ? {
          companyName: resolveCanonicalCompanyName(
            companyId,
            firstNonEmptyString(
              toOptionalTrimmedString(payload?.companyName),
              toOptionalTrimmedString(reference.companyName)
            )
          ),
        }
      : {}),
    ...(firstNonEmptyString(
      toOptionalTrimmedString(payload?.organizationName),
      toOptionalTrimmedString(reference.organizationName)
    )
      ? {
          organizationName: firstNonEmptyString(
            toOptionalTrimmedString(payload?.organizationName),
            toOptionalTrimmedString(reference.organizationName)
          ),
        }
      : {}),
    ...(firstNonEmptyString(
      toOptionalTrimmedString(payload?.teamName),
      toOptionalTrimmedString(reference.teamName)
    )
      ? {
          teamName: firstNonEmptyString(
            toOptionalTrimmedString(payload?.teamName),
            toOptionalTrimmedString(reference.teamName)
          ),
        }
      : {}),
    ...(firstNonEmptyString(
      toOptionalTrimmedString(payload?.companyLogoUrl),
      toOptionalTrimmedString(reference.companyLogoUrl)
    )
      ? {
          companyLogoUrl: firstNonEmptyString(
            toOptionalTrimmedString(payload?.companyLogoUrl),
            toOptionalTrimmedString(reference.companyLogoUrl)
          ),
        }
      : {}),
    ...(normalizeRemoteAccessAllowedEmailPatterns(
      payload?.remoteAccessAllowedEmailPatterns,
      firstNonEmptyString(companyId, reference.companyId)
    ).length > 0
      ? {
          remoteAccessAllowedEmailPatterns: normalizeRemoteAccessAllowedEmailPatterns(
            payload?.remoteAccessAllowedEmailPatterns,
            firstNonEmptyString(companyId, reference.companyId)
          ),
        }
      : normalizeRemoteAccessAllowedEmailPatterns(
            reference.remoteAccessAllowedEmailPatterns,
            firstNonEmptyString(companyId, reference.companyId)
          ).length > 0
        ? {
            remoteAccessAllowedEmailPatterns: normalizeRemoteAccessAllowedEmailPatterns(
              reference.remoteAccessAllowedEmailPatterns,
              firstNonEmptyString(companyId, reference.companyId)
            ),
          }
        : {}),
    ...(firstNonEmptyString(toOptionalTrimmedString(reference.primaryAssistantAgentId))
      ? {
          primaryAssistantAgentId: firstNonEmptyString(
            toOptionalTrimmedString(reference.primaryAssistantAgentId)
          ),
        }
      : {}),
    ...(firstNonEmptyString(toOptionalTrimmedString(reference.primaryAssistantName))
      ? {
          primaryAssistantName: firstNonEmptyString(
            toOptionalTrimmedString(reference.primaryAssistantName)
          ),
        }
      : {}),
    ...(firstNonEmptyString(toOptionalTrimmedString(reference.primaryAssistantShortDescription))
      ? {
          primaryAssistantShortDescription: firstNonEmptyString(
            toOptionalTrimmedString(reference.primaryAssistantShortDescription)
          ),
        }
      : {}),
    ...(Array.isArray(reference.primaryAssistantExamplePhrases) &&
    reference.primaryAssistantExamplePhrases.length > 0
      ? {
          primaryAssistantExamplePhrases: reference.primaryAssistantExamplePhrases
            .map(entry => (typeof entry === 'string' ? entry.trim() : ''))
            .filter((entry): entry is string => entry.length > 0),
        }
      : {}),
  };

  const baseUrl = resolvePublicApiBaseUrl();
  const publishSlug = firstNonEmptyString(
    toOptionalTrimmedString(payload?.slug),
    toOptionalTrimmedString(reference.slug)
  );
  const publishDisplayName = firstNonEmptyString(
    toOptionalTrimmedString(payload?.displayName),
    toOptionalTrimmedString(reference.displayName)
  );
  const publishVersion = firstNonEmptyString(
    toOptionalTrimmedString(payload?.version),
    toOptionalTrimmedString(reference.version)
  );
  const localContext =
    reference.sourceType === 'local_path' || reference.sourceType === 'package'
      ? await loadPackageContextFromReference(storageManager, reference)
      : null;
  const localPackageName = localContext
    ? await readPackageNameFromPackageJson(localContext.packageRoot)
    : undefined;
  const localRepositoryUrl = localContext
    ? await readRepositoryUrlFromPackageJson(localContext.packageRoot)
    : undefined;

  let publishedReference: ScopedReferencePayload;
  if (localContext) {
    await runLocalPackageBuild(localContext.packageRoot);
    const artifactBuffer = await createRemotePackageArtifactZip({
      packageRoot: localContext.packageRoot,
      defaultsRoot: localContext.defaultsRoot,
    });
    publishedReference = await uploadReferenceArtifactToServer({
      accessToken: session.accessToken,
      endpointCandidates: buildScopedReferenceArtifactEndpointCandidates(
        baseUrl,
        reference.id,
        scopeType,
        scopeId
      ),
      artifactBuffer,
      metadata: {
        id: reference.id,
        slug: publishSlug,
        displayName: publishDisplayName,
        version: publishVersion,
        checksum: toOptionalTrimmedString(reference.contentHash),
        enabled: reference.enabled !== false,
        metadata: {
          ...metadata,
          ...(localPackageName ? { packageName: localPackageName } : {}),
          ...(localRepositoryUrl ? { repositoryUrl: localRepositoryUrl } : {}),
        },
      },
    });
  } else {
    const endpointCandidates = buildScopedReferencesEndpointCandidates(baseUrl);
    let lastErrorMessage: string | null = null;
    let responseReference: ScopedReferencePayload | null = null;

    for (let index = 0; index < endpointCandidates.length; index += 1) {
      const endpoint = endpointCandidates[index];
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          id: reference.id,
          scopeType,
          scopeId,
          sourceType,
          source,
          slug: publishSlug,
          displayName: publishDisplayName,
          version: publishVersion,
          checksum: toOptionalTrimmedString(reference.contentHash),
          enabled: reference.enabled !== false,
          metadata: {
            ...metadata,
            ...(reference.packageName ? { packageName: reference.packageName } : {}),
            ...(reference.repositoryUrl ? { repositoryUrl: reference.repositoryUrl } : {}),
          },
        }),
      });

      if (!response.ok) {
        const bodyText = await response.text();
        lastErrorMessage =
          bodyText ||
          `Failed to publish package pointer (${response.status} ${response.statusText}).`;
        const isNotFound = response.status === 404;
        const hasAnotherCandidate = index < endpointCandidates.length - 1;
        if (isNotFound && hasAnotherCandidate) {
          continue;
        }
        throw new Error(lastErrorMessage);
      }

      const responseJson = (await response.json()) as {
        success?: boolean;
        reference?: ScopedReferencePayload;
        error?: string;
      };
      if (!responseJson?.success || !responseJson.reference) {
        throw new Error(responseJson?.error || 'Failed to publish package pointer.');
      }
      responseReference = responseJson.reference;
      break;
    }

    if (!responseReference) {
      throw new Error(lastErrorMessage || 'Failed to publish package pointer.');
    }
    publishedReference = responseReference;
  }

  const publishedResourceDigest = await buildReferenceResourceDigest(storageManager, reference);
  const actor = userEmail;
  const updatedReference = appendReferenceHistory(
    {
      ...reference,
      sourceType: publishedReference.sourceType,
      sourceReference: publishedReference.source,
      scopeType,
      scopeId,
      companyId: firstNonEmptyString(companyId, reference.companyId),
      organizationId: firstNonEmptyString(organizationId, reference.organizationId),
      teamId: firstNonEmptyString(teamId, reference.teamId),
      companyName: resolveCanonicalCompanyName(
        firstNonEmptyString(companyId, reference.companyId),
        firstNonEmptyString(toOptionalTrimmedString(payload?.companyName), reference.companyName)
      ),
      organizationName: firstNonEmptyString(
        toOptionalTrimmedString(payload?.organizationName),
        reference.organizationName
      ),
      teamName: firstNonEmptyString(toOptionalTrimmedString(payload?.teamName), reference.teamName),
      companyLogoUrl: firstNonEmptyString(
        toOptionalTrimmedString(payload?.companyLogoUrl),
        reference.companyLogoUrl
      ),
      remoteAccessAllowedEmailPatterns: normalizeRemoteAccessAllowedEmailPatterns(
        payload?.remoteAccessAllowedEmailPatterns,
        firstNonEmptyString(companyId, reference.companyId)
      ),
      displayName: firstNonEmptyString(
        toOptionalTrimmedString(payload?.displayName),
        reference.displayName
      ),
      packageName: firstNonEmptyString(localPackageName, reference.packageName),
      repositoryUrl: firstNonEmptyString(localRepositoryUrl, reference.repositoryUrl),
      version: firstNonEmptyString(
        toOptionalTrimmedString(publishedReference.version),
        toOptionalTrimmedString(payload?.version),
        reference.version
      ),
      lastSyncedAt: new Date().toISOString(),
      lastError: undefined,
      lastPublishedAt: new Date().toISOString(),
      lastPublishedContentHash:
        toOptionalTrimmedString(publishedReference.checksum) || reference.contentHash,
      lastPublishedResourceDigest: publishedResourceDigest,
    },
    createHistoryEntry({
      actor,
      action: 'publish_server',
      summary: `Published package pointer to ${scopeType} scope ${scopeId}.`,
      changedFields: ['scopeType', 'scopeId', 'companyId', 'organizationId', 'teamId'],
    })
  );

  await storageManager.put(
    PACKAGE_TRACKING_DATABASE,
    `${REFERENCE_KEY_PREFIX}${reference.id}`,
    updatedReference
  );

  return {
    publishedReference,
    updatedLocalReference: updatedReference,
  };
}

export async function runPackageReferencesAutoRefresh(
  storageManager: FileStorageManager,
  options?: {
    force?: boolean;
    skipServerSync?: boolean;
  }
): Promise<PackageAutoRefreshRunResult> {
  const now = Date.now();
  const state = await getAutoRefreshState(storageManager);
  const lastRunAtMs =
    typeof state.lastRunAt === 'string' && state.lastRunAt.trim().length > 0
      ? Date.parse(state.lastRunAt)
      : NaN;

  if (!options?.force && Number.isFinite(lastRunAtMs)) {
    const elapsed = now - lastRunAtMs;
    if (elapsed >= 0 && elapsed < AUTO_REFRESH_MIN_INTERVAL_MS) {
      return {
        ran: false,
        skippedReason: 'recently_ran',
        syncedServerReferences: 0,
        checkedReferences: 0,
        changedReferences: 0,
        appliedUpdates: 0,
      };
    }
  }

  const syncedServerReferences = 0;
  let checkedReferences = 0;
  let changedReferences = 0;
  let appliedUpdates = 0;
  const actor = 'system:auto-refresh';

  try {
    const references = await listReferences(storageManager);
    for (const reference of references) {
      if (reference.enabled === false) {
        continue;
      }

      // Phase 1: metadata-only check.
      const metadataCheck = await refreshReference(storageManager, reference, {
        applyUpdates: false,
        actor,
      });
      checkedReferences += 1;

      if (!metadataCheck.changed) {
        continue;
      }

      changedReferences += 1;
      if (reference.updatePreference === 'manual') {
        continue;
      }

      // Phase 2: apply updated pointer metadata when a newer version/hash is detected.
      const applyResult = await refreshReference(storageManager, reference, {
        applyUpdates: true,
        actor,
      });
      if (applyResult.applied) {
        appliedUpdates += 1;
      }
    }

    const nowIso = new Date(now).toISOString();
    await putAutoRefreshState(storageManager, {
      lastRunAt: nowIso,
      lastSuccessfulRunAt: nowIso,
      lastRunError: undefined,
    });
  } catch (error) {
    await putAutoRefreshState(storageManager, {
      ...state,
      lastRunAt: new Date(now).toISOString(),
      lastRunError: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }

  return {
    ran: true,
    syncedServerReferences,
    checkedReferences,
    changedReferences,
    appliedUpdates,
  };
}

export function startPackageReferencesAutoRefreshJob(
  storageManager: FileStorageManager
): () => void {
  let closed = false;
  let running = false;

  const tick = async () => {
    if (closed || running) {
      return;
    }
    running = true;
    try {
      await runPackageReferencesAutoRefresh(storageManager);
    } catch (error) {
      console.warn(
        '⚠️ [PackageResources] Auto-refresh tick failed:',
        error instanceof Error ? error.message : error
      );
    } finally {
      running = false;
    }
  };

  void tick();
  const timer = setInterval(() => {
    void tick();
  }, AUTO_REFRESH_TIMER_INTERVAL_MS);

  return () => {
    closed = true;
    clearInterval(timer);
  };
}

export function createWorkspaceRouter(
  deps?: WorkspaceRouterDependencies,
  config?: BaseRouterConfig
) {
  const storageManager = getStorageManager(deps);
  if (deps?.storageManager) {
    if (!container.isRegistered('StorageManager')) {
      container.registerInstance('StorageManager', storageManager);
    }
    if (!container.isRegistered('StorageInterface')) {
      container.registerInstance('StorageInterface', storageManager);
    }
    if (!container.isRegistered('FileStorageManager')) {
      container.registerInstance('FileStorageManager', storageManager);
    }
  }
  const personalizationService = container.resolve(PersonalizationService);
  const taskService = container.resolve(TaskService);
  const DEFAULT_WORKSPACE_ROUTE_ID = 'default';

  const baseRouter = new BaseRouter({
    ...config,
    prefix: config?.prefix ?? 'workspaces',
    vmProxyDefault: false,
  });

  const workspaceHomePersonalizationHandler = async (req: Request, res: Response) => {
    const workspaceId = (req.params.workspaceId || '').trim();
    if (!workspaceId) {
      res.status(400).json({
        success: false,
        personalization: null,
        error: 'workspaceId is required.',
      });
      return;
    }

    const explicitScopeId =
      typeof req.query?.scopeId === 'string' && req.query.scopeId.trim().length > 0
        ? req.query.scopeId.trim()
        : '';
    const normalizedWorkspaceId = workspaceId.toLowerCase();
    const scopeId =
      explicitScopeId ||
      (normalizedWorkspaceId === DEFAULT_WORKSPACE_ROUTE_ID || normalizedWorkspaceId === 'personal'
        ? DEFAULT_HOME_PERSONALIZATION_SCOPE_ID
        : buildHomePersonalizationScopeId(workspaceId));

    try {
      const personalization = await personalizationService.read(scopeId);
      res.json({
        success: true,
        scopeId,
        workspaceId,
        personalization,
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        scopeId,
        workspaceId,
        personalization: null,
        error: error instanceof Error ? error.message : 'Failed to load home personalization.',
      });
    }
  };

  const workspaceRailFeedHandler = async (req: Request, res: Response) => {
    const workspaceId = (req.params.workspaceId || '').trim();
    if (!workspaceId) {
      res.status(400).json({
        success: false,
        scopeId: '',
        workspaceId: '',
        personalization: null,
        taskItems: [],
        error: 'workspaceId is required.',
      });
      return;
    }

    const scopeId = buildHomePersonalizationScopeId(workspaceId);

    try {
      const [personalization, snapshot] = await Promise.all([
        personalizationService.read(scopeId),
        getManagedResourcesSnapshot(storageManager, { bustCache: true }),
      ]);
      const scopedTasks = snapshot.tasks.filter(entry => entry.source.workspaceId === workspaceId);
      const taskItems = scopedTasks.map(entry => {
        const task = entry.task;
        const taskRecord = task as unknown as Record<string, unknown>;
        const preview = extractTaskPreviewMetadata(taskRecord);
        const imageUrl = resolveTaskRailImageUrl(taskRecord);
        const taskName =
          preview.title || (typeof task.name === 'string' && task.name.trim().length > 0)
            ? preview.title || task.name.trim()
            : 'Untitled Task';
        return {
          id: task.id,
          title: taskName,
          description: preview.description,
          ...(imageUrl ? { imageUrl } : {}),
          isPersonalized: taskRecord.source === 'personalization',
        };
      });
      console.log('[workspace rail feed] resolved task items', {
        workspaceId,
        scopeId,
        snapshotTaskCount: snapshot.tasks.length,
        scopedTaskCount: scopedTasks.length,
        sampleTaskItems: taskItems.slice(0, 5).map(item => ({
          id: item.id,
          title: item.title,
          imageUrl: item.imageUrl ?? null,
        })),
      });

      res.json({
        success: true,
        scopeId,
        workspaceId,
        useWorkspaceTaskRailOnly: true,
        personalization,
        taskItems,
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        scopeId,
        workspaceId,
        personalization: null,
        taskItems: [],
        error: error instanceof Error ? error.message : 'Failed to load rail feed.',
      });
    }
  };

  baseRouter.registerRoutes([
    {
      path: '/managed-index',
      method: 'GET',
      handler: async (_req: Request, res: Response) => {
        const snapshot = await getManagedResourcesSnapshot(storageManager, { bustCache: true });
        res.json({
          success: true,
          generatedAt: snapshot.generatedAt,
          managed: {
            agents: snapshot.agents.map(entry => ({
              id: entry.id,
              source: entry.source,
            })),
            tasks: snapshot.tasks.map(entry => ({
              id: entry.id,
              source: entry.source,
            })),
            customTools: snapshot.customTools.map(entry => ({
              id: entry.id,
              source: entry.source,
            })),
            skills: snapshot.skills.map(entry => ({
              id: entry.id,
              source: entry.source,
            })),
            widgets: snapshot.widgets.map(entry => ({
              id: entry.id,
              source: entry.source,
            })),
          },
          conflicts: snapshot.conflicts,
        });
      },
    },
    {
      path: '/access',
      method: 'GET',
      handler: async (_req: Request, res: Response) => {
        const session = await getCurrentOAuthSession(storageManager);
        const userEmail = toOptionalTrimmedString(session.email);
        const isAglitEmployee = isAglitEmployeeEmail(userEmail);
        const publishEligibility = userEmail
          ? await fetchCurrentPublishEligibility(storageManager).catch(error => {
              console.warn(
                '⚠️ [PackageResources] Failed to fetch publish eligibility for access check:',
                error instanceof Error ? error.message : error
              );
              return {
                success: false,
                eligible: false,
                userEmail,
              } satisfies PublishEligibilityPayload;
            })
          : {
              success: false,
              eligible: false,
              userEmail,
            };

        let scopedRoles: CompanyRolePayload[] = [];
        if (session.accessToken) {
          try {
            scopedRoles = await fetchCurrentScopedCompanyRoles(storageManager);
          } catch (error) {
            console.warn(
              '⚠️ [PackageResources] Failed to fetch scoped company roles for access check:',
              error instanceof Error ? error.message : error
            );
          }
        }

        const hasScopedAdminRole = hasAdminRole(scopedRoles);
        const hasTeamAdminRole = scopedRoles.some(role => role.role === 'team_admin');
        const canAccessWorkspacePage = publishEligibility.eligible === true;

        res.json({
          success: true,
          isAuthenticated: !!session.accessToken && !!userEmail,
          isAglitEmployee,
          hasScopedAdminRole,
          hasTeamAdminRole,
          publishEligible: publishEligibility.eligible === true,
          canAccessWorkspacePage,
        });
      },
    },
    {
      path: '/status',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        const requestedPath =
          typeof req.query?.packagePath === 'string' ? req.query.packagePath : undefined;

        if (requestedPath) {
          const context = await loadPackageContext(requestedPath);
          if (!context) {
            res.json({
              success: true,
              available: false,
              reason:
                'Could not locate @aglit-ai/default-workspace package defaults. Build the package or set packagePath.',
            });
            return;
          }

          const tracking = await findLatestLocalReferenceByPackageRoot(
            storageManager,
            context.packageRoot
          );
          const fingerprint = await collectFingerprint(context);

          res.json({
            success: true,
            available: true,
            slug: context.manifest.slug,
            displayName: context.manifest.displayName,
            packageRoot: context.packageRoot,
            defaultsRoot: context.defaultsRoot,
            source: context.source,
            version: context.manifest.version,
            workspaceId: toOptionalTrimmedString(tracking?.id),
            latestHash: fingerprint.contentHash,
            lastModifiedAt: fingerprint.lastModifiedAt,
            counts: buildCounts(context),
            tracking,
          });
          return;
        }

        const references = await listReferences(storageManager);
        const defaultContext = await loadPackageContext();
        res.json({
          success: true,
          available: !!defaultContext,
          packageRoot: defaultContext?.packageRoot,
          defaultsRoot: defaultContext?.defaultsRoot,
          slug: defaultContext?.manifest.slug,
          displayName: defaultContext?.manifest.displayName,
          source: defaultContext?.source,
          version: defaultContext?.manifest.version,
          references,
        });
      },
    },
    {
      path: '/',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        const includeInternalRaw = Array.isArray(req.query?.includeInternal)
          ? req.query?.includeInternal[0]
          : req.query?.includeInternal;
        const includeInternal = includeInternalRaw === '1' || includeInternalRaw === 'true';
        const requestedFilters = extractRequestedReferenceFilters(
          req.query as Record<string, unknown>
        );
        const references = await listReferences(storageManager, {
          includeInternal,
          requestedFilters,
        });
        res.json({
          success: true,
          references,
        });
      },
    },
    {
      path: '/:workspaceId/clone',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const workspaceId = (req.params.workspaceId || '').trim();
        if (!workspaceId) {
          res.status(400).json({
            success: false,
            error: 'workspaceId is required.',
          });
          return;
        }

        const existing = await loadReferenceForRequest(storageManager, workspaceId);
        if (!existing) {
          res.status(404).json({
            success: false,
            error: `Reference not found: ${workspaceId}`,
          });
          return;
        }

        const body = (req.body ?? {}) as Record<string, unknown>;
        const fallbackContext =
          existing.packageRoot && isLikelyFilesystemPath(existing.packageRoot)
            ? await loadPackageContext(existing.packageRoot)
            : null;
        const repositoryUrl = firstNonEmptyString(
          toOptionalTrimmedString(body.repositoryUrl),
          existing.repositoryUrl,
          fallbackContext
            ? await readRepositoryUrlFromPackageJson(fallbackContext.packageRoot)
            : undefined
        );
        if (!repositoryUrl) {
          res.status(400).json({
            success: false,
            error: 'This Aglit does not have a repository URL configured.',
          });
          return;
        }

        const targetClonePath = resolveRepositoryCloneDirectory(
          repositoryUrl,
          toOptionalTrimmedString(body.clonePath)
        );
        if (!targetClonePath) {
          res.status(400).json({
            success: false,
            error: 'Could not determine a clone path for this repository.',
          });
          return;
        }

        let cloned = false;
        let cloneProtocol: 'ssh' | 'https' | 'existing' = 'existing';
        try {
          const alreadyExists = await pathExists(targetClonePath);
          if (!alreadyExists) {
            await fs.mkdir(path.dirname(targetClonePath), { recursive: true });
            const cloneResult = runGitCloneCommand(repositoryUrl, targetClonePath);
            if (!cloneResult.ok) {
              throw new Error(cloneResult.error || 'git clone failed');
            }
            cloned = true;
            cloneProtocol = cloneResult.protocol;
          }

          const context = await loadPackageContext(targetClonePath);
          if (!context) {
            throw new Error('Cloned repository does not contain a valid Aglit package.');
          }

          const actor = await getActorIdentity(storageManager);
          const updatedReference = appendReferenceHistory(
            {
              ...existing,
              clonePath: context.packageRoot,
              packageName: firstNonEmptyString(
                await readPackageNameFromPackageJson(context.packageRoot),
                existing.packageName
              ),
              repositoryUrl: firstNonEmptyString(
                await readRepositoryUrlFromPackageJson(context.packageRoot),
                repositoryUrl,
                existing.repositoryUrl
              ),
              lastCheckedAt: new Date().toISOString(),
            },
            createHistoryEntry({
              actor,
              action: cloned ? 'clone_mapped' : 'clone_remapped',
              summary: cloned
                ? `Cloned repository and mapped dev path to ${context.packageRoot}.`
                : `Mapped existing local repository at ${context.packageRoot}.`,
              changedFields: ['clonePath', 'repositoryUrl'],
            })
          );

          await storageManager.put(
            PACKAGE_TRACKING_DATABASE,
            `${REFERENCE_KEY_PREFIX}${workspaceId}`,
            updatedReference
          );

          res.json({
            success: true,
            cloned,
            cloneProtocol,
            clonePath: context.packageRoot,
            repositoryUrl: updatedReference.repositoryUrl,
            reference: updatedReference,
          });
        } catch (error) {
          res.status(400).json({
            success: false,
            error: error instanceof Error ? error.message : 'Failed to clone repository.',
          });
        }
      },
    },
    {
      path: '/sync-server',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        try {
          const requestBody = (req.body ?? {}) as Record<string, unknown>;
          const result = await syncServerReferences(storageManager, {
            companyId: toOptionalTrimmedString(requestBody.companyId),
            organizationId: toOptionalTrimmedString(requestBody.organizationId),
            teamId: toOptionalTrimmedString(requestBody.teamId),
          });

          const references = await listReferences(storageManager, {
            requestedFilters: extractRequestedReferenceFilters(requestBody),
          });
          await refreshManagedToolRuntimeCaches(storageManager, 'package-references-sync-server');
          res.json({
            success: true,
            fetched: result.fetched,
            created: result.created,
            updated: result.updated,
            references,
          });
        } catch (error) {
          const message =
            error instanceof Error ? error.message : 'Failed to sync server package pointers.';
          const authError =
            /401\b/.test(message) ||
            /unauthorized/i.test(message) ||
            /expired google access token/i.test(message) ||
            /active oauth session/i.test(message) ||
            /sign in to sync server packages/i.test(message);
          const transientNetworkError =
            /fetch failed/i.test(message) ||
            /enotfound/i.test(message) ||
            /econnrefused/i.test(message) ||
            /etimedout/i.test(message) ||
            /network/i.test(message);

          res.status(authError || transientNetworkError ? 200 : 400).json({
            success: false,
            error: message,
            ...(authError ? { needsAuthentication: true } : {}),
            ...(transientNetworkError ? { transientFailure: true } : {}),
          });
        }
      },
    },
    {
      path: '/:workspaceId/diff',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        try {
          const workspaceId = (req.params.workspaceId || '').trim();
          if (!workspaceId) {
            res.status(400).json({
              success: false,
              error: 'workspaceId is required.',
            });
            return;
          }

          const existing = await loadReferenceForRequest(storageManager, workspaceId);
          if (!existing) {
            res.status(404).json({
              success: false,
              error: `Reference not found: ${workspaceId}`,
            });
            return;
          }

          const clonePath = resolveReferenceClonePath(existing);
          if (!clonePath) {
            res.status(400).json({
              success: false,
              error: 'This Aglit does not have a mapped local dev clone.',
            });
            return;
          }

          const devContext = await loadPackageContext(clonePath);
          if (!devContext) {
            res.status(404).json({
              success: false,
              error: 'Mapped local clone no longer contains a valid Aglit package.',
            });
            return;
          }

          const liveContext = await loadPackageContextFromReference(storageManager, existing);
          const shouldPreferPublishedDigest =
            !!existing.lastPublishedResourceDigest &&
            !!liveContext &&
            normalizePathForComparison(liveContext.packageRoot) ===
              normalizePathForComparison(devContext.packageRoot);

          const devSnapshot = await buildReferenceSnapshotText(devContext);
          const liveSnapshotText =
            shouldPreferPublishedDigest || !liveContext
              ? JSON.stringify(
                  {
                    published: {
                      contentHash: existing.lastPublishedContentHash,
                      resourceDigest: existing.lastPublishedResourceDigest,
                    },
                  },
                  null,
                  2
                )
              : (await buildReferenceSnapshotText(liveContext)).text;

          const diffText = await buildReferenceDiffText({
            userDataPath: storageManager.userDataPath,
            leftLabel: 'live',
            leftText: liveSnapshotText,
            rightLabel: 'dev',
            rightText: devSnapshot.text,
          });

          res.json({
            success: true,
            hasDiff: diffText.trim().length > 0,
            diffText,
            clonePath: devContext.packageRoot,
            comparedAt: new Date().toISOString(),
          });
        } catch (error) {
          res.status(500).json({
            success: false,
            error: error instanceof Error ? error.message : 'Failed to diff Aglit reference.',
          });
        }
      },
    },
    {
      path: '/import',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const requestBody = (req.body ?? {}) as Record<string, unknown>;
        const actor = await getActorIdentity(storageManager);
        const requestedPath =
          typeof requestBody.packagePath === 'string' ? requestBody.packagePath : undefined;
        const updatePreference: UpdatePreference =
          requestBody.updatePreference === 'manual' ? 'manual' : 'latest';
        const scopeType =
          requestBody.scopeType === 'company' ||
          requestBody.scopeType === 'organization' ||
          requestBody.scopeType === 'team'
            ? requestBody.scopeType
            : undefined;
        const scopeId =
          typeof requestBody.scopeId === 'string' && requestBody.scopeId.trim().length > 0
            ? requestBody.scopeId.trim()
            : undefined;
        const companyId =
          typeof requestBody.companyId === 'string' && requestBody.companyId.trim().length > 0
            ? requestBody.companyId.trim()
            : undefined;
        const organizationId =
          typeof requestBody.organizationId === 'string' &&
          requestBody.organizationId.trim().length > 0
            ? requestBody.organizationId.trim()
            : undefined;
        const teamId =
          typeof requestBody.teamId === 'string' && requestBody.teamId.trim().length > 0
            ? requestBody.teamId.trim()
            : undefined;
        const companyName = toOptionalTrimmedString(requestBody.companyName);
        const organizationName = toOptionalTrimmedString(requestBody.organizationName);
        const teamName = toOptionalTrimmedString(requestBody.teamName);
        const companyLogoUrl = toOptionalTrimmedString(requestBody.companyLogoUrl);
        const remoteAccessAllowedEmailPatterns = normalizeRemoteAccessAllowedEmailPatterns(
          requestBody.remoteAccessAllowedEmailPatterns,
          companyId
        );

        const context = await loadPackageContext(requestedPath);
        if (!context) {
          res.status(404).json({
            success: false,
            error:
              'Could not locate @aglit-ai/default-workspace package defaults. Build the package or provide packagePath.',
          });
          return;
        }

        const existingByPackageRoot = await findLatestLocalReferenceByPackageRoot(
          storageManager,
          context.packageRoot
        );
        const existing = existingByPackageRoot;
        const inferredCompanyId = inferDefaultCompanyIdFromEmail(
          actor.includes('@') ? actor : null
        );
        const effectiveCompanyId = firstNonEmptyString(
          companyId,
          context.manifest.companyId,
          existing?.companyId,
          inferredCompanyId
        );
        const existingScopeType =
          existing?.scopeType === 'company' ||
          existing?.scopeType === 'organization' ||
          existing?.scopeType === 'team'
            ? existing.scopeType
            : undefined;
        const effectiveScopeType =
          scopeType ?? existingScopeType ?? (effectiveCompanyId ? 'company' : undefined);
        const effectiveScopeId = firstNonEmptyString(
          scopeId,
          existing?.scopeId,
          effectiveScopeType === 'company' ? effectiveCompanyId : undefined
        );
        const effectiveCompanyName = firstNonEmptyString(
          companyName,
          context.manifest.companyName,
          existing?.companyName,
          effectiveCompanyId === AGLIT_COMPANY_DOMAIN ? AGLIT_COMPANY_NAME : undefined
        );
        const normalizedEffectiveCompanyName = resolveCanonicalCompanyName(
          effectiveCompanyId,
          effectiveCompanyName
        );

        const record = await buildReferenceRecordFromContext(context, updatePreference, existing);
        let scopedRecord: PackageReferenceRecord = {
          ...record,
          scopeType: effectiveScopeType,
          scopeId: effectiveScopeId,
          companyId: firstNonEmptyString(effectiveCompanyId, record.companyId),
          organizationId: firstNonEmptyString(
            organizationId,
            context.manifest.organizationId,
            existing?.organizationId,
            record.organizationId
          ),
          teamId: firstNonEmptyString(
            teamId,
            context.manifest.teamId,
            existing?.teamId,
            record.teamId
          ),
          companyName: normalizedEffectiveCompanyName,
          organizationName: firstNonEmptyString(
            organizationName,
            context.manifest.organizationName,
            existing?.organizationName,
            record.organizationName
          ),
          teamName: firstNonEmptyString(
            teamName,
            context.manifest.teamName,
            existing?.teamName,
            record.teamName
          ),
          companyLogoUrl: firstNonEmptyString(
            companyLogoUrl,
            context.manifest.companyLogoUrl,
            existing?.companyLogoUrl,
            record.companyLogoUrl
          ),
          remoteAccessAllowedEmailPatterns: normalizeRemoteAccessAllowedEmailPatterns(
            remoteAccessAllowedEmailPatterns.length > 0
              ? remoteAccessAllowedEmailPatterns
              : context.manifest.remoteAccessAllowedEmailPatterns,
            firstNonEmptyString(effectiveCompanyId, record.companyId)
          ),
          websiteBranding:
            normalizeWebsiteBranding(context.manifest.websiteBranding) ||
            normalizeWebsiteBranding(existing?.websiteBranding) ||
            normalizeWebsiteBranding(record.websiteBranding),
        };
        scopedRecord = appendReferenceHistory(
          scopedRecord,
          createHistoryEntry({
            actor,
            action: existing ? 'import_updated' : 'import_created',
            summary: existing
              ? 'Updated local package pointer import.'
              : 'Created local package pointer import.',
            changedFields: extractChangedFields(existing, scopedRecord),
          })
        );
        await storageManager.put(
          PACKAGE_TRACKING_DATABASE,
          `${REFERENCE_KEY_PREFIX}${record.id}`,
          scopedRecord
        );
        const disabledDuplicates = await disableDuplicateLocalReferencesForPackageRoot(
          storageManager,
          scopedRecord,
          context.packageRoot,
          actor
        );
        await refreshManagedToolRuntimeCaches(storageManager, 'package-references-import');

        res.json({
          success: true,
          mode: 'pointer',
          registered: !existing,
          updated: !!existing,
          reference: scopedRecord,
          slug: scopedRecord.slug,
          displayName: scopedRecord.displayName,
          packageRoot: scopedRecord.packageRoot,
          defaultsRoot: scopedRecord.defaultsRoot,
          version: scopedRecord.version,
          counts: scopedRecord.counts,
          disabledDuplicates,
          changed: !existing || existing.contentHash !== scopedRecord.contentHash,
        });
      },
    },
    {
      path: '/',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const requestBody = (req.body ?? {}) as Record<string, unknown>;
        const actor = await getActorIdentity(storageManager);
        const sourceTypeRaw = toOptionalTrimmedString(requestBody.sourceType);
        const sourceType: ReferenceSourceType =
          sourceTypeRaw === 'package' ||
          sourceTypeRaw === 'zip_url' ||
          sourceTypeRaw === 'local_path'
            ? sourceTypeRaw
            : 'local_path';
        const sourceReference = toOptionalTrimmedString(requestBody.source);
        const requestedPath =
          typeof requestBody.packagePath === 'string' ? requestBody.packagePath : undefined;
        const updatePreference: UpdatePreference =
          requestBody.updatePreference === 'manual' ? 'manual' : 'latest';
        const scopeType =
          requestBody.scopeType === 'company' ||
          requestBody.scopeType === 'organization' ||
          requestBody.scopeType === 'team'
            ? requestBody.scopeType
            : undefined;
        const scopeId =
          typeof requestBody.scopeId === 'string' && requestBody.scopeId.trim().length > 0
            ? requestBody.scopeId.trim()
            : undefined;
        const companyId =
          typeof requestBody.companyId === 'string' && requestBody.companyId.trim().length > 0
            ? requestBody.companyId.trim()
            : undefined;
        const organizationId =
          typeof requestBody.organizationId === 'string' &&
          requestBody.organizationId.trim().length > 0
            ? requestBody.organizationId.trim()
            : undefined;
        const teamId =
          typeof requestBody.teamId === 'string' && requestBody.teamId.trim().length > 0
            ? requestBody.teamId.trim()
            : undefined;
        const companyName = toOptionalTrimmedString(requestBody.companyName);
        const organizationName = toOptionalTrimmedString(requestBody.organizationName);
        const teamName = toOptionalTrimmedString(requestBody.teamName);
        const companyLogoUrl = toOptionalTrimmedString(requestBody.companyLogoUrl);
        const remoteAccessAllowedEmailPatterns = normalizeRemoteAccessAllowedEmailPatterns(
          requestBody.remoteAccessAllowedEmailPatterns,
          companyId
        );

        if (sourceType !== 'local_path') {
          if (!scopeType || !scopeId || !sourceReference) {
            res.status(400).json({
              success: false,
              error: 'scopeType, scopeId, and source are required for non-local package pointers.',
            });
            return;
          }

          const seedSlug = toOptionalTrimmedString(requestBody.slug) || DEFAULT_PACKAGE_SLUG;
          const explicitReferenceId = toOptionalTrimmedString(requestBody.id);
          const existing = explicitReferenceId
            ? await storageManager.get<PackageReferenceRecord>(
                PACKAGE_TRACKING_DATABASE,
                `${REFERENCE_KEY_PREFIX}${explicitReferenceId}`
              )
            : await findExistingScopedReference(storageManager, {
                scopeType,
                scopeId,
                sourceType,
                sourceReference,
                slug: seedSlug,
              });

          const record = await buildServerReferenceRecord(
            storageManager,
            {
              ...(explicitReferenceId ? { id: explicitReferenceId } : {}),
              scopeType,
              scopeId,
              sourceType,
              source: sourceReference,
              slug: seedSlug,
              displayName: toOptionalTrimmedString(requestBody.displayName),
              version: toOptionalTrimmedString(requestBody.version),
              checksum: toOptionalTrimmedString(requestBody.checksum),
              enabled:
                typeof requestBody.enabled === 'boolean' ? requestBody.enabled : existing?.enabled,
              metadata:
                toRecord(requestBody.metadata) ||
                ({
                  ...(companyName ? { companyName } : {}),
                  ...(organizationName ? { organizationName } : {}),
                  ...(teamName ? { teamName } : {}),
                  ...(companyLogoUrl ? { companyLogoUrl } : {}),
                  ...(remoteAccessAllowedEmailPatterns.length > 0
                    ? { remoteAccessAllowedEmailPatterns }
                    : {}),
                  ...(companyId ? { companyId } : {}),
                  ...(organizationId ? { organizationId } : {}),
                  ...(teamId ? { teamId } : {}),
                } as Record<string, unknown>),
            },
            existing
          );

          let scopedRecord: PackageReferenceRecord = {
            ...record,
            updatePreference,
            scopeType,
            scopeId,
            companyId: firstNonEmptyString(companyId, record.companyId),
            organizationId: firstNonEmptyString(organizationId, record.organizationId),
            teamId: firstNonEmptyString(teamId, record.teamId),
            companyName: resolveCanonicalCompanyName(
              firstNonEmptyString(companyId, record.companyId),
              firstNonEmptyString(companyName, record.companyName)
            ),
            organizationName: firstNonEmptyString(organizationName, record.organizationName),
            teamName: firstNonEmptyString(teamName, record.teamName),
            companyLogoUrl: firstNonEmptyString(companyLogoUrl, record.companyLogoUrl),
            remoteAccessAllowedEmailPatterns: normalizeRemoteAccessAllowedEmailPatterns(
              remoteAccessAllowedEmailPatterns.length > 0
                ? remoteAccessAllowedEmailPatterns
                : record.remoteAccessAllowedEmailPatterns,
              firstNonEmptyString(companyId, record.companyId)
            ),
          };
          scopedRecord = appendReferenceHistory(
            scopedRecord,
            createHistoryEntry({
              actor,
              action: existing ? 'reference_updated' : 'reference_created',
              summary: existing
                ? 'Updated package pointer reference.'
                : 'Created package pointer reference.',
              changedFields: extractChangedFields(existing, scopedRecord),
            })
          );

          await storageManager.put(
            PACKAGE_TRACKING_DATABASE,
            `${REFERENCE_KEY_PREFIX}${scopedRecord.id}`,
            scopedRecord
          );
          const disabledDuplicates = await disableDuplicateReferencesForIdentity(
            storageManager,
            scopedRecord,
            actor
          );

          res.status(existing ? 200 : 201).json({
            success: true,
            reference: scopedRecord,
            disabledDuplicates,
          });
          return;
        }

        const context = await loadPackageContext(requestedPath);
        if (!context) {
          res.status(404).json({
            success: false,
            error:
              'Could not locate @aglit-ai/default-workspace package defaults. Build the package or provide packagePath.',
          });
          return;
        }

        const existingByPackageRoot = await findLatestLocalReferenceByPackageRoot(
          storageManager,
          context.packageRoot
        );
        const existing = existingByPackageRoot;

        const record = await buildReferenceRecordFromContext(context, updatePreference, existing);
        const existingScopeType =
          existing?.scopeType === 'company' ||
          existing?.scopeType === 'organization' ||
          existing?.scopeType === 'team'
            ? existing.scopeType
            : undefined;
        let scopedRecord: PackageReferenceRecord = {
          ...record,
          scopeType: scopeType ?? existingScopeType ?? record.scopeType,
          scopeId: firstNonEmptyString(scopeId, existing?.scopeId, record.scopeId),
          companyId: firstNonEmptyString(companyId, record.companyId, existing?.companyId),
          organizationId: firstNonEmptyString(
            organizationId,
            record.organizationId,
            existing?.organizationId
          ),
          teamId: firstNonEmptyString(teamId, record.teamId, existing?.teamId),
          companyName: resolveCanonicalCompanyName(
            firstNonEmptyString(companyId, record.companyId, existing?.companyId),
            firstNonEmptyString(companyName, record.companyName, existing?.companyName)
          ),
          organizationName: firstNonEmptyString(
            organizationName,
            record.organizationName,
            existing?.organizationName
          ),
          teamName: firstNonEmptyString(teamName, record.teamName, existing?.teamName),
          companyLogoUrl: firstNonEmptyString(
            companyLogoUrl,
            record.companyLogoUrl,
            existing?.companyLogoUrl
          ),
          remoteAccessAllowedEmailPatterns: normalizeRemoteAccessAllowedEmailPatterns(
            remoteAccessAllowedEmailPatterns.length > 0
              ? remoteAccessAllowedEmailPatterns
              : record.remoteAccessAllowedEmailPatterns,
            firstNonEmptyString(companyId, record.companyId, existing?.companyId)
          ),
        };
        scopedRecord = appendReferenceHistory(
          scopedRecord,
          createHistoryEntry({
            actor,
            action: existing ? 'reference_updated' : 'reference_created',
            summary: existing
              ? 'Updated local package pointer reference.'
              : 'Created local package pointer reference.',
            changedFields: extractChangedFields(existing, scopedRecord),
          })
        );
        await storageManager.put(
          PACKAGE_TRACKING_DATABASE,
          `${REFERENCE_KEY_PREFIX}${record.id}`,
          scopedRecord
        );
        const disabledDuplicates = await disableDuplicateLocalReferencesForPackageRoot(
          storageManager,
          scopedRecord,
          context.packageRoot,
          actor
        );
        const disabledIdentityDuplicates = await disableDuplicateReferencesForIdentity(
          storageManager,
          scopedRecord,
          actor
        );
        await refreshManagedToolRuntimeCaches(storageManager, 'package-references-create');

        res.status(existing ? 200 : 201).json({
          success: true,
          reference: scopedRecord,
          disabledDuplicates: disabledDuplicates + disabledIdentityDuplicates,
        });
      },
    },
    {
      path: '/:workspaceId/publish',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const workspaceId = (req.params.workspaceId || '').trim();
        if (!workspaceId) {
          res.status(400).json({
            success: false,
            error: 'workspaceId is required.',
          });
          return;
        }

        const existing = await storageManager.get<PackageReferenceRecord>(
          PACKAGE_TRACKING_DATABASE,
          `${REFERENCE_KEY_PREFIX}${workspaceId}`
        );
        if (!existing) {
          res.status(404).json({
            success: false,
            error: `Reference not found: ${workspaceId}`,
          });
          return;
        }

        const body = (req.body ?? {}) as Record<string, unknown>;
        try {
          const result = await publishReferenceToServer(storageManager, existing, {
            scopeType:
              body.scopeType === 'company' ||
              body.scopeType === 'organization' ||
              body.scopeType === 'team'
                ? body.scopeType
                : undefined,
            scopeId: toOptionalTrimmedString(body.scopeId),
            companyId: toOptionalTrimmedString(body.companyId),
            organizationId: toOptionalTrimmedString(body.organizationId),
            teamId: toOptionalTrimmedString(body.teamId),
            companyName: toOptionalTrimmedString(body.companyName),
            organizationName: toOptionalTrimmedString(body.organizationName),
            teamName: toOptionalTrimmedString(body.teamName),
            companyLogoUrl: toOptionalTrimmedString(body.companyLogoUrl),
            remoteAccessAllowedEmailPatterns: normalizeRemoteAccessAllowedEmailPatterns(
              body.remoteAccessAllowedEmailPatterns,
              toOptionalTrimmedString(body.companyId)
            ),
            sourceType:
              body.sourceType === 'local_path' ||
              body.sourceType === 'zip_url' ||
              body.sourceType === 'package'
                ? body.sourceType
                : undefined,
            source: toOptionalTrimmedString(body.source),
            displayName: toOptionalTrimmedString(body.displayName),
            version: toOptionalTrimmedString(body.version),
            slug: toOptionalTrimmedString(body.slug),
          });

          res.json({
            success: true,
            reference: result.updatedLocalReference,
            publishedReference: result.publishedReference,
          });
        } catch (error) {
          const message =
            error instanceof Error ? error.message : 'Failed to publish package pointer.';
          const lower = message.toLowerCase();
          const status = lower.includes('sign in is required')
            ? 401
            : lower.includes(`restricted to ${getInternalAdminEmail()}`) ||
                lower.includes('restricted to team-admin') ||
                lower.includes('restricted to team admin')
              ? 403
              : 400;
          res.status(status).json({
            success: false,
            error: message,
          });
        }
      },
    },
    {
      path: '/refresh',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const requestBody = (req.body ?? {}) as Record<string, unknown>;
        const actor = await getActorIdentity(storageManager);
        const all = requestBody.all === true;
        const workspaceId =
          typeof requestBody.workspaceId === 'string' ? requestBody.workspaceId.trim() : '';
        const applyUpdates = requestBody.applyUpdates !== false;

        if (applyUpdates) {
          try {
            await ensureNoManagedResourceConflicts(storageManager);
          } catch (error) {
            res.status(409).json({
              success: false,
              error:
                error instanceof Error
                  ? error.message
                  : 'Conflicting managed resource ids detected.',
            });
            return;
          }
        }

        if (all) {
          const references = await listReferences(storageManager);
          const results = await Promise.all(
            references.map(record =>
              refreshReference(storageManager, record, { applyUpdates, actor })
            )
          );
          await refreshManagedToolRuntimeCaches(storageManager, 'package-references-refresh-all');
          res.json({
            success: true,
            results,
          });
          return;
        }

        if (!workspaceId) {
          res.status(400).json({
            success: false,
            error: 'workspaceId is required when all=false.',
          });
          return;
        }

        const record = await storageManager.get<PackageReferenceRecord>(
          PACKAGE_TRACKING_DATABASE,
          `${REFERENCE_KEY_PREFIX}${workspaceId}`
        );
        if (!record) {
          res.status(404).json({
            success: false,
            error: `Reference not found: ${workspaceId}`,
          });
          return;
        }

        const result = await refreshReference(storageManager, record, { applyUpdates, actor });
        await refreshManagedToolRuntimeCaches(storageManager, 'package-references-refresh-one');
        res.json({
          success: true,
          result,
        });
      },
    },
    {
      path: '/:workspaceId/history',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        const workspaceId = (req.params.workspaceId || '').trim();
        if (!workspaceId) {
          res.status(400).json({
            success: false,
            error: 'workspaceId is required.',
          });
          return;
        }

        const existing = await loadReferenceForRequest(storageManager, workspaceId);
        if (!existing) {
          res.status(404).json({
            success: false,
            error: `Reference not found: ${workspaceId}`,
          });
          return;
        }

        const localHistory = Array.isArray(existing.changeHistory) ? existing.changeHistory : [];
        const [serverAuditHistory, gitHistory] = await Promise.all([
          fetchServerReferenceAuditHistory(storageManager, existing),
          loadGitReferenceHistory(existing),
        ]);

        const mergedHistory = [
          ...localHistory.map(normalizeLocalHistoryEntry),
          ...serverAuditHistory,
          ...gitHistory,
        ].sort((a, b) => toTimestampValue(b.timestamp) - toTimestampValue(a.timestamp));

        res.json({
          success: true,
          workspaceId,
          history: mergedHistory,
          sources: {
            local: localHistory.length,
            serverAudit: serverAuditHistory.length,
            git: gitHistory.length,
          },
        });
      },
    },
    {
      path: '/home-widgets',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        const workspaceId =
          typeof req.query?.workspaceId === 'string' ? req.query.workspaceId.trim() : '';
        const includeData = req.query?.includeData !== 'false';
        const snapshot = await getManagedResourcesSnapshot(storageManager, { bustCache: true });

        const scopedWidgets = snapshot.widgets.filter(widget =>
          workspaceId ? widget.source.workspaceId === workspaceId : true
        );

        const widgets: HomeWidgetItem[] = [];
        for (const entry of scopedWidgets) {
          const widget = entry.widget;
          if (widget.enabled === false) {
            continue;
          }
          const dataFilePath =
            typeof widget.dataFilePath === 'string' ? widget.dataFilePath.trim() : '';
          if (!dataFilePath) {
            continue;
          }

          const icon =
            typeof widget.icon === 'string' && widget.icon.trim().length > 0
              ? widget.icon.trim()
              : undefined;
          const { data, error } = includeData
            ? await readWidgetDataDocument(storageManager, entry.id, dataFilePath)
            : { data: null, error: undefined };
          const media = Array.isArray(data?.media)
            ? data.media
                .map((mediaEntry, mediaIndex) => {
                  const httpUrl =
                    typeof mediaEntry?.url === 'string' && isHttpUrl(mediaEntry.url)
                      ? mediaEntry.url.trim()
                      : null;
                  const runtimePath =
                    typeof mediaEntry?.path === 'string' ? mediaEntry.path.trim() : '';
                  const runtimeUrl = runtimePath
                    ? `/workspaces/${encodeURIComponent(entry.source.workspaceId)}/widgets/${encodeURIComponent(entry.id)}/media/${mediaIndex}`
                    : null;
                  const resolvedUrl = httpUrl || runtimeUrl;
                  if (!resolvedUrl) {
                    return null;
                  }
                  return {
                    id:
                      typeof mediaEntry?.id === 'string' && mediaEntry.id.trim().length > 0
                        ? mediaEntry.id.trim()
                        : `media-${mediaIndex + 1}`,
                    label:
                      typeof mediaEntry?.label === 'string' && mediaEntry.label.trim().length > 0
                        ? mediaEntry.label.trim()
                        : undefined,
                    type: normalizeWidgetMediaType(mediaEntry?.type),
                    url: resolvedUrl,
                    mimeType:
                      typeof mediaEntry?.mimeType === 'string' &&
                      mediaEntry.mimeType.trim().length > 0
                        ? mediaEntry.mimeType.trim()
                        : undefined,
                    description:
                      typeof mediaEntry?.description === 'string' &&
                      mediaEntry.description.trim().length > 0
                        ? mediaEntry.description.trim()
                        : undefined,
                    thumbnailUrl:
                      typeof mediaEntry?.thumbnailUrl === 'string' &&
                      mediaEntry.thumbnailUrl.trim().length > 0 &&
                      isHttpUrl(mediaEntry.thumbnailUrl)
                        ? mediaEntry.thumbnailUrl.trim()
                        : undefined,
                  };
                })
                .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
            : undefined;

          widgets.push({
            id: entry.id,
            name:
              (typeof widget.name === 'string' && widget.name.trim().length > 0
                ? widget.name.trim()
                : entry.id) || entry.id,
            description:
              typeof widget.description === 'string' && widget.description.trim().length > 0
                ? widget.description.trim()
                : undefined,
            primitive:
              typeof widget.primitive === 'string' && widget.primitive.trim().length > 0
                ? widget.primitive.trim()
                : 'metric_tiles',
            icon,
            iconUrl: icon
              ? `/workspaces/${encodeURIComponent(entry.source.workspaceId)}/widgets/${encodeURIComponent(entry.id)}/icon`
              : undefined,
            dataFilePath,
            updateTaskId:
              typeof widget.updateTaskId === 'string' && widget.updateTaskId.trim().length > 0
                ? widget.updateTaskId.trim()
                : undefined,
            refreshIntervalMinutes:
              typeof widget.refreshIntervalMinutes === 'number' &&
              Number.isFinite(widget.refreshIntervalMinutes)
                ? widget.refreshIntervalMinutes
                : undefined,
            staleAfterMinutes:
              typeof widget.staleAfterMinutes === 'number' &&
              Number.isFinite(widget.staleAfterMinutes)
                ? widget.staleAfterMinutes
                : undefined,
            order:
              typeof widget.order === 'number' && Number.isFinite(widget.order)
                ? widget.order
                : undefined,
            enabled: widget.enabled ?? true,
            tags: Array.isArray(widget.tags)
              ? widget.tags.filter(
                  (tag): tag is string => typeof tag === 'string' && tag.trim().length > 0
                )
              : undefined,
            readOnly: true,
            managedSource:
              widget.managedSource && typeof widget.managedSource === 'object'
                ? widget.managedSource
                : {},
            managedSourceUrl:
              typeof widget.managedSourceUrl === 'string' &&
              widget.managedSourceUrl.trim().length > 0
                ? widget.managedSourceUrl.trim()
                : undefined,
            data,
            dataError: error,
            media,
          });
        }

        widgets.sort((a, b) => {
          const orderA = typeof a.order === 'number' ? a.order : Number.MAX_SAFE_INTEGER;
          const orderB = typeof b.order === 'number' ? b.order : Number.MAX_SAFE_INTEGER;
          if (orderA !== orderB) {
            return orderA - orderB;
          }
          return a.name.localeCompare(b.name);
        });

        res.json({
          success: true,
          workspaceId: workspaceId || undefined,
          widgets,
          generatedAt: snapshot.generatedAt,
        });
      },
    },
    {
      path: '/:workspaceId/home-personalization',
      method: 'GET',
      handler: workspaceHomePersonalizationHandler,
    },
    {
      path: '/:workspaceId/home-personalization',
      method: 'GET',
      handler: workspaceHomePersonalizationHandler,
    },
    {
      path: '/:workspaceId/rail-feed',
      method: 'GET',
      handler: workspaceRailFeedHandler,
    },
    {
      path: '/:workspaceId/rail-feed',
      method: 'GET',
      handler: workspaceRailFeedHandler,
    },
    {
      path: '/:workspaceId/resources',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        const workspaceId = (req.params.workspaceId || '').trim();
        if (!workspaceId) {
          res.status(400).json({
            success: false,
            error: 'workspaceId is required.',
          });
          return;
        }

        const requestedFilters = extractRequestedReferenceFilters(
          req.query as Record<string, unknown>
        );
        const existing = await loadReferenceForRequest(
          storageManager,
          workspaceId,
          requestedFilters
        );
        if (!existing) {
          res.status(404).json({
            success: false,
            error: `Reference not found: ${workspaceId}`,
          });
          return;
        }

        const context = await loadPackageContextFromReference(storageManager, existing);
        try {
          await authorizeManagedReferenceAccess(storageManager, existing);
        } catch (error) {
          const message =
            error instanceof Error ? error.message : 'Managed reference access denied.';
          const hostname = (req.hostname || '').trim().toLowerCase();
          const allowLocalDevBypass =
            process.env.NODE_ENV !== 'production' &&
            Boolean(context) &&
            (hostname === '127.0.0.1' || hostname === 'localhost');
          if (!allowLocalDevBypass) {
            const isAuthError = /sign in is required/i.test(message);
            res.status(isAuthError ? 401 : 403).json({
              success: false,
              error: message,
            });
            return;
          }
          console.warn('[WorkspaceRouter] Bypassing managed reference authorization in local dev', {
            workspaceId,
            hostname,
            message,
          });
        }
        const digest = await buildReferenceResourceDigest(storageManager, existing);
        const publishStatus = getReferencePublishStatus(existing, digest);
        if (!context) {
          res.json({
            success: true,
            workspaceId,
            resources: EMPTY_REFERENCE_RESOURCE_GROUPS,
            resourceSelection:
              normalizeReferenceResourceSelection(existing.resourceSelection) || {},
            publishStatus,
            warning:
              existing.sourceType === 'zip_url'
                ? 'This reference points to a remote zip and is not available locally yet.'
                : 'This package pointer is not available locally yet.',
          });
          return;
        }

        res.json({
          success: true,
          workspaceId,
          resources: buildReferenceResourceGroups(existing, context),
          resourceSelection: normalizeReferenceResourceSelection(existing.resourceSelection) || {},
          publishStatus,
        });
      },
    },
    {
      path: '/:workspaceId/resources',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        const workspaceId = (req.params.workspaceId || '').trim();
        if (!workspaceId) {
          res.status(400).json({
            success: false,
            error: 'workspaceId is required.',
          });
          return;
        }

        const requestedFilters = extractRequestedReferenceFilters(
          req.query as Record<string, unknown>
        );
        const existing = await loadReferenceForRequest(
          storageManager,
          workspaceId,
          requestedFilters
        );
        if (!existing) {
          res.status(404).json({
            success: false,
            error: `Reference not found: ${workspaceId}`,
          });
          return;
        }

        const context = await loadPackageContextFromReference(storageManager, existing);
        try {
          await authorizeManagedReferenceAccess(storageManager, existing);
        } catch (error) {
          const message =
            error instanceof Error ? error.message : 'Managed reference access denied.';
          const hostname = (req.hostname || '').trim().toLowerCase();
          const allowLocalDevBypass =
            process.env.NODE_ENV !== 'production' &&
            Boolean(context) &&
            (hostname === '127.0.0.1' || hostname === 'localhost');
          if (!allowLocalDevBypass) {
            const isAuthError = /sign in is required/i.test(message);
            res.status(isAuthError ? 401 : 403).json({
              success: false,
              error: message,
            });
            return;
          }
          console.warn('[WorkspaceRouter] Bypassing managed reference authorization in local dev', {
            workspaceId,
            hostname,
            message,
          });
        }
        const digest = await buildReferenceResourceDigest(storageManager, existing);
        const publishStatus = getReferencePublishStatus(existing, digest);
        if (!context) {
          res.json({
            success: true,
            workspaceId,
            resources: EMPTY_REFERENCE_RESOURCE_GROUPS,
            resourceSelection:
              normalizeReferenceResourceSelection(existing.resourceSelection) || {},
            publishStatus,
            warning:
              existing.sourceType === 'zip_url'
                ? 'This reference points to a remote zip and is not available locally yet.'
                : 'This package pointer is not available locally yet.',
          });
          return;
        }

        res.json({
          success: true,
          workspaceId,
          resources: buildReferenceResourceGroups(existing, context),
          resourceSelection: normalizeReferenceResourceSelection(existing.resourceSelection) || {},
          publishStatus,
        });
      },
    },
    {
      path: '/:workspaceId/resource-selection',
      method: 'PUT',
      handler: async (req: Request, res: Response) => {
        const workspaceId = (req.params.workspaceId || '').trim();
        if (!workspaceId) {
          res.status(400).json({
            success: false,
            error: 'workspaceId is required.',
          });
          return;
        }

        const existing = await loadReferenceForRequest(storageManager, workspaceId);
        if (!existing) {
          res.status(404).json({
            success: false,
            error: `Reference not found: ${workspaceId}`,
          });
          return;
        }

        try {
          await authorizeManagedReferenceAccess(storageManager, existing);
        } catch (error) {
          const message =
            error instanceof Error ? error.message : 'Managed reference access denied.';
          const isAuthError = /sign in is required/i.test(message);
          res.status(isAuthError ? 401 : 403).json({
            success: false,
            error: message,
          });
          return;
        }

        const requestBody = (req.body ?? {}) as Record<string, unknown>;
        const nextSelection =
          normalizeReferenceResourceSelection(requestBody.resourceSelection) || undefined;
        const actor = await getActorIdentity(storageManager);
        const nextRecord = appendReferenceHistory(
          {
            ...existing,
            resourceSelection: nextSelection,
          },
          createHistoryEntry({
            actor,
            action: 'resource_selection_updated',
            summary: 'Updated selected resources for this package pointer.',
            changedFields: ['resourceSelection'],
          })
        );

        await storageManager.put(
          PACKAGE_TRACKING_DATABASE,
          `${REFERENCE_KEY_PREFIX}${existing.id}`,
          nextRecord
        );
        const digest = await buildReferenceResourceDigest(storageManager, nextRecord);
        const publishStatus = getReferencePublishStatus(nextRecord, digest);

        res.json({
          success: true,
          workspaceId,
          resourceSelection: nextSelection || {},
          publishStatus,
        });
      },
    },
    {
      path: '/:workspaceId/publish-status',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        const workspaceId = (req.params.workspaceId || '').trim();
        if (!workspaceId) {
          res.status(400).json({
            success: false,
            error: 'workspaceId is required.',
          });
          return;
        }

        const existing = await loadReferenceForRequest(storageManager, workspaceId);
        if (!existing) {
          res.status(404).json({
            success: false,
            error: `Reference not found: ${workspaceId}`,
          });
          return;
        }

        try {
          await authorizeManagedReferenceAccess(storageManager, existing);
        } catch (error) {
          const message =
            error instanceof Error ? error.message : 'Managed reference access denied.';
          const isAuthError = /sign in is required/i.test(message);
          res.status(isAuthError ? 401 : 403).json({
            success: false,
            error: message,
          });
          return;
        }

        const digest = await buildReferenceResourceDigest(storageManager, existing);
        const publishStatus = getReferencePublishStatus(existing, digest);
        const digestChanges = diffReferenceResourceDigests(
          existing.lastPublishedResourceDigest,
          digest
        );

        res.json({
          success: true,
          workspaceId,
          ...publishStatus,
          currentDigest: digest,
          digestChanges,
        });
      },
    },
    {
      path: '/publish-eligibility',
      method: 'GET',
      handler: async (_req: Request, res: Response) => {
        try {
          const eligibility = await fetchCurrentPublishEligibility(storageManager);
          res.json({
            success: true,
            eligible: eligibility.eligible,
            companyDomain: eligibility.companyDomain ?? null,
            companyId: eligibility.companyId ?? null,
            companyName: eligibility.companyName ?? null,
            userEmail: eligibility.userEmail ?? null,
          });
        } catch (error) {
          const message =
            error instanceof Error
              ? error.message
              : 'Failed to verify workspace publish eligibility.';
          const lower = message.toLowerCase();
          const status = lower.includes('sign in is required') ? 401 : 403;
          res.status(status).json({
            success: false,
            eligible: false,
            error: message,
          });
        }
      },
    },
    {
      path: '/:workspaceId/source-zip',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        const workspaceId = (req.params.workspaceId || '').trim();
        if (!workspaceId) {
          res.status(400).json({
            success: false,
            error: 'workspaceId is required.',
          });
          return;
        }

        const existing = await loadReferenceForRequest(storageManager, workspaceId);
        if (!existing) {
          res.status(404).json({
            success: false,
            error: `Reference not found: ${workspaceId}`,
          });
          return;
        }

        if (existing.sourceType !== 'zip_url') {
          res.status(400).json({
            success: false,
            error: 'This reference is not a ZIP source.',
          });
          return;
        }

        let authorizedSource: { email: string; sourceReference: string };
        try {
          authorizedSource = await authorizeZipReferenceAccess(storageManager, existing);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'ZIP source access denied.';
          const isAuthError = /sign in is required/i.test(message);
          res.status(isAuthError ? 401 : 403).json({
            success: false,
            error: message,
          });
          return;
        }

        let upstreamResponse: globalThis.Response;
        try {
          const session = await getCurrentOAuthSession(storageManager);
          const headers = new Headers();
          if (session.accessToken) {
            headers.set('Authorization', `Bearer ${session.accessToken}`);
          }
          upstreamResponse = await fetch(authorizedSource.sourceReference, {
            method: 'GET',
            headers,
          });
        } catch (error) {
          res.status(502).json({
            success: false,
            error: error instanceof Error ? error.message : 'Failed to fetch ZIP source.',
          });
          return;
        }

        if (!upstreamResponse.ok) {
          const bodyText = await upstreamResponse.text();
          res.status(502).json({
            success: false,
            error:
              bodyText ||
              `Failed to fetch ZIP source (${upstreamResponse.status} ${upstreamResponse.statusText}).`,
          });
          return;
        }

        const buffer = Buffer.from(await upstreamResponse.arrayBuffer());
        const contentType =
          toOptionalTrimmedString(upstreamResponse.headers.get('content-type')) ||
          'application/zip';
        const downloadFilename = deriveZipDownloadFilename(
          existing,
          authorizedSource.sourceReference
        );

        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${downloadFilename.replace(/"/g, '')}"`
        );
        res.type(contentType).send(buffer);
      },
    },
    {
      path: '/:workspaceId/widgets/:widgetId/icon',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        const workspaceId = (req.params.workspaceId || '').trim();
        const widgetId = (req.params.widgetId || '').trim();
        if (!workspaceId || !widgetId) {
          res.status(400).json({
            success: false,
            error: 'workspaceId and widgetId are required.',
          });
          return;
        }

        const existing = await loadReferenceForRequest(storageManager, workspaceId);
        if (!existing) {
          res.status(404).json({
            success: false,
            error: `Reference not found: ${workspaceId}`,
          });
          return;
        }

        const context = await loadPackageContextFromReference(storageManager, existing);
        if (!context) {
          res.status(404).json({
            success: false,
            error: 'Package source for this reference is not available locally.',
          });
          return;
        }

        let widgetIconPath: string | null = null;
        for (let index = 0; index < context.manifest.resources.widgets.length; index += 1) {
          const widget = context.manifest.resources.widgets[index];
          const originalId = normalizeResourceId(widget.id, `widget-${index + 1}`);
          const scopedId = buildReferenceScopedResourceId(
            existing,
            originalId,
            `widget-${index + 1}`
          );
          if (widgetId !== scopedId && widgetId !== originalId) {
            continue;
          }
          const iconPath = typeof widget.icon === 'string' ? widget.icon.trim() : '';
          if (!iconPath) {
            res.status(404).json({
              success: false,
              error: 'This widget does not define an icon.',
            });
            return;
          }
          widgetIconPath = iconPath;
          break;
        }

        if (!widgetIconPath) {
          res.status(404).json({
            success: false,
            error: `Widget not found for reference: ${widgetId}`,
          });
          return;
        }

        if (UNSAFE_URL_SCHEME_PATTERN.test(widgetIconPath)) {
          res.status(400).json({
            success: false,
            error: 'Unsupported widget icon URL scheme.',
          });
          return;
        }

        let buffer: Buffer;
        if (isHttpUrl(widgetIconPath)) {
          try {
            buffer = await fetchRemoteIconBuffer(widgetIconPath);
          } catch (error) {
            res.status(502).json({
              success: false,
              error: error instanceof Error ? error.message : 'Failed to fetch remote widget icon.',
            });
            return;
          }
        } else {
          const iconPath = resolveReferenceIconPath(existing, context, widgetIconPath);
          if (!iconPath) {
            res.status(404).json({
              success: false,
              error: 'Could not resolve widget icon path inside the package roots.',
            });
            return;
          }

          let stat;
          try {
            stat = await fs.stat(iconPath);
          } catch {
            stat = null;
          }
          if (!stat || !stat.isFile()) {
            res.status(404).json({
              success: false,
              error: 'Widget icon file was not found.',
            });
            return;
          }
          if (stat.size <= 0 || stat.size > MAX_REFERENCE_ICON_BYTES) {
            res.status(413).json({
              success: false,
              error: 'Widget icon file size is invalid.',
            });
            return;
          }
          buffer = await fs.readFile(iconPath);
        }

        const mimeType = detectSafeImageMime(buffer);
        if (!mimeType) {
          res.status(415).json({
            success: false,
            error:
              'Unsupported icon file type. Only PNG, JPEG, GIF, WebP, BMP, and ICO are allowed.',
          });
          return;
        }

        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.type(mimeType).send(buffer);
      },
    },
    {
      path: '/:workspaceId/widgets/:widgetId/media/:mediaIndex',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        const workspaceId = (req.params.workspaceId || '').trim();
        const widgetId = (req.params.widgetId || '').trim();
        const mediaIndexRaw = (req.params.mediaIndex || '').trim();
        const mediaIndex = Number.parseInt(mediaIndexRaw, 10);
        if (!workspaceId || !widgetId || !Number.isInteger(mediaIndex) || mediaIndex < 0) {
          res.status(400).json({
            success: false,
            error: 'workspaceId, widgetId, and a valid mediaIndex are required.',
          });
          return;
        }

        const existing = await loadReferenceForRequest(storageManager, workspaceId);
        if (!existing) {
          res.status(404).json({
            success: false,
            error: `Reference not found: ${workspaceId}`,
          });
          return;
        }

        const context = await loadPackageContextFromReference(storageManager, existing);
        if (!context) {
          res.status(404).json({
            success: false,
            error: 'Package source for this reference is not available locally.',
          });
          return;
        }

        let matchedWidget: AglitWidgetDefinition | null = null;
        let matchedWidgetScopedId = widgetId;
        for (let index = 0; index < context.manifest.resources.widgets.length; index += 1) {
          const widget = context.manifest.resources.widgets[index];
          const originalId = normalizeResourceId(widget.id, `widget-${index + 1}`);
          const scopedId = buildReferenceScopedResourceId(
            existing,
            originalId,
            `widget-${index + 1}`
          );
          if (widgetId !== scopedId && widgetId !== originalId) {
            continue;
          }
          matchedWidget = widget;
          matchedWidgetScopedId = scopedId;
          break;
        }
        if (!matchedWidget) {
          res.status(404).json({
            success: false,
            error: `Widget not found for reference: ${widgetId}`,
          });
          return;
        }

        const dataFilePath =
          typeof matchedWidget.dataFilePath === 'string' ? matchedWidget.dataFilePath.trim() : '';
        if (!dataFilePath) {
          res.status(404).json({
            success: false,
            error: 'Widget does not define a data file path.',
          });
          return;
        }

        const { data, error } = await readWidgetDataDocument(
          storageManager,
          matchedWidgetScopedId,
          dataFilePath
        );
        if (!data) {
          res.status(404).json({
            success: false,
            error: error || 'Widget data not found.',
          });
          return;
        }

        const mediaEntry =
          Array.isArray(data.media) && data.media.length > mediaIndex
            ? data.media[mediaIndex]
            : null;
        if (!mediaEntry) {
          res.status(404).json({
            success: false,
            error: `Media entry not found at index ${mediaIndex}.`,
          });
          return;
        }

        if (typeof mediaEntry.url === 'string' && isHttpUrl(mediaEntry.url)) {
          res.redirect(mediaEntry.url);
          return;
        }

        const runtimePath = typeof mediaEntry.path === 'string' ? mediaEntry.path.trim() : '';
        const resolvedMediaPath = runtimePath
          ? resolveRuntimeWidgetMediaPath(storageManager, runtimePath)
          : null;
        if (!resolvedMediaPath) {
          res.status(404).json({
            success: false,
            error: 'Media path is invalid or unavailable.',
          });
          return;
        }

        let stat;
        try {
          stat = await fs.stat(resolvedMediaPath);
        } catch {
          stat = null;
        }
        if (!stat || !stat.isFile()) {
          res.status(404).json({
            success: false,
            error: 'Media file was not found.',
          });
          return;
        }
        if (stat.size <= 0 || stat.size > MAX_WIDGET_MEDIA_BYTES) {
          res.status(413).json({
            success: false,
            error: 'Media file size is invalid.',
          });
          return;
        }

        const mimeType =
          (typeof mediaEntry.mimeType === 'string' && mediaEntry.mimeType.trim().length > 0
            ? mediaEntry.mimeType.trim()
            : null) ||
          inferMediaMimeType(resolvedMediaPath) ||
          'application/octet-stream';
        const buffer = await fs.readFile(resolvedMediaPath);

        res.setHeader('Cache-Control', 'private, max-age=60');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.type(mimeType).send(buffer);
      },
    },
    {
      path: '/:workspaceId/assets/*assetPath',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        const workspaceId = (req.params.workspaceId || '').trim();
        const rawAssetPath = Array.isArray(req.params?.assetPath)
          ? req.params.assetPath
              .map(segment => String(segment))
              .join('/')
              .trim()
          : typeof req.params?.assetPath === 'string'
            ? req.params.assetPath.trim()
            : typeof req.params?.['0'] === 'string'
              ? req.params['0'].trim()
              : '';
        const assetPath = (() => {
          if (!rawAssetPath) {
            return '';
          }
          try {
            return decodeURIComponent(rawAssetPath);
          } catch {
            return rawAssetPath;
          }
        })();

        if (!workspaceId || !assetPath) {
          res.status(400).json({
            success: false,
            error: 'workspaceId and asset path are required.',
          });
          return;
        }

        const existing = await loadReferenceForRequest(storageManager, workspaceId);
        if (!existing) {
          res.status(404).json({
            success: false,
            error: `Reference not found: ${workspaceId}`,
          });
          return;
        }

        const context = await loadPackageContextFromReference(storageManager, existing);
        if (!context) {
          res.status(404).json({
            success: false,
            error: 'Package source for this reference is not available locally.',
          });
          return;
        }

        const resolvedAssetPath = resolveReferenceAssetPath(existing, context, assetPath);
        if (!resolvedAssetPath) {
          res.status(404).json({
            success: false,
            error: 'Could not resolve asset path inside the package roots.',
          });
          return;
        }

        let stat;
        try {
          stat = await fs.stat(resolvedAssetPath);
        } catch {
          stat = null;
        }
        if (!stat || !stat.isFile()) {
          res.status(404).json({
            success: false,
            error: 'Asset file was not found.',
          });
          return;
        }
        if (stat.size <= 0 || stat.size > MAX_REFERENCE_BRANDING_ASSET_BYTES) {
          res.status(413).json({
            success: false,
            error: 'Asset file size is invalid.',
          });
          return;
        }

        const mimeType = inferMediaMimeType(resolvedAssetPath) || 'application/octet-stream';
        const buffer = await fs.readFile(resolvedAssetPath);
        res.setHeader('Cache-Control', 'private, max-age=300');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.type(mimeType).send(buffer);
      },
    },
    {
      path: '/:workspaceId/icon',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        const workspaceId = (req.params.workspaceId || '').trim();
        if (!workspaceId) {
          res.status(400).json({
            success: false,
            error: 'workspaceId is required.',
          });
          return;
        }

        const existing = await loadReferenceForRequest(storageManager, workspaceId);
        if (!existing) {
          res.status(404).json({
            success: false,
            error: `Reference not found: ${workspaceId}`,
          });
          return;
        }

        const context = await loadPackageContextFromReference(storageManager, existing);
        const companyLogoUrl = firstNonEmptyString(
          toOptionalTrimmedString(context?.manifest.companyLogoUrl),
          toOptionalTrimmedString(existing.companyLogoUrl)
        );
        if (!companyLogoUrl) {
          res.status(404).json({
            success: false,
            error: 'No company logo configured for this package reference.',
          });
          return;
        }

        if (UNSAFE_URL_SCHEME_PATTERN.test(companyLogoUrl)) {
          res.status(400).json({
            success: false,
            error: 'Unsupported logo URL scheme.',
          });
          return;
        }
        let buffer: Buffer;
        if (isHttpUrl(companyLogoUrl)) {
          try {
            buffer = await fetchRemoteIconBuffer(companyLogoUrl);
          } catch (error) {
            res.status(502).json({
              success: false,
              error: error instanceof Error ? error.message : 'Failed to fetch remote logo image.',
            });
            return;
          }
        } else {
          const iconPath = resolveReferenceIconPath(existing, context, companyLogoUrl);
          if (!iconPath) {
            res.status(404).json({
              success: false,
              error: 'Could not resolve logo path inside the package roots.',
            });
            return;
          }

          let stat;
          try {
            stat = await fs.stat(iconPath);
          } catch {
            stat = null;
          }
          if (!stat || !stat.isFile()) {
            res.status(404).json({
              success: false,
              error: 'Logo file was not found.',
            });
            return;
          }
          if (stat.size <= 0 || stat.size > MAX_REFERENCE_ICON_BYTES) {
            res.status(413).json({
              success: false,
              error: 'Logo file size is invalid.',
            });
            return;
          }

          buffer = await fs.readFile(iconPath);
        }
        const mimeType = detectSafeImageMime(buffer);
        if (!mimeType) {
          res.status(415).json({
            success: false,
            error:
              'Unsupported logo file type. Only PNG, JPEG, GIF, WebP, BMP, and ICO are allowed.',
          });
          return;
        }

        res.setHeader('Cache-Control', 'private, max-age=300');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.type(mimeType).send(buffer);
      },
    },
    {
      path: '/:workspaceId/api-keys',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        const workspaceId = (req.params.workspaceId || '').trim();
        if (!workspaceId) {
          res.status(400).json({
            success: false,
            error: 'workspaceId is required.',
          });
          return;
        }

        const key = `${REFERENCE_KEY_PREFIX}${workspaceId}`;
        const existing = await storageManager.get<PackageReferenceRecord>(
          PACKAGE_TRACKING_DATABASE,
          key
        );
        if (!existing) {
          res.status(404).json({
            success: false,
            error: `Reference not found: ${workspaceId}`,
          });
          return;
        }

        const apiKeyService = getApiKeyService();
        const keys = await apiKeyService.getApiKeys(buildReferenceApiKeyScopeId(workspaceId));
        res.json({
          success: true,
          workspaceId,
          apiKeys: sanitizeApiKeysForList(keys),
        });
      },
    },
    {
      path: '/:workspaceId/api-keys',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const workspaceId = (req.params.workspaceId || '').trim();
        if (!workspaceId) {
          res.status(400).json({
            success: false,
            error: 'workspaceId is required.',
          });
          return;
        }

        const key = `${REFERENCE_KEY_PREFIX}${workspaceId}`;
        const existing = await storageManager.get<PackageReferenceRecord>(
          PACKAGE_TRACKING_DATABASE,
          key
        );
        if (!existing) {
          res.status(404).json({
            success: false,
            error: `Reference not found: ${workspaceId}`,
          });
          return;
        }

        const requestBody = (req.body ?? {}) as Record<string, unknown>;
        const name = toOptionalTrimmedString(requestBody.name) || `${existing.slug} key`;
        const apiKeyService = getApiKeyService();
        const created = await apiKeyService.createApiKey(
          buildReferenceApiKeyScopeId(workspaceId),
          name
        );

        res.status(201).json({
          success: true,
          workspaceId,
          apiKey: created,
        });
      },
    },
    {
      path: '/:workspaceId/api-keys/:keyId',
      method: 'DELETE',
      handler: async (req: Request, res: Response) => {
        const workspaceId = (req.params.workspaceId || '').trim();
        const keyId = (req.params.keyId || '').trim();
        if (!workspaceId || !keyId) {
          res.status(400).json({
            success: false,
            error: 'workspaceId and keyId are required.',
          });
          return;
        }

        const key = `${REFERENCE_KEY_PREFIX}${workspaceId}`;
        const existing = await storageManager.get<PackageReferenceRecord>(
          PACKAGE_TRACKING_DATABASE,
          key
        );
        if (!existing) {
          res.status(404).json({
            success: false,
            error: `Reference not found: ${workspaceId}`,
          });
          return;
        }

        const apiKeyService = getApiKeyService();
        const removed = await apiKeyService.deleteApiKey(
          buildReferenceApiKeyScopeId(workspaceId),
          keyId
        );

        if (!removed) {
          res.status(404).json({
            success: false,
            error: `API key not found: ${keyId}`,
          });
          return;
        }

        res.json({
          success: true,
          removed: true,
          workspaceId,
          keyId,
        });
      },
    },
    {
      path: '/resolve-api-key',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const requestBody = (req.body ?? {}) as Record<string, unknown>;
        const apiKey = toOptionalTrimmedString(requestBody.apiKey);
        if (!apiKey) {
          res.status(400).json({
            success: false,
            error: 'apiKey is required.',
          });
          return;
        }

        const references = await listReferences(storageManager);
        const enabledReferences = references.filter(reference => reference.enabled !== false);
        const apiKeyService = getApiKeyService();

        for (const reference of enabledReferences) {
          const scopeId = buildReferenceApiKeyScopeId(reference.id);
          const isValid = await apiKeyService.validateApiKey(scopeId, apiKey);
          if (!isValid) {
            continue;
          }

          const keys = await apiKeyService.getApiKeys(scopeId);
          const matched = keys.find(entry => entry.key === apiKey) || null;
          res.json({
            success: true,
            reference: {
              ...reference,
              apiKeyId: matched?.id,
              apiKeyName: matched?.name,
            },
          });
          return;
        }

        res.status(401).json({
          success: false,
          error: 'Invalid API key',
        });
      },
    },
    {
      path: '/:workspaceId',
      method: 'DELETE',
      handler: async (req: Request, res: Response) => {
        const workspaceId = (req.params.workspaceId || '').trim();
        if (!workspaceId) {
          res.status(400).json({
            success: false,
            error: 'workspaceId is required.',
          });
          return;
        }

        const key = `${REFERENCE_KEY_PREFIX}${workspaceId}`;
        const existing = await storageManager.get<PackageReferenceRecord>(
          PACKAGE_TRACKING_DATABASE,
          key
        );
        if (!existing) {
          res.status(404).json({
            success: false,
            error: `Reference not found: ${workspaceId}`,
          });
          return;
        }

        await storageManager.delete(PACKAGE_TRACKING_DATABASE, key);
        await refreshManagedToolRuntimeCaches(storageManager, 'package-references-delete');

        res.json({
          success: true,
          removed: true,
          workspaceId,
        });
      },
    },
  ]);

  return baseRouter.getRouter();
}

export const createPackageResourcesRouter = createWorkspaceRouter;

export default createWorkspaceRouter;
