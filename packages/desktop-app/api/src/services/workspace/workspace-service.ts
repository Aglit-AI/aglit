import { shouldInstallManagerTask } from './manager-task-installation';
import {
  validateEmployeeManagement,
  type EmployeeDeviceAssignment,
} from '@aglit-ai/types/device-registration';
import { selectEmployeeTeamAssignments } from '@aglit-ai/types/employee-task-delegation';
import { withManagerRolePrompt } from '../agent/manager-role-prompt';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { logWorkspaceServiceTrace } from './workspace-service-trace';
import path from 'path';
import { pathToFileURL } from 'url';

import type {
  AgentConfig,
  AglitWidgetDefinition,
  Task,
  TaskStatus,
  WorkspaceToolHint,
  WorkspaceEmployeeTeam,
} from '@aglit-ai/types';

import type { FileStorageManager } from '../core/file-storage-manager';
import { resolveRemoteZipPackageRoots } from '../package/remote-workspace-package-cache';
import { getPublicApiBaseUrl } from '../../config/remote-config';

const PACKAGE_TRACKING_DATABASE = 'workspaces';
const REFERENCE_KEY_PREFIX = 'reference:';
const AGLIT_REFERENCE_ID_PREFIX = 'aglref_';
const DEFAULT_PACKAGE_SLUG = 'aglit-workspace';
const BUNDLED_PACKAGE_RESOURCES_DIR = 'workspaces';
const SNAPSHOT_CACHE_TTL_MS = 60_000;
const PACKAGE_MANIFEST_LOAD_CACHE_TTL_MS = 30_000;
const BUNDLED_PACKAGE_REFERENCES_CACHE_TTL_MS = 5 * 60_000;
const FAILED_REFERENCE_RETRY_TTL_MS = 30_000;
const PACKAGE_CONTEXT_LOAD_TIMEOUT_MS = 7_500;
const MANAGED_SOURCE_DEFAULT_TIMESTAMP = new Date(0).toISOString();
const EMAIL_EXACT_PATTERN_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_DOMAIN_WILDCARD_PATTERN_RE = /^\*@[a-z0-9.-]+\.[a-z]{2,}$/i;

type SourceMode = 'manifest' | 'defaults';
type UpdatePreference = 'manual' | 'latest';
type ManagedScopeType = 'company' | 'organization' | 'team';
type ManagedResourceType = 'agent' | 'task' | 'custom_tool' | 'skill' | 'widget';
type ReferenceSourceType = 'local_path' | 'zip_url' | 'package';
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

interface PackageResourceManifest {
  workspaceId?: string;
  slug: string;
  taskIdPrefix?: string;
  version?: string;
  displayName?: string;
  companyId?: string;
  companyName?: string;
  remoteAccessAllowedEmailPatterns?: string[];
  organizationId?: string;
  teamId?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  primaryAssistantEmployeeId?: string;
  primaryAssistantName?: string;
  primaryAssistantShortDescription?: string;
  primaryAssistantExamplePhrases?: string[];
  websiteBranding?: Record<string, unknown>;
  runtimeConfig?: Record<string, unknown>;
  resources: {
    toolHints?: WorkspaceToolHint[];
    employeeTeams?: WorkspaceEmployeeTeam[];
    employeeIds?: string[];
    retiredTaskIds?: string[];
    deviceAssignments?: EmployeeDeviceAssignment[];
    agents: Array<Record<string, unknown>>;
    tasks: Array<Record<string, unknown>>;
    customTools: Array<Record<string, unknown>>;
    skills: Array<Record<string, unknown>>;
    workspaceMemories?: Array<{ id: string; content: string }>;
    widgets: AglitWidgetDefinition[];
  };
}

interface LoadedPackageContext {
  packageRoot: string;
  defaultsRoot: string;
  manifest: PackageResourceManifest;
  source: SourceMode;
}

type ManagedResourceSelection = {
  referenceId: string;
  precedence: ResourceReferencePrecedence;
  index: number;
};

type ResourceReferencePrecedence = {
  usesDefaults: boolean;
  totalResourceCount: number;
  sourcePathLength: number;
  lastUpdatedAt: number;
};

function firstDefinedValue<T>(...values: Array<T | undefined>): T | undefined {
  for (const value of values) {
    if (value !== undefined) {
      return value;
    }
  }
  return undefined;
}

function buildReferenceCounts(context: LoadedPackageContext): PackageReferenceRecord['counts'] {
  return {
    agents: context.manifest.resources.agents.length,
    tasks: context.manifest.resources.tasks.length,
    browserProfiles: 0,
    terminalProfiles: 0,
    desktopAppProfiles: 0,
    customTools: context.manifest.resources.customTools.length,
    skills: context.manifest.resources.skills.length,
    widgets: context.manifest.resources.widgets.length,
  };
}

function buildManifestCounts(manifest: PackageResourceManifest): PackageReferenceRecord['counts'] {
  return {
    agents: manifest.resources.agents.length,
    tasks: manifest.resources.tasks.length,
    browserProfiles: 0,
    terminalProfiles: 0,
    desktopAppProfiles: 0,
    customTools: manifest.resources.customTools.length,
    skills: manifest.resources.skills.length,
    widgets: manifest.resources.widgets.length,
  };
}

function buildEffectiveReference(
  reference: PackageReferenceRecord,
  context: LoadedPackageContext
): PackageReferenceRecord {
  const effectiveWorkspaceId =
    resolvePinnedWorkspaceIdFromManifest(context.manifest) || reference.id;
  const remoteAccessAllowedEmailPatterns = normalizeRemoteAccessAllowedEmailPatterns(
    firstDefinedValue(
      context.manifest.remoteAccessAllowedEmailPatterns,
      reference.remoteAccessAllowedEmailPatterns
    ),
    context.manifest.companyId || reference.companyId
  );
  return {
    ...reference,
    id: effectiveWorkspaceId,
    slug: context.manifest.slug,
    taskIdPrefix: context.manifest.taskIdPrefix ?? reference.taskIdPrefix,
    displayName: context.manifest.displayName ?? reference.displayName,
    version: context.manifest.version ?? reference.version,
    companyId: context.manifest.companyId ?? reference.companyId,
    companyName: context.manifest.companyName ?? reference.companyName,
    organizationId: context.manifest.organizationId ?? reference.organizationId,
    organizationName: context.manifest.organizationName ?? reference.organizationName,
    teamId: context.manifest.teamId ?? reference.teamId,
    teamName: context.manifest.teamName ?? reference.teamName,
    companyLogoUrl: context.manifest.companyLogoUrl ?? reference.companyLogoUrl,
    source: context.source,
    counts: buildReferenceCounts(context),
    remoteAccessAllowedEmailPatterns,
    primaryAssistantEmployeeId: firstNonEmptyString(
      scopeReferencePrimaryAssistantEmployeeId(
        effectiveWorkspaceId,
        firstNonEmptyString(
          context.manifest.primaryAssistantEmployeeId,
          reference.primaryAssistantEmployeeId
        )
      ),
      reference.primaryAssistantEmployeeId
    ),
    primaryAssistantName: firstNonEmptyString(
      context.manifest.primaryAssistantName,
      reference.primaryAssistantName
    ),
    primaryAssistantShortDescription: firstNonEmptyString(
      context.manifest.primaryAssistantShortDescription,
      reference.primaryAssistantShortDescription
    ),
    primaryAssistantExamplePhrases:
      Array.isArray(context.manifest.primaryAssistantExamplePhrases) &&
      context.manifest.primaryAssistantExamplePhrases.length > 0
        ? context.manifest.primaryAssistantExamplePhrases
        : Array.isArray(reference.primaryAssistantExamplePhrases)
          ? reference.primaryAssistantExamplePhrases
          : undefined,
    websiteBranding:
      context.manifest.websiteBranding && typeof context.manifest.websiteBranding === 'object'
        ? context.manifest.websiteBranding
        : reference.websiteBranding,
    runtimeConfig: toRecord(context.manifest.runtimeConfig) ?? reference.runtimeConfig,
  };
}

function buildReferencePrecedence(reference: PackageReferenceRecord): ResourceReferencePrecedence {
  const counts = reference.counts;
  const totalResourceCount =
    (counts?.agents ?? 0) +
    (counts?.tasks ?? 0) +
    (counts?.customTools ?? 0) +
    (counts?.skills ?? 0) +
    (counts?.widgets ?? 0);
  const primaryPath =
    reference.defaultsRoot ||
    reference.packageRoot ||
    reference.sourcePath ||
    reference.sourceReference ||
    '';

  return {
    usesDefaults: reference.source === 'defaults',
    totalResourceCount,
    sourcePathLength: primaryPath.length,
    lastUpdatedAt: Date.parse(reference.lastCheckedAt || reference.lastSyncedAt || '') || 0,
  };
}

function compareReferencePrecedence(
  left: ResourceReferencePrecedence,
  right: ResourceReferencePrecedence
): number {
  if (left.usesDefaults !== right.usesDefaults) {
    return left.usesDefaults ? 1 : -1;
  }
  if (left.totalResourceCount !== right.totalResourceCount) {
    return right.totalResourceCount - left.totalResourceCount;
  }
  if (left.sourcePathLength !== right.sourcePathLength) {
    return left.sourcePathLength - right.sourcePathLength;
  }
  return left.lastUpdatedAt - right.lastUpdatedAt;
}

function isPackageManifestExportCandidate(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  const slug = typeof candidate.slug === 'string' ? candidate.slug.trim() : '';
  const companyId = typeof candidate.companyId === 'string' ? candidate.companyId.trim() : '';
  const companyName = typeof candidate.companyName === 'string' ? candidate.companyName.trim() : '';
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

export interface PackageReferenceRecord {
  id: string;
  slug: string;
  taskIdPrefix?: string;
  displayName?: string;
  sourceType: ReferenceSourceType;
  sourcePath?: string;
  sourceReference?: string;
  packageRoot?: string;
  defaultsRoot?: string;
  clonePath?: string;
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
  scopeType?: ManagedScopeType;
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  remoteAccessAllowedEmailPatterns?: string[];
  primaryAssistantEmployeeId?: string;
  primaryAssistantName?: string;
  primaryAssistantShortDescription?: string;
  primaryAssistantExamplePhrases?: string[];
  websiteBranding?: Record<string, unknown>;
  runtimeConfig?: Record<string, unknown>;
  resourceSelection?: ReferenceResourceSelection;
}

export interface ManagedSourceDescriptor {
  workspaceId: string;
  slug: string;
  displayName?: string;
  sourcePath: string;
  scopeType?: ManagedScopeType;
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  remoteAccessAllowedEmailPatterns?: string[];
  deepLink: string;
}

export interface ManagedAgentResource {
  id: string;
  agent: AgentConfig;
  source: ManagedSourceDescriptor;
}

export interface ManagedTaskResource {
  id: string;
  task: Task;
  source: ManagedSourceDescriptor;
}

export interface ManagedCustomToolResource {
  id: string;
  record: Record<string, unknown>;
  source: ManagedSourceDescriptor;
}

export interface ManagedSkillResource {
  id: string;
  skill: Record<string, unknown>;
  source: ManagedSourceDescriptor;
}

export interface ManagedWidgetResource {
  id: string;
  widget: AglitWidgetDefinition & {
    managedSource?: Record<string, unknown>;
    managedSourceUrl?: string;
    readOnly?: boolean;
  };
  source: ManagedSourceDescriptor;
}

export interface ManagedResourceConflict {
  resourceType: ManagedResourceType;
  resourceId: string;
  keptReferenceId: string;
  discardedReferenceId: string;
}

export interface ManagedResourcesSnapshot {
  generatedAt: string;
  references: PackageReferenceRecord[];
  agents: ManagedAgentResource[];
  tasks: ManagedTaskResource[];
  retiredTasks?: Array<{
    id: string;
    source: ManagedSourceDescriptor;
    reason: 'wrong_owner' | 'retired';
  }>;
  customTools: ManagedCustomToolResource[];
  skills: ManagedSkillResource[];
  widgets: ManagedWidgetResource[];
  conflicts: ManagedResourceConflict[];
}

type SnapshotCacheEntry = {
  expiresAt: number;
  snapshot: ManagedResourcesSnapshot;
};

type FailedReferenceCacheEntry = {
  expiresAt: number;
};

type PackageManifestLoadCacheEntry = {
  expiresAt: number;
  result: Promise<{ manifest: PackageResourceManifest; source: SourceMode }>;
};

type BundledPackageReferencesCacheEntry = {
  expiresAt: number;
  result: Promise<PackageReferenceRecord[]>;
};

const snapshotCache = new WeakMap<FileStorageManager, SnapshotCacheEntry>();
const snapshotInFlight = new WeakMap<FileStorageManager, Promise<ManagedResourcesSnapshot>>();
const failedReferenceCache = new WeakMap<
  FileStorageManager,
  Map<string, FailedReferenceCacheEntry>
>();
const packageManifestLoadCache = new Map<string, PackageManifestLoadCacheEntry>();
let bundledPackageReferencesCache: BundledPackageReferencesCacheEntry | null = null;

function withWorkspaceTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string
): Promise<T> {
  let timeout: NodeJS.Timeout | null = null;
  const timeoutPromise = new Promise<T>((_, reject) => {
    timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
    timeout.unref?.();
  });

  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timeout) {
      clearTimeout(timeout);
    }
  });
}

function markPackageReferenceLoadFailed(
  storageManager: FileStorageManager,
  reference: PackageReferenceRecord,
  expectedCache: Map<string, FailedReferenceCacheEntry> | undefined
): void {
  if (failedReferenceCache.get(storageManager) !== expectedCache) return;
  const failedReferenceKey =
    typeof reference.id === 'string' && reference.id.trim().length > 0 ? reference.id.trim() : null;
  if (!failedReferenceKey) {
    return;
  }
  const failedReferences =
    failedReferenceCache.get(storageManager) ?? new Map<string, FailedReferenceCacheEntry>();
  failedReferences.set(failedReferenceKey, {
    expiresAt: Date.now() + FAILED_REFERENCE_RETRY_TTL_MS,
  });
  failedReferenceCache.set(storageManager, failedReferences);
}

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

function normalizeSelectionIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const normalized = value
    .map(entry => (typeof entry === 'string' ? normalizeResourceId(entry, '') : ''))
    .filter(Boolean);
  return Array.from(new Set(normalized)).sort((left, right) => left.localeCompare(right));
}

function firstNonEmptyString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value !== 'string') {
      continue;
    }
    const trimmed = value.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return undefined;
}

function canonicalizeManagedResourceId(raw: string | undefined, fallback: string): string {
  const trimmed = firstNonEmptyString(raw);
  if (!trimmed) {
    return normalizeResourceId(undefined, fallback);
  }
  const legacyScopedMatch = /^ws_[a-z0-9]+-(.+)$/i.exec(trimmed);
  return normalizeResourceId(legacyScopedMatch?.[1] || trimmed, fallback);
}

function scopeReferencePrimaryAssistantEmployeeId(
  workspaceId: string,
  employeeId: string | undefined
): string | undefined {
  const trimmedEmployeeId = firstNonEmptyString(employeeId);
  if (!trimmedEmployeeId) {
    return undefined;
  }
  return buildWorkspaceScopedResourceId(
    workspaceId,
    canonicalizeManagedResourceId(trimmedEmployeeId, 'agent'),
    'agent'
  );
}

function scopeManagedAgentReference(
  workspaceId: string,
  employeeId: string | undefined,
  localEmployeeIds: Set<string>
): string | undefined {
  const canonicalEmployeeId = canonicalizeManagedResourceId(employeeId, 'agent');
  if (!canonicalEmployeeId) {
    return undefined;
  }
  if (!localEmployeeIds.has(canonicalEmployeeId)) {
    return canonicalEmployeeId;
  }
  return buildWorkspaceScopedResourceId(workspaceId, canonicalEmployeeId, 'agent');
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
  return new Set(selection[kind] || []);
}

function buildWorkspaceScopedResourceId(
  _workspaceId: string,
  originalId: string,
  fallback: string
): string {
  return canonicalizeManagedResourceId(originalId, fallback);
}

function toRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map(entry => (typeof entry === 'string' ? entry.trim() : '')).filter(Boolean);
}

function getWorkspaceReferenceIdAliases(value: string | undefined | null): string[] {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) {
    return [];
  }
  const aliases = new Set<string>([trimmed]);
  if (trimmed.startsWith(AGLIT_REFERENCE_ID_PREFIX)) {
    const unprefixed = trimmed.slice(AGLIT_REFERENCE_ID_PREFIX.length).trim();
    if (unprefixed) {
      aliases.add(unprefixed);
    }
  } else {
    aliases.add(`${AGLIT_REFERENCE_ID_PREFIX}${trimmed}`);
  }
  return Array.from(aliases);
}

function referenceIdMatches(requestedAliases: Set<string>, value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  return getWorkspaceReferenceIdAliases(value).some(alias => requestedAliases.has(alias));
}

function referenceIdsOverlap(left: string | undefined, right: string | undefined): boolean {
  const leftAliases = new Set(getWorkspaceReferenceIdAliases(left));
  if (leftAliases.size === 0) {
    return false;
  }
  return referenceIdMatches(leftAliases, right);
}

function parseManagedWorkspaceIdScope(): Set<string> {
  if (process.env.AGLIT_MANAGED_DEVICE !== '1') {
    return new Set();
  }
  const raw = process.env.AGLIT_MANAGED_WORKSPACE_IDS;
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return new Set();
  }
  const aliases = new Set<string>();
  for (const entry of raw.split(',')) {
    for (const alias of getWorkspaceReferenceIdAliases(entry)) {
      aliases.add(alias);
    }
  }
  return aliases;
}

function isReferenceAllowedByManagedWorkspaceScope(reference: PackageReferenceRecord): boolean {
  const scopedWorkspaceIds = parseManagedWorkspaceIdScope();
  if (scopedWorkspaceIds.size === 0) {
    return true;
  }
  return referenceIdMatches(scopedWorkspaceIds, reference.id);
}

function normalizeReferenceIdentityPart(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function buildWorkspaceReferenceIdentityKey(reference: PackageReferenceRecord): string | null {
  const slug = normalizeReferenceIdentityPart(reference.slug);
  if (!slug) {
    return null;
  }

  return [
    slug,
    normalizeReferenceIdentityPart(reference.companyId),
    normalizeReferenceIdentityPart(reference.organizationId),
    normalizeReferenceIdentityPart(reference.teamId),
  ].join('|');
}

function isCodeWorkspaceReference(reference: PackageReferenceRecord): boolean {
  return reference.sourceType === 'local_path' || reference.sourceType === 'package';
}

function parseReferenceRecency(reference: PackageReferenceRecord): number {
  return (
    Date.parse(reference.lastModifiedAt || '') ||
    Date.parse(reference.lastSyncedAt || '') ||
    Date.parse(reference.lastCheckedAt || '') ||
    0
  );
}

function mergeStoredWorkspaceMetadataIntoCodeReference(
  codeReference: PackageReferenceRecord,
  storedReference: PackageReferenceRecord
): PackageReferenceRecord {
  return {
    ...codeReference,
    enabled: storedReference.enabled !== false,
    updatePreference: storedReference.updatePreference ?? codeReference.updatePreference,
    taskIdPrefix: codeReference.taskIdPrefix ?? storedReference.taskIdPrefix,
    lastCheckedAt: storedReference.lastCheckedAt || codeReference.lastCheckedAt,
    lastSyncedAt: storedReference.lastSyncedAt || codeReference.lastSyncedAt,
    lastModifiedAt: storedReference.lastModifiedAt || codeReference.lastModifiedAt,
    remoteAccessAllowedEmailPatterns: firstDefinedValue(
      storedReference.remoteAccessAllowedEmailPatterns,
      codeReference.remoteAccessAllowedEmailPatterns
    ),
    resourceSelection: firstDefinedValue(
      storedReference.resourceSelection,
      codeReference.resourceSelection
    ),
    primaryAssistantEmployeeId: firstNonEmptyString(
      codeReference.primaryAssistantEmployeeId,
      storedReference.primaryAssistantEmployeeId
    ),
    primaryAssistantName: firstNonEmptyString(
      codeReference.primaryAssistantName,
      storedReference.primaryAssistantName
    ),
    primaryAssistantShortDescription: firstNonEmptyString(
      codeReference.primaryAssistantShortDescription,
      storedReference.primaryAssistantShortDescription
    ),
    primaryAssistantExamplePhrases:
      Array.isArray(codeReference.primaryAssistantExamplePhrases) &&
      codeReference.primaryAssistantExamplePhrases.length > 0
        ? codeReference.primaryAssistantExamplePhrases
        : storedReference.primaryAssistantExamplePhrases,
    websiteBranding: codeReference.websiteBranding ?? storedReference.websiteBranding,
    runtimeConfig: codeReference.runtimeConfig ?? storedReference.runtimeConfig,
  };
}

function normalizePathForComparison(value: string): string {
  const resolved = path.resolve(value.trim());
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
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

function buildReferenceScopeKey(reference: PackageReferenceRecord): string {
  return [
    reference.scopeType || '',
    reference.scopeId || '',
    reference.companyId || '',
    reference.organizationId || '',
    reference.teamId || '',
  ].join('|');
}

function buildManagedReferenceDedupKey(
  reference: PackageReferenceRecord,
  context: LoadedPackageContext
): string | null {
  const scopeKey = buildReferenceScopeKey(reference);

  if (reference.sourceType === 'local_path' || reference.sourceType === 'package') {
    return `local:${scopeKey}:${normalizePathForComparison(context.packageRoot)}`;
  }

  const sourceReference = (reference.sourceReference || reference.sourcePath || '').trim();
  if (!sourceReference) {
    return null;
  }

  return `source:${scopeKey}:${reference.sourceType}:${normalizeSourceReferenceForComparison(sourceReference)}`;
}

function resolvePinnedWorkspaceIdFromManifest(
  manifest: Pick<PackageResourceManifest, 'workspaceId' | 'slug' | 'companyId'>
): string | undefined {
  const explicitWorkspaceId =
    typeof manifest.workspaceId === 'string' ? manifest.workspaceId.trim() : '';
  if (explicitWorkspaceId) {
    return explicitWorkspaceId;
  }

  const normalizedSlug =
    typeof manifest.slug === 'string' ? manifest.slug.trim().toLowerCase() : '';
  const normalizedCompanyId =
    typeof manifest.companyId === 'string' ? manifest.companyId.trim().toLowerCase() : '';
  if (!normalizedSlug || !normalizedCompanyId) {
    return undefined;
  }

  return `${createHash('sha256')
    .update(`enterprise-workspace:${normalizedSlug}:${normalizedCompanyId}`)
    .digest('hex')
    .slice(0, 32)}`;
}

function uniqueStrings(values: string[]): string[] {
  return Array.from(new Set(values.filter(Boolean)));
}

function normalizeRemoteAccessAllowedEmailPatterns(value: unknown, _companyId?: string): string[] {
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
}

function deriveScopeFields(reference: PackageReferenceRecord): {
  companyId?: string;
  organizationId?: string;
  teamId?: string;
} {
  const explicitCompany = reference.companyId?.trim() || undefined;
  const explicitOrganization = reference.organizationId?.trim() || undefined;
  const explicitTeam = reference.teamId?.trim() || undefined;
  const scopeId = reference.scopeId?.trim() || undefined;

  if (explicitCompany || explicitOrganization || explicitTeam) {
    return {
      ...(explicitCompany ? { companyId: explicitCompany } : {}),
      ...(explicitOrganization ? { organizationId: explicitOrganization } : {}),
      ...(explicitTeam ? { teamId: explicitTeam } : {}),
    };
  }

  if (!scopeId || !reference.scopeType) {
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

function buildManagedSourceDescriptor(reference: PackageReferenceRecord): ManagedSourceDescriptor {
  const scope = deriveScopeFields(reference);
  const deepLink = `aglit-ai://aglits/${encodeURIComponent(reference.id)}`;
  const remoteAccessAllowedEmailPatterns = normalizeRemoteAccessAllowedEmailPatterns(
    reference.remoteAccessAllowedEmailPatterns,
    scope.companyId
  );

  return {
    workspaceId: reference.id,
    slug: reference.slug,
    displayName: reference.displayName,
    sourcePath: reference.sourcePath || reference.sourceReference || '',
    scopeType: reference.scopeType,
    scopeId: reference.scopeId,
    companyId: scope.companyId,
    organizationId: scope.organizationId,
    teamId: scope.teamId,
    companyName:
      typeof reference.companyName === 'string' && reference.companyName.trim().length > 0
        ? reference.companyName.trim()
        : undefined,
    organizationName:
      typeof reference.organizationName === 'string' && reference.organizationName.trim().length > 0
        ? reference.organizationName.trim()
        : undefined,
    teamName:
      typeof reference.teamName === 'string' && reference.teamName.trim().length > 0
        ? reference.teamName.trim()
        : undefined,
    companyLogoUrl:
      typeof reference.companyLogoUrl === 'string' && reference.companyLogoUrl.trim().length > 0
        ? reference.companyLogoUrl.trim()
        : undefined,
    ...(remoteAccessAllowedEmailPatterns.length > 0 ? { remoteAccessAllowedEmailPatterns } : {}),
    deepLink,
  };
}

export function buildManagedSourceUrl(
  source: ManagedSourceDescriptor,
  resourceType: ManagedResourceType,
  resourceId: string
): string {
  const url = new URL(source.deepLink);
  url.searchParams.set('workspaceId', source.workspaceId);
  url.searchParams.set('slug', source.slug);
  url.searchParams.set('resourceType', resourceType);
  url.searchParams.set('resourceId', resourceId);
  if (source.companyId) {
    url.searchParams.set('companyId', source.companyId);
  }
  if (source.organizationId) {
    url.searchParams.set('organizationId', source.organizationId);
  }
  if (source.teamId) {
    url.searchParams.set('teamId', source.teamId);
  }
  if (source.companyName) {
    url.searchParams.set('companyName', source.companyName);
  }
  if (source.organizationName) {
    url.searchParams.set('organizationName', source.organizationName);
  }
  if (source.teamName) {
    url.searchParams.set('teamName', source.teamName);
  }
  if (source.companyLogoUrl) {
    url.searchParams.set('companyLogoUrl', source.companyLogoUrl);
  }
  return url.toString();
}

function buildManagedSourceMetadata(
  source: ManagedSourceDescriptor,
  resourceType: ManagedResourceType,
  resourceId: string
): Record<string, unknown> {
  return {
    workspaceId: source.workspaceId,
    slug: source.slug,
    displayName: source.displayName,
    resourceType,
    resourceId,
    sourcePath: source.sourcePath,
    deepLink: source.deepLink,
    ...(source.companyId ? { companyId: source.companyId } : {}),
    ...(source.organizationId ? { organizationId: source.organizationId } : {}),
    ...(source.teamId ? { teamId: source.teamId } : {}),
    ...(source.companyName ? { companyName: source.companyName } : {}),
    ...(source.organizationName ? { organizationName: source.organizationName } : {}),
    ...(source.teamName ? { teamName: source.teamName } : {}),
    ...(source.companyLogoUrl ? { companyLogoUrl: source.companyLogoUrl } : {}),
    ...(Array.isArray(source.remoteAccessAllowedEmailPatterns) &&
    source.remoteAccessAllowedEmailPatterns.length > 0
      ? { remoteAccessAllowedEmailPatterns: source.remoteAccessAllowedEmailPatterns }
      : {}),
  };
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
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

function deriveTaskTemplateId(taskRecord: Record<string, unknown>, index: number): string {
  const explicitTaskId =
    typeof taskRecord.id === 'string' && taskRecord.id.trim().length > 0
      ? taskRecord.id.trim()
      : undefined;
  if (explicitTaskId) {
    return normalizeResourceId(explicitTaskId, `task-${index + 1}`);
  }

  const sequence = toRecord(taskRecord.sequence);
  const toolNode = toRecord(sequence?.tool);
  const nodeId =
    typeof toolNode?.id === 'string' && toolNode.id.trim().length > 0 ? toolNode.id : '';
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
      const normalizedTask = deepClone(taskRecord);
      normalizedTask.id = normalizedTaskId;
      if (Object.prototype.hasOwnProperty.call(record, 'installOnManager')) {
        normalizedTask.installOnManager =
          record.installOnManager === undefined ? null : deepClone(record.installOnManager);
      }

      return normalizedTask;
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

function normalizeWorkspaceMemories(rawMemories: unknown): Array<{ id: string; content: string }> {
  if (!Array.isArray(rawMemories)) return [];
  const seen = new Set<string>();
  return rawMemories.flatMap(entry => {
    const record = toRecord(entry);
    const id = typeof record?.id === 'string' ? record.id.trim() : '';
    const content = typeof record?.content === 'string' ? record.content.trim() : '';
    if (!id || !content || id.length > 128 || content.length > 2_048 || seen.has(id)) return [];
    seen.add(id);
    return [{ id, content }];
  });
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

async function loadManifestFromDefaults(defaultsRoot: string): Promise<PackageResourceManifest> {
  const readJson = async (relativePath: string, fallback: unknown) => {
    const absolutePath = path.join(defaultsRoot, relativePath);
    if (!(await pathExists(absolutePath))) {
      return fallback;
    }
    const raw = await fs.readFile(absolutePath, 'utf8');
    return JSON.parse(raw) as unknown;
  };

  const startedAt = Date.now();
  logWorkspaceServiceTrace('loadManifestFromDefaults:start', {
    defaultsRoot,
  });
  const metadata = (await readJson('metadata.json', {})) as Record<string, unknown>;
  const workspaceId =
    typeof metadata.workspaceId === 'string' && metadata.workspaceId.trim().length > 0
      ? metadata.workspaceId.trim()
      : undefined;
  const slug =
    typeof metadata.slug === 'string' && metadata.slug.trim().length > 0
      ? metadata.slug.trim()
      : DEFAULT_PACKAGE_SLUG;
  const taskIdPrefix =
    typeof metadata.taskIdPrefix === 'string' && metadata.taskIdPrefix.trim().length > 0
      ? metadata.taskIdPrefix.trim()
      : undefined;
  const companyId =
    typeof metadata.companyId === 'string' && metadata.companyId.trim().length > 0
      ? metadata.companyId.trim()
      : undefined;
  const companyName =
    typeof metadata.companyName === 'string' && metadata.companyName.trim().length > 0
      ? metadata.companyName.trim()
      : undefined;
  const companyLogoUrl =
    typeof metadata.companyLogoUrl === 'string' && metadata.companyLogoUrl.trim().length > 0
      ? metadata.companyLogoUrl.trim()
      : undefined;
  const primaryAssistantEmployeeId =
    typeof metadata.primaryAssistantEmployeeId === 'string' &&
    metadata.primaryAssistantEmployeeId.trim().length > 0
      ? metadata.primaryAssistantEmployeeId.trim()
      : undefined;
  const primaryAssistantName =
    typeof metadata.primaryAssistantName === 'string' &&
    metadata.primaryAssistantName.trim().length > 0
      ? metadata.primaryAssistantName.trim()
      : undefined;
  const primaryAssistantShortDescription =
    typeof metadata.primaryAssistantShortDescription === 'string' &&
    metadata.primaryAssistantShortDescription.trim().length > 0
      ? metadata.primaryAssistantShortDescription.trim()
      : undefined;
  const primaryAssistantExamplePhrases = toStringArray(metadata.primaryAssistantExamplePhrases);
  const remoteAccessAllowedEmailPatterns = normalizeRemoteAccessAllowedEmailPatterns(
    metadata.remoteAccessAllowedEmailPatterns,
    companyId
  );
  const websiteBranding =
    metadata.websiteBranding && typeof metadata.websiteBranding === 'object'
      ? (metadata.websiteBranding as Record<string, unknown>)
      : undefined;
  const runtimeConfig = toRecord(metadata.runtime) ?? undefined;

  const agents = (await readJson('agents/user-agents.json', [])) as Array<Record<string, unknown>>;
  const tasks = normalizeTasks(await readJson('tasks/tasks.json', []));
  const customTools = (await readJson('tools/custom-tools.json', [])) as Array<
    Record<string, unknown>
  >;
  const skills = normalizeSkills(await readJson('skills/skills.json', []));
  const widgets = normalizeWidgets(await readJson('widgets/widgets.json', []));
  const workspaceMemories = normalizeWorkspaceMemories(metadata.workspaceMemories);

  const manifest = {
    ...(workspaceId ? { workspaceId } : {}),
    slug,
    ...(taskIdPrefix ? { taskIdPrefix } : {}),
    version:
      typeof metadata.version === 'string' && metadata.version.trim().length > 0
        ? metadata.version.trim()
        : undefined,
    displayName:
      typeof metadata.displayName === 'string' && metadata.displayName.trim().length > 0
        ? metadata.displayName.trim()
        : undefined,
    ...(companyId ? { companyId } : {}),
    ...(companyName ? { companyName } : {}),
    ...(companyLogoUrl ? { companyLogoUrl } : {}),
    ...(remoteAccessAllowedEmailPatterns.length > 0 ? { remoteAccessAllowedEmailPatterns } : {}),
    ...(primaryAssistantEmployeeId ? { primaryAssistantEmployeeId } : {}),
    ...(primaryAssistantName ? { primaryAssistantName } : {}),
    ...(primaryAssistantShortDescription ? { primaryAssistantShortDescription } : {}),
    ...(primaryAssistantExamplePhrases.length > 0 ? { primaryAssistantExamplePhrases } : {}),
    ...(websiteBranding ? { websiteBranding } : {}),
    ...(runtimeConfig ? { runtimeConfig } : {}),
    resources: {
      toolHints: Array.isArray(metadata.toolHints)
        ? (metadata.toolHints as WorkspaceToolHint[])
        : [],
      employeeTeams: Array.isArray(metadata.employeeTeams)
        ? (metadata.employeeTeams as WorkspaceEmployeeTeam[])
        : [],
      employeeIds: Array.isArray(metadata.employeeIds) ? (metadata.employeeIds as string[]) : [],
      retiredTaskIds: toStringArray(metadata.retiredTaskIds),
      deviceAssignments: Array.isArray(metadata.deviceAssignments)
        ? (metadata.deviceAssignments as EmployeeDeviceAssignment[])
        : [],
      agents: Array.isArray(agents) ? agents : [],
      tasks,
      customTools: Array.isArray(customTools) ? customTools : [],
      skills,
      workspaceMemories,
      widgets,
    },
  };
  const durationMs = Date.now() - startedAt;
  if (durationMs > 1000) {
    logWorkspaceServiceTrace('loadManifestFromDefaults:slow', {
      defaultsRoot,
      slug: manifest.slug,
      workspaceId: manifest.workspaceId,
      durationMs,
    });
  }
  return manifest;
}

async function listBundledPackageResourceRoots(): Promise<string[]> {
  const startedAt = Date.now();
  const candidates = [
    typeof process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT === 'string'
      ? process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT.trim()
      : '',
    typeof process.resourcesPath === 'string' && process.resourcesPath.trim().length > 0
      ? path.join(process.resourcesPath.trim(), BUNDLED_PACKAGE_RESOURCES_DIR)
      : '',
  ].filter(Boolean);

  const roots: string[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const root = path.resolve(candidate);
    logWorkspaceServiceTrace('listBundledPackageResourceRoots:candidate', {
      candidate,
      root,
    });
    if (seen.has(root) || !(await pathExists(root))) {
      logWorkspaceServiceTrace('listBundledPackageResourceRoots:skip', {
        candidate,
        root,
        seen: seen.has(root),
      });
      continue;
    }
    seen.add(root);
    roots.push(root);
  }
  logWorkspaceServiceTrace('listBundledPackageResourceRoots:done', {
    roots,
    durationMs: Date.now() - startedAt,
  });
  return roots;
}

async function listBundledPackageReferencesUncached(): Promise<PackageReferenceRecord[]> {
  const startedAt = Date.now();
  logWorkspaceServiceTrace('listBundledPackageReferences:uncached:start');
  const roots = await listBundledPackageResourceRoots();
  const references: PackageReferenceRecord[] = [];
  for (const root of roots) {
    const rootStartedAt = Date.now();
    logWorkspaceServiceTrace('listBundledPackageReferences:root:start', { root });
    let entries: string[] = [];
    try {
      const dirents = await fs.readdir(root, { withFileTypes: true });
      entries = dirents.filter(entry => entry.isDirectory()).map(entry => entry.name);
      logWorkspaceServiceTrace('listBundledPackageReferences:root:entries', {
        root,
        entryCount: entries.length,
        durationMs: Date.now() - rootStartedAt,
      });
    } catch {
      logWorkspaceServiceTrace('listBundledPackageReferences:root:readdirFailed', {
        root,
        durationMs: Date.now() - rootStartedAt,
      });
      continue;
    }

    for (const entry of entries) {
      const entryStartedAt = Date.now();
      const defaultsRoot = path.join(root, entry);
      logWorkspaceServiceTrace('listBundledPackageReferences:entry:start', {
        entry,
        defaultsRoot,
      });
      if (!(await pathExists(path.join(defaultsRoot, 'metadata.json')))) {
        logWorkspaceServiceTrace('listBundledPackageReferences:entry:noMetadata', {
          entry,
          defaultsRoot,
          durationMs: Date.now() - entryStartedAt,
        });
        continue;
      }

      try {
        const manifest = await loadManifestFromDefaults(defaultsRoot);
        const workspaceId = resolvePinnedWorkspaceIdFromManifest(manifest);
        if (!workspaceId) {
          continue;
        }
        const counts = buildManifestCounts(manifest);
        const timestamp = new Date(0).toISOString();
        references.push({
          id: workspaceId,
          slug: manifest.slug,
          ...(manifest.taskIdPrefix ? { taskIdPrefix: manifest.taskIdPrefix } : {}),
          ...(manifest.displayName ? { displayName: manifest.displayName } : {}),
          sourceType: 'local_path',
          sourcePath: defaultsRoot,
          packageRoot: defaultsRoot,
          defaultsRoot,
          version: manifest.version,
          source: 'defaults',
          updatePreference: 'manual',
          enabled: true,
          lastCheckedAt: timestamp,
          lastSyncedAt: timestamp,
          contentHash: createHash('sha256')
            .update(JSON.stringify({ workspaceId, slug: manifest.slug, counts }))
            .digest('hex'),
          counts,
          ...(manifest.companyId ? { companyId: manifest.companyId } : {}),
          ...(manifest.companyName ? { companyName: manifest.companyName } : {}),
          ...(manifest.companyLogoUrl ? { companyLogoUrl: manifest.companyLogoUrl } : {}),
          ...(manifest.remoteAccessAllowedEmailPatterns &&
          manifest.remoteAccessAllowedEmailPatterns.length > 0
            ? { remoteAccessAllowedEmailPatterns: manifest.remoteAccessAllowedEmailPatterns }
            : {}),
          ...(manifest.primaryAssistantEmployeeId
            ? { primaryAssistantEmployeeId: manifest.primaryAssistantEmployeeId }
            : {}),
          ...(manifest.primaryAssistantName
            ? { primaryAssistantName: manifest.primaryAssistantName }
            : {}),
          ...(manifest.primaryAssistantShortDescription
            ? { primaryAssistantShortDescription: manifest.primaryAssistantShortDescription }
            : {}),
          ...(manifest.primaryAssistantExamplePhrases &&
          manifest.primaryAssistantExamplePhrases.length > 0
            ? { primaryAssistantExamplePhrases: manifest.primaryAssistantExamplePhrases }
            : {}),
          ...(manifest.websiteBranding ? { websiteBranding: manifest.websiteBranding } : {}),
          ...(manifest.runtimeConfig ? { runtimeConfig: manifest.runtimeConfig } : {}),
        });
        logWorkspaceServiceTrace('listBundledPackageReferences:entry:done', {
          entry,
          defaultsRoot,
          slug: manifest.slug,
          workspaceId,
          durationMs: Date.now() - entryStartedAt,
        });
      } catch (error) {
        console.warn('[WorkspaceService] Failed to load bundled package resource', {
          defaultsRoot,
          error: error instanceof Error ? error.message : error,
        });
        logWorkspaceServiceTrace('listBundledPackageReferences:entry:error', {
          entry,
          defaultsRoot,
          error: error instanceof Error ? error.message : error,
          durationMs: Date.now() - entryStartedAt,
        });
      }
    }
  }

  logWorkspaceServiceTrace('listBundledPackageReferences:done', {
    rootCount: roots.length,
    referenceCount: references.length,
    durationMs: Date.now() - startedAt,
  });
  return references;
}

async function listBundledPackageReferences(): Promise<PackageReferenceRecord[]> {
  const now = Date.now();
  if (bundledPackageReferencesCache && bundledPackageReferencesCache.expiresAt > now) {
    logWorkspaceServiceTrace('listBundledPackageReferences:cacheHit', {
      expiresInMs: bundledPackageReferencesCache.expiresAt - now,
    });
    return (await bundledPackageReferencesCache.result).filter(
      isReferenceAllowedByManagedWorkspaceScope
    );
  }

  logWorkspaceServiceTrace('listBundledPackageReferences:cacheMiss');
  const result = listBundledPackageReferencesUncached().catch(error => {
    if (bundledPackageReferencesCache?.result === result) {
      bundledPackageReferencesCache = null;
    }
    throw error;
  });
  bundledPackageReferencesCache = {
    result,
    expiresAt: now + BUNDLED_PACKAGE_REFERENCES_CACHE_TTL_MS,
  };
  return (await result).filter(isReferenceAllowedByManagedWorkspaceScope);
}

async function loadPackageManifest(
  packageRoot: string,
  defaultsRoot: string
): Promise<{ manifest: PackageResourceManifest; source: SourceMode }> {
  const cacheKey = `${packageRoot}\0${defaultsRoot}`;
  const now = Date.now();
  const cached = packageManifestLoadCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.result;
  }

  const result = loadPackageManifestUncached(packageRoot, defaultsRoot).catch(error => {
    if (packageManifestLoadCache.get(cacheKey)?.result === result) {
      packageManifestLoadCache.delete(cacheKey);
    }
    throw error;
  });
  packageManifestLoadCache.set(cacheKey, {
    result,
    expiresAt: now + PACKAGE_MANIFEST_LOAD_CACHE_TTL_MS,
  });
  return result;
}

async function loadPackageManifestUncached(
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
          ? { ...(rawManifest.resources as Record<string, unknown>) }
          : {};

      const defaultsManifest = await loadManifestFromDefaults(defaultsRoot);
      // Exported resources are reloadable data; transitive ESM imports remain cached
      // even when the manifest entry URL changes. Prefer each available export.
      const exportedFiles = {
        agents: 'agents/user-agents.json',
        tasks: 'tasks/tasks.json',
        customTools: 'tools/custom-tools.json',
        skills: 'skills/skills.json',
        widgets: 'widgets/widgets.json',
      } as const;
      for (const [key, relativePath] of Object.entries(exportedFiles)) {
        if (await pathExists(path.join(defaultsRoot, relativePath))) {
          resources[key] = defaultsManifest.resources[key as keyof typeof exportedFiles];
        }
      }
      const metadataPath = path.join(defaultsRoot, 'metadata.json');
      if (await pathExists(metadataPath)) {
        const metadata = JSON.parse(await fs.readFile(metadataPath, 'utf8'));
        for (const key of [
          'toolHints',
          'employeeTeams',
          'employeeIds',
          'deviceAssignments',
        ] as const) {
          if (Object.prototype.hasOwnProperty.call(metadata, key)) {
            resources[key] = defaultsManifest.resources[key];
          }
        }
      }

      return {
        source: 'manifest',
        manifest: {
          workspaceId:
            typeof rawManifest?.workspaceId === 'string' &&
            rawManifest.workspaceId.trim().length > 0
              ? rawManifest.workspaceId.trim()
              : defaultsManifest.workspaceId,
          slug,
          taskIdPrefix:
            typeof rawManifest?.taskIdPrefix === 'string' &&
            rawManifest.taskIdPrefix.trim().length > 0
              ? rawManifest.taskIdPrefix.trim()
              : defaultsManifest.taskIdPrefix,
          version:
            typeof rawManifest?.version === 'string' && rawManifest.version.trim().length > 0
              ? rawManifest.version.trim()
              : undefined,
          displayName:
            typeof rawManifest?.displayName === 'string' &&
            rawManifest.displayName.trim().length > 0
              ? rawManifest.displayName.trim()
              : defaultsManifest.displayName,
          companyId:
            typeof rawManifest?.companyId === 'string' && rawManifest.companyId.trim().length > 0
              ? rawManifest.companyId.trim()
              : defaultsManifest.companyId,
          companyName:
            typeof rawManifest?.companyName === 'string' &&
            rawManifest.companyName.trim().length > 0
              ? rawManifest.companyName.trim()
              : defaultsManifest.companyName,
          remoteAccessAllowedEmailPatterns: Array.isArray(
            rawManifest?.remoteAccessAllowedEmailPatterns
          )
            ? rawManifest.remoteAccessAllowedEmailPatterns
                .map(entry => (typeof entry === 'string' ? entry.trim() : ''))
                .filter((entry): entry is string => entry.length > 0)
            : defaultsManifest.remoteAccessAllowedEmailPatterns,
          organizationId:
            typeof rawManifest?.organizationId === 'string' &&
            rawManifest.organizationId.trim().length > 0
              ? rawManifest.organizationId.trim()
              : defaultsManifest.organizationId,
          teamId:
            typeof rawManifest?.teamId === 'string' && rawManifest.teamId.trim().length > 0
              ? rawManifest.teamId.trim()
              : defaultsManifest.teamId,
          organizationName:
            typeof rawManifest?.organizationName === 'string' &&
            rawManifest.organizationName.trim().length > 0
              ? rawManifest.organizationName.trim()
              : defaultsManifest.organizationName,
          teamName:
            typeof rawManifest?.teamName === 'string' && rawManifest.teamName.trim().length > 0
              ? rawManifest.teamName.trim()
              : defaultsManifest.teamName,
          companyLogoUrl:
            typeof rawManifest?.companyLogoUrl === 'string' &&
            rawManifest.companyLogoUrl.trim().length > 0
              ? rawManifest.companyLogoUrl.trim()
              : defaultsManifest.companyLogoUrl,
          primaryAssistantEmployeeId:
            typeof rawManifest?.primaryAssistantEmployeeId === 'string' &&
            rawManifest.primaryAssistantEmployeeId.trim().length > 0
              ? rawManifest.primaryAssistantEmployeeId.trim()
              : defaultsManifest.primaryAssistantEmployeeId,
          primaryAssistantName:
            typeof rawManifest?.primaryAssistantName === 'string' &&
            rawManifest.primaryAssistantName.trim().length > 0
              ? rawManifest.primaryAssistantName.trim()
              : defaultsManifest.primaryAssistantName,
          primaryAssistantShortDescription:
            typeof rawManifest?.primaryAssistantShortDescription === 'string' &&
            rawManifest.primaryAssistantShortDescription.trim().length > 0
              ? rawManifest.primaryAssistantShortDescription.trim()
              : defaultsManifest.primaryAssistantShortDescription,
          primaryAssistantExamplePhrases: Array.isArray(rawManifest?.primaryAssistantExamplePhrases)
            ? rawManifest.primaryAssistantExamplePhrases
                .map(entry => (typeof entry === 'string' ? entry.trim() : ''))
                .filter((entry): entry is string => entry.length > 0)
            : defaultsManifest.primaryAssistantExamplePhrases,
          websiteBranding:
            rawManifest?.websiteBranding && typeof rawManifest.websiteBranding === 'object'
              ? (rawManifest.websiteBranding as PackageResourceManifest['websiteBranding'])
              : defaultsManifest.websiteBranding,
          runtimeConfig: toRecord(rawManifest?.runtime) ?? defaultsManifest.runtimeConfig,
          resources: {
            toolHints: Array.isArray(resources.toolHints)
              ? (resources.toolHints as WorkspaceToolHint[])
              : [],
            employeeTeams: Array.isArray(resources.employeeTeams)
              ? (resources.employeeTeams as WorkspaceEmployeeTeam[])
              : [],
            employeeIds: Array.isArray(resources.employeeIds)
              ? (resources.employeeIds as string[])
              : [],
            retiredTaskIds: toStringArray(resources.retiredTaskIds),
            deviceAssignments: Array.isArray(resources.deviceAssignments)
              ? (resources.deviceAssignments as EmployeeDeviceAssignment[])
              : [],
            agents: Array.isArray(resources.agents)
              ? (resources.agents as Array<Record<string, unknown>>)
              : [],
            tasks: normalizeTasks(resources.tasks),
            customTools: Array.isArray(resources.customTools)
              ? (resources.customTools as Array<Record<string, unknown>>)
              : [],
            skills: Array.isArray(resources.skills)
              ? normalizeSkills(resources.skills)
              : defaultsManifest.resources.skills,
            workspaceMemories: normalizeWorkspaceMemories(
              resources.workspaceMemories ?? defaultsManifest.resources.workspaceMemories
            ),
            widgets: Array.isArray(resources.widgets)
              ? normalizeWidgets(resources.widgets)
              : defaultsManifest.resources.widgets,
          },
        },
      };
    } catch (error) {
      console.warn(
        '⚠️ [ManagedAglits] Failed to import package manifest. Falling back to defaults JSON.',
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
    source: 'defaults',
    manifest: await loadManifestFromDefaults(defaultsRoot),
  };
}

async function resolvePackageRootsFromReference(
  reference: PackageReferenceRecord
): Promise<{ packageRoot: string; defaultsRoot: string } | null> {
  const sourceReference =
    typeof reference.sourceReference === 'string' ? reference.sourceReference.trim() : '';
  if (reference.sourceType === 'package' && sourceReference.startsWith('package:')) {
    const packageName = sourceReference.slice('package:'.length).trim();
    if (packageName.length > 0) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const resolvedPackageJson = require.resolve(`${packageName}/package.json`, {
          paths: [process.cwd()],
        });
        const packageRoot = path.dirname(resolvedPackageJson);
        const defaultsRoot = path.join(packageRoot, 'dist', 'defaults');
        if (await pathExists(path.join(defaultsRoot, 'metadata.json'))) {
          return {
            packageRoot,
            defaultsRoot,
          };
        }
      } catch {
        // Ignore package resolution failures and continue to local path candidates.
      }
    }
  }

  const rawPackageRoot =
    (typeof reference.clonePath === 'string' && reference.clonePath.trim()) ||
    (typeof reference.packageRoot === 'string' && reference.packageRoot.trim()) ||
    (typeof reference.sourcePath === 'string' && reference.sourcePath.trim()) ||
    (reference.sourceType === 'local_path' && sourceReference ? sourceReference : '');
  if (!rawPackageRoot) {
    return null;
  }

  const candidatePackageRoot = path.resolve(rawPackageRoot);
  const candidateDefaultsRoot = path.resolve(
    (typeof reference.defaultsRoot === 'string' && reference.defaultsRoot.trim()) ||
      path.join(candidatePackageRoot, 'dist', 'defaults')
  );

  if (await pathExists(path.join(candidateDefaultsRoot, 'metadata.json'))) {
    return {
      packageRoot: candidatePackageRoot,
      defaultsRoot: candidateDefaultsRoot,
    };
  }

  const sourcePath = path.resolve(reference.sourcePath || candidatePackageRoot);
  const sourceDefaults = path.join(sourcePath, 'dist', 'defaults');
  if (await pathExists(path.join(sourceDefaults, 'metadata.json'))) {
    return {
      packageRoot: sourcePath,
      defaultsRoot: sourceDefaults,
    };
  }

  if (
    (await pathExists(path.join(sourcePath, 'metadata.json'))) &&
    (await pathExists(path.join(sourcePath, 'agents', 'user-agents.json')))
  ) {
    const basename = path.basename(sourcePath);
    const parent = path.dirname(sourcePath);
    const parentName = path.basename(parent);
    const inferredPackageRoot =
      basename === 'defaults' && parentName === 'dist' ? path.dirname(parent) : sourcePath;
    return {
      packageRoot: inferredPackageRoot,
      defaultsRoot: sourcePath,
    };
  }

  return null;
}

async function loadPackageContextFromReference(
  storageManager: FileStorageManager,
  reference: PackageReferenceRecord,
  readOnly = false
): Promise<LoadedPackageContext | null> {
  readOnly = readOnly || storageManager.isCapacityReadOnly();
  const failedReferenceKey =
    typeof reference.id === 'string' && reference.id.trim().length > 0 ? reference.id.trim() : null;
  const failedReferences = failedReferenceCache.get(storageManager);
  const cachedFailure =
    failedReferenceKey && failedReferences ? failedReferences.get(failedReferenceKey) : undefined;
  if (cachedFailure && cachedFailure.expiresAt > Date.now()) {
    return null;
  }

  let roots = await resolvePackageRootsFromReference(reference);
  if (!roots && reference.sourceType === 'zip_url' && readOnly) {
    throw new Error('Capacity managed package source is not available locally');
  }
  if (!roots && reference.sourceType === 'zip_url') {
    const session = await getCurrentOAuthSession(storageManager);
    try {
      roots = await resolveRemoteZipPackageRoots({
        userDataPath: storageManager.userDataPath,
        reference,
        publicApiBaseUrl: getPublicApiBaseUrl(),
        accessToken: session.accessToken,
      });
    } catch (error) {
      console.warn('[WorkspaceService] Failed to resolve remote zip package roots', {
        workspaceId: reference.id,
        sourceType: reference.sourceType,
        sourceReference:
          typeof reference.sourceReference === 'string' ? reference.sourceReference : undefined,
        error,
      });
    }
  }
  if (!roots) {
    if (failedReferenceKey) {
      const nextFailedReferences = failedReferences ?? new Map<string, FailedReferenceCacheEntry>();
      nextFailedReferences.set(failedReferenceKey, {
        expiresAt: Date.now() + FAILED_REFERENCE_RETRY_TTL_MS,
      });
      if (failedReferenceCache.get(storageManager) === failedReferences) {
        failedReferenceCache.set(storageManager, nextFailedReferences);
      }
    }
    return null;
  }

  if (failedReferenceKey && failedReferences?.has(failedReferenceKey)) {
    failedReferences.delete(failedReferenceKey);
  }

  const loaded = await loadPackageManifest(roots.packageRoot, roots.defaultsRoot);
  const fallbackVersion = await readVersionFromPackageJson(roots.packageRoot);

  return {
    packageRoot: roots.packageRoot,
    defaultsRoot: roots.defaultsRoot,
    source: loaded.source,
    manifest: {
      ...loaded.manifest,
      version: loaded.manifest.version ?? fallbackVersion,
    },
  };
}

async function getCurrentOAuthSession(
  storageManager: FileStorageManager
): Promise<{ accessToken: string | null }> {
  const sessions = await storageManager.get<{
    userSessions?: Record<
      string,
      {
        session?: { isActive?: boolean };
        tokens?: { accessToken?: string };
      }
    >;
  }>('oauth', 'sessions');

  if (!sessions?.userSessions) {
    return { accessToken: null };
  }

  const activeSession = Object.values(sessions.userSessions).find(
    entry => entry?.session?.isActive
  );
  const accessToken =
    typeof activeSession?.tokens?.accessToken === 'string' &&
    activeSession.tokens.accessToken.trim().length > 0
      ? activeSession.tokens.accessToken.trim()
      : null;
  return { accessToken };
}

function prefixManagedToolReferences(value: unknown, originalToolIds: Set<string>): unknown {
  if (Array.isArray(value)) {
    return value.map(entry => prefixManagedToolReferences(entry, originalToolIds));
  }

  if (!value || typeof value !== 'object') {
    return value;
  }

  const record = value as Record<string, unknown>;
  const next: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(record)) {
    if ((key === 'toolId' || key === 'tool_id') && typeof entry === 'string') {
      const normalized = entry.trim();
      if (originalToolIds.has(normalized)) {
        next[key] = normalized;
      } else {
        next[key] = entry;
      }
      continue;
    }
    next[key] = prefixManagedToolReferences(entry, originalToolIds);
  }
  return next;
}

function toManagedCustomToolRecord(
  rawTool: Record<string, unknown>,
  source: ManagedSourceDescriptor,
  fallbackIndex: number
): ManagedCustomToolResource | null {
  const toolEnvelope = toRecord(rawTool.tool) ?? rawTool;
  const originalIdCandidate =
    typeof toolEnvelope.id === 'string' && toolEnvelope.id.trim().length > 0
      ? toolEnvelope.id.trim()
      : typeof rawTool.id === 'string' && rawTool.id.trim().length > 0
        ? rawTool.id.trim()
        : undefined;

  const originalName =
    typeof toolEnvelope.name === 'string' && toolEnvelope.name.trim().length > 0
      ? toolEnvelope.name.trim()
      : `managed-tool-${fallbackIndex + 1}`;

  const originalId = normalizeResourceId(
    originalIdCandidate ?? originalName,
    `tool-${fallbackIndex + 1}`
  );
  const managedId = originalId;

  const nowIso = new Date().toISOString();
  const metadata = toRecord(toolEnvelope.metadata) ?? {};
  const managedMetadata = buildManagedSourceMetadata(source, 'custom_tool', managedId);
  const sourceUrl = buildManagedSourceUrl(source, 'custom_tool', managedId);
  const categories = uniqueStrings([...toStringArray(toolEnvelope.categories), 'Managed']);

  const normalizedToolEnvelope: Record<string, unknown> = {
    ...deepClone(toolEnvelope),
    id: managedId,
    categories,
    isReadOnly: true,
    metadata: {
      ...metadata,
      managedSource: managedMetadata,
      sourceUrl,
    },
  };

  const createdAt =
    typeof rawTool.createdAt === 'string' && rawTool.createdAt.trim().length > 0
      ? rawTool.createdAt
      : nowIso;
  const updatedAt =
    typeof rawTool.updatedAt === 'string' && rawTool.updatedAt.trim().length > 0
      ? rawTool.updatedAt
      : createdAt;

  const record: Record<string, unknown> = {
    id: managedId,
    tool: normalizedToolEnvelope,
    createdAt,
    updatedAt,
    testCases: Array.isArray(rawTool.testCases) ? deepClone(rawTool.testCases) : [],
    version: typeof rawTool.version === 'number' ? rawTool.version : 0,
    isLatest: rawTool.isLatest !== false,
  };

  return {
    id: managedId,
    record,
    source,
  };
}

function toManagedTaskResource(
  rawTask: Record<string, unknown>,
  source: ManagedSourceDescriptor,
  managedCustomToolIds: Set<string>,
  managedLocalEmployeeIds: Set<string>,
  fallbackIndex: number
): ManagedTaskResource {
  const rawTaskEnvelope = toRecord(rawTask.task) ?? rawTask;
  const originalId = normalizeResourceId(
    typeof rawTask.id === 'string'
      ? rawTask.id
      : typeof rawTaskEnvelope.id === 'string'
        ? rawTaskEnvelope.id
        : undefined,
    `task-${fallbackIndex + 1}`
  );
  const scopedId = buildWorkspaceScopedResourceId(
    source.workspaceId,
    originalId,
    `task-${fallbackIndex + 1}`
  );
  const clonedTask = deepClone(rawTaskEnvelope);
  const taskRecord = toRecord(clonedTask) ?? {};
  delete taskRecord.installOnManager;

  taskRecord.id = scopedId;
  const sourceCreatedAt =
    typeof taskRecord.createdAt === 'string' && taskRecord.createdAt.trim().length > 0
      ? taskRecord.createdAt.trim()
      : MANAGED_SOURCE_DEFAULT_TIMESTAMP;
  taskRecord.createdAt = sourceCreatedAt;
  taskRecord.updatedAt =
    typeof taskRecord.updatedAt === 'string' && taskRecord.updatedAt.trim().length > 0
      ? taskRecord.updatedAt.trim()
      : sourceCreatedAt;
  if (taskRecord.runMode === undefined && rawTask.runMode !== undefined) {
    taskRecord.runMode = deepClone(rawTask.runMode);
  }
  taskRecord.categories = uniqueStrings([...toStringArray(taskRecord.categories), 'Managed']);
  taskRecord.sequence = prefixManagedToolReferences(taskRecord.sequence, managedCustomToolIds);
  canonicalizeTaskAgentReferences(taskRecord, source.workspaceId, managedLocalEmployeeIds);

  const sourceUrl = buildManagedSourceUrl(source, 'task', scopedId);
  (taskRecord as Record<string, unknown>).managedSource = buildManagedSourceMetadata(
    source,
    'task',
    scopedId
  );
  (taskRecord as Record<string, unknown>).managedSourceUrl = sourceUrl;
  const normalizedStatus =
    typeof taskRecord.status === 'string' ? taskRecord.status.trim().toLowerCase() : '';
  const systemTaskKey =
    typeof taskRecord.systemTaskKey === 'string' ? taskRecord.systemTaskKey.trim() : '';
  const isDefaultActiveManagedSystemTask =
    taskRecord.isSystemTask === true && systemTaskKey.startsWith('enterprise-agent-email-trigger:');
  if (
    (source.scopeType ||
      source.scopeId ||
      source.companyId ||
      source.organizationId ||
      source.teamId) &&
    normalizedStatus === 'active' &&
    !isDefaultActiveManagedSystemTask
  ) {
    // Security default for scoped package imports: require explicit user enablement.
    (taskRecord as Record<string, unknown>).status = 'draft' as TaskStatus;
  } else if (
    normalizedStatus !== 'active' &&
    normalizedStatus !== 'draft' &&
    normalizedStatus !== 'paused'
  ) {
    (taskRecord as Record<string, unknown>).status = 'draft' as TaskStatus;
  }

  return {
    id: scopedId,
    task: taskRecord as unknown as Task,
    source,
  };
}

function canonicalizeTaskAgentReferences(
  value: unknown,
  workspaceId: string,
  localEmployeeIds: Set<string>
): unknown {
  if (Array.isArray(value)) {
    for (const entry of value) {
      canonicalizeTaskAgentReferences(entry, workspaceId, localEmployeeIds);
    }
    return value;
  }

  if (!value || typeof value !== 'object') {
    return value;
  }

  const record = value as Record<string, unknown>;
  for (const [key, entry] of Object.entries(record)) {
    if ((key === 'employee_id' || key === 'employeeId') && typeof entry === 'string') {
      record[key] = scopeManagedAgentReference(workspaceId, entry, localEmployeeIds);
      continue;
    }
    canonicalizeTaskAgentReferences(entry, workspaceId, localEmployeeIds);
  }

  return value;
}

function toManagedSkillResource(
  rawSkill: Record<string, unknown>,
  source: ManagedSourceDescriptor,
  fallbackIndex: number,
  workspaceEmployeeIds: ReadonlySet<string>
): ManagedSkillResource {
  const originalId = normalizeResourceId(
    typeof rawSkill.id === 'string' ? rawSkill.id : undefined,
    `skill-${fallbackIndex + 1}`
  );
  const scopedId = buildWorkspaceScopedResourceId(
    source.workspaceId,
    originalId,
    `skill-${fallbackIndex + 1}`
  );
  const clonedSkill = deepClone(rawSkill);
  const skillRecord = toRecord(clonedSkill) ?? {};
  const sourceUrl = buildManagedSourceUrl(source, 'skill', scopedId);

  const tags = uniqueStrings([...toStringArray(skillRecord.tags), 'managed', 'aglit', 'skill']);
  // Skills without an explicit assignment belong to every agent in this workspace.
  const employeeIds = uniqueStrings(
    Array.isArray(skillRecord.employeeIds)
      ? toStringArray(skillRecord.employeeIds)
      : [...workspaceEmployeeIds]
  );
  if (!employeeIds.includes('root-agent')) {
    employeeIds.unshift('root-agent');
  }

  const normalizedKind =
    typeof skillRecord.kind === 'string' &&
    ['website', 'app', 'general'].includes(skillRecord.kind.trim().toLowerCase())
      ? skillRecord.kind.trim().toLowerCase()
      : 'general';
  const nowIso = new Date().toISOString();

  skillRecord.id = scopedId;
  skillRecord.kind = normalizedKind;
  skillRecord.tags = tags;
  skillRecord.employeeIds = employeeIds;
  skillRecord.createdAt =
    typeof skillRecord.createdAt === 'string' && skillRecord.createdAt.trim().length > 0
      ? skillRecord.createdAt
      : nowIso;
  skillRecord.updatedAt =
    typeof skillRecord.updatedAt === 'string' && skillRecord.updatedAt.trim().length > 0
      ? skillRecord.updatedAt
      : skillRecord.createdAt;
  skillRecord.readOnly = true;
  skillRecord.managedSource = buildManagedSourceMetadata(source, 'skill', scopedId);
  skillRecord.managedSourceUrl = sourceUrl;

  return {
    id: scopedId,
    skill: skillRecord,
    source,
  };
}

function toManagedWidgetResource(
  rawWidget: AglitWidgetDefinition,
  source: ManagedSourceDescriptor,
  fallbackIndex: number
): ManagedWidgetResource | null {
  const originalId = normalizeResourceId(rawWidget.id, `widget-${fallbackIndex + 1}`);
  const scopedId = buildWorkspaceScopedResourceId(
    source.workspaceId,
    originalId,
    `widget-${fallbackIndex + 1}`
  );
  const sourceUrl = buildManagedSourceUrl(source, 'widget', scopedId);
  const metadata = buildManagedSourceMetadata(source, 'widget', scopedId);

  const widget: ManagedWidgetResource['widget'] = {
    ...deepClone(rawWidget),
    id: scopedId,
    readOnly: true,
    managedSource: metadata,
    managedSourceUrl: sourceUrl,
  };

  if (!widget.primitive || !widget.dataFilePath) {
    return null;
  }

  return {
    id: scopedId,
    widget,
    source,
  };
}

function toManagedAgentResource(
  rawAgent: Record<string, unknown>,
  source: ManagedSourceDescriptor,
  managedCustomToolIds: Set<string>,
  fallbackIndex: number,
  deviceAssignments: readonly EmployeeDeviceAssignment[] = [],
  workspaceMemories: readonly { id: string; content: string }[] = []
): ManagedAgentResource {
  const originalId = normalizeResourceId(
    typeof rawAgent.id === 'string' ? rawAgent.id : undefined,
    `agent-${fallbackIndex + 1}`
  );
  const clonedAgent = deepClone(rawAgent);
  clonedAgent.systemPrompt = withManagerRolePrompt(
    clonedAgent.systemPrompt,
    originalId,
    deviceAssignments
  );
  if (workspaceMemories.length > 0) {
    const shared = workspaceMemories.map(memory => `- ${memory.content}`).join('\n');
    const promptField = 'systemPrompt';
    const current = typeof clonedAgent[promptField] === 'string' ? clonedAgent[promptField] : '';
    clonedAgent[promptField] = [current, `Workspace memories (shared, code-owned):\n${shared}`]
      .filter(Boolean)
      .join('\n\n');
    clonedAgent.workspaceMemories = deepClone(workspaceMemories);
  }

  const toolIds = toStringArray(clonedAgent.toolIds);

  const toolContext = toRecord(clonedAgent.toolIdToAgentSpecificToolContext) ?? {};
  const remappedContext: Record<string, unknown> = {};
  for (const [toolId, value] of Object.entries(toolContext)) {
    const mappedToolId = toolId;
    remappedContext[mappedToolId] = prefixManagedToolReferences(value, managedCustomToolIds);
  }

  const scopedId = buildWorkspaceScopedResourceId(
    source.workspaceId,
    originalId,
    `agent-${fallbackIndex + 1}`
  );
  const sourceUrl = buildManagedSourceUrl(source, 'agent', scopedId);
  const importSource = {
    employeeId: originalId,
    externalEmployeeId: originalId,
    importedAt: new Date().toISOString(),
    sourceUrl,
  };

  clonedAgent.id = scopedId;
  clonedAgent.toolIds = toolIds;
  clonedAgent.toolIdToAgentSpecificToolContext = remappedContext;
  clonedAgent.categories = uniqueStrings([...toStringArray(clonedAgent.categories), 'Managed']);
  clonedAgent.tags = uniqueStrings([...toStringArray(clonedAgent.tags), 'managed', 'aglit']);
  clonedAgent.importSource = importSource;
  clonedAgent.managedSource = buildManagedSourceMetadata(source, 'agent', scopedId);

  return {
    id: scopedId,
    agent: clonedAgent as unknown as AgentConfig,
    source,
  };
}

export async function listPackageReferences(
  storageManager: FileStorageManager
): Promise<PackageReferenceRecord[]> {
  // Read one consistent prefix snapshot. Per-key reads flood the shared SQLite worker
  // during workspace hydration and delay auth, tools, and desktop input behind them.
  const entries = await storageManager.entries<PackageReferenceRecord>(
    PACKAGE_TRACKING_DATABASE,
    REFERENCE_KEY_PREFIX
  );
  const records = entries.map(([, record]) => record);
  const storedRecords = records.filter((record): record is PackageReferenceRecord => !!record);
  const bundledReferences = await listBundledPackageReferences();
  const bundledByIdentity = new Map<string, PackageReferenceRecord>();
  for (const bundled of bundledReferences) {
    const identityKey = buildWorkspaceReferenceIdentityKey(bundled);
    if (identityKey) {
      bundledByIdentity.set(identityKey, bundled);
    }
  }

  const disabledStoredRecords = storedRecords.filter(record => record.enabled === false);
  const isDisabledByStoredRecord = (reference: PackageReferenceRecord): boolean => {
    const identityKey = buildWorkspaceReferenceIdentityKey(reference);
    return disabledStoredRecords.some(disabled => {
      if (referenceIdsOverlap(disabled.id, reference.id)) {
        return true;
      }
      return Boolean(identityKey && identityKey === buildWorkspaceReferenceIdentityKey(disabled));
    });
  };

  const mergedById = new Map<string, PackageReferenceRecord>();
  const mergedCodeIds = new Set<string>();

  for (const stored of storedRecords) {
    if (stored.enabled === false || !stored.id) {
      continue;
    }

    const identityKey = buildWorkspaceReferenceIdentityKey(stored);
    const bundled =
      bundledReferences.find(candidate => referenceIdsOverlap(stored.id, candidate.id)) ||
      (identityKey ? bundledByIdentity.get(identityKey) : undefined);

    if (bundled) {
      if (isDisabledByStoredRecord(bundled)) {
        continue;
      }
      const existing = mergedById.get(bundled.id);
      const base = existing && isCodeWorkspaceReference(existing) ? existing : bundled;
      mergedById.set(bundled.id, mergeStoredWorkspaceMetadataIntoCodeReference(base, stored));
      mergedCodeIds.add(bundled.id);
      continue;
    }

    // Historical catalogue imports are no longer executable resource sources.
    // Stored metadata may still refine an existing code-owned package above.
  }

  for (const bundled of bundledReferences) {
    if (!bundled.id || mergedCodeIds.has(bundled.id) || isDisabledByStoredRecord(bundled)) {
      continue;
    }
    mergedById.set(bundled.id, bundled);
  }

  // Stored imports must obey the same managed assignment as bundled packages.
  // Otherwise every agent/task read can hydrate unrelated historical workspaces.
  return Array.from(mergedById.values())
    .filter(isReferenceAllowedByManagedWorkspaceScope)
    .sort((a, b) => parseReferenceRecency(b) - parseReferenceRecency(a));
}

/**
 * Resolve one code-backed workspace agent without constructing every managed resource.
 * Native provider sessions use this path after a process rotation so agent availability never
 * depends on the UI having selected/imported the workspace first.
 */
export async function getManagedWorkspaceAgent(
  storageManager: FileStorageManager,
  workspaceId: string,
  employeeId: string
): Promise<AgentConfig | null> {
  const requestedWorkspaceAliases = new Set(getWorkspaceReferenceIdAliases(workspaceId));
  const requestedEmployeeId = employeeId.trim();
  if (requestedWorkspaceAliases.size === 0 || !requestedEmployeeId) {
    return null;
  }

  const references = await listPackageReferences(storageManager);
  const reference = references.find(candidate =>
    referenceIdMatches(requestedWorkspaceAliases, candidate.id)
  );
  if (!reference) {
    return null;
  }
  const context = await loadPackageContextFromReference(storageManager, reference);
  if (!context) {
    return null;
  }
  const effectiveReference = buildEffectiveReference(reference, context);
  const source = buildManagedSourceDescriptor(effectiveReference);
  const selection = normalizeReferenceResourceSelection(effectiveReference.resourceSelection);
  const selectedAgents = getSelectionSet(selection, 'agents');
  const managedCustomToolIds = new Set(
    context.manifest.resources.customTools
      .map((rawTool, index) => toManagedCustomToolRecord(rawTool, source, index)?.id)
      .filter((id): id is string => Boolean(id))
  );

  for (let index = 0; index < context.manifest.resources.agents.length; index += 1) {
    const managedAgent = toManagedAgentResource(
      context.manifest.resources.agents[index],
      source,
      managedCustomToolIds,
      index,
      context.manifest.resources.deviceAssignments,
      context.manifest.resources.workspaceMemories
    );
    if (selectedAgents && !selectedAgents.has(managedAgent.id)) {
      continue;
    }
    if (managedAgent.id === requestedEmployeeId) {
      return managedAgent.agent;
    }
  }
  return null;
}

async function resolveEffectiveWorkspaceReference(
  storageManager: FileStorageManager,
  workspaceId: string
): Promise<{
  storedReference: PackageReferenceRecord;
  effectiveReference: PackageReferenceRecord;
} | null> {
  const trimmedWorkspaceId = workspaceId.trim();
  if (!trimmedWorkspaceId) {
    return null;
  }
  const requestedAliases = new Set(getWorkspaceReferenceIdAliases(trimmedWorkspaceId));

  const references = await listPackageReferences(storageManager);
  for (const reference of references) {
    let context: LoadedPackageContext | null = null;
    const failureCache = failedReferenceCache.get(storageManager);
    try {
      context = await withWorkspaceTimeout(
        loadPackageContextFromReference(storageManager, reference),
        PACKAGE_CONTEXT_LOAD_TIMEOUT_MS,
        `Timed out loading workspace package reference ${reference.id} after ${PACKAGE_CONTEXT_LOAD_TIMEOUT_MS}ms.`
      );
    } catch (error) {
      markPackageReferenceLoadFailed(storageManager, reference, failureCache);
      console.warn('[WorkspaceService] Skipping workspace package reference after load failure', {
        workspaceId: reference.id,
        sourceType: reference.sourceType,
        sourceReference:
          typeof reference.sourceReference === 'string' ? reference.sourceReference : undefined,
        error: error instanceof Error ? error.message : error,
      });
    }
    if (!context) {
      continue;
    }
    const effectiveReference = buildEffectiveReference(reference, context);
    if (
      !referenceIdMatches(requestedAliases, effectiveReference.id) &&
      !referenceIdMatches(requestedAliases, reference.id)
    ) {
      continue;
    }
    return {
      storedReference: reference,
      effectiveReference,
    };
  }

  return null;
}

export async function resolveManagedWorkspacePrimaryEmployeeId(
  storageManager: FileStorageManager,
  workspaceId: string
): Promise<string | null> {
  const trimmedWorkspaceId = workspaceId.trim();
  if (!trimmedWorkspaceId) {
    return null;
  }
  const requestedAliases = getWorkspaceReferenceIdAliases(trimmedWorkspaceId);

  type PackageTrackingWorkspaceRecord = {
    enabled?: unknown;
    primaryAssistantEmployeeId?: unknown;
    defaultsRoot?: unknown;
    sourcePath?: unknown;
  };
  let record: PackageTrackingWorkspaceRecord | null = null;
  for (const candidateId of requestedAliases) {
    record = await storageManager.get<PackageTrackingWorkspaceRecord>(
      PACKAGE_TRACKING_DATABASE,
      `${REFERENCE_KEY_PREFIX}${candidateId}`
    );
    if (record) {
      break;
    }
  }
  if (record && record.enabled === false) {
    return null;
  }

  const storedPrimaryAssistantEmployeeId =
    typeof record?.primaryAssistantEmployeeId === 'string' &&
    record.primaryAssistantEmployeeId.trim().length > 0
      ? record.primaryAssistantEmployeeId.trim()
      : null;
  const resolvedReference = await resolveEffectiveWorkspaceReference(
    storageManager,
    trimmedWorkspaceId
  );
  const effectiveWorkspaceId = resolvedReference?.effectiveReference.id ?? trimmedWorkspaceId;
  const effectivePrimaryAssistantEmployeeId =
    typeof resolvedReference?.effectiveReference.primaryAssistantEmployeeId === 'string' &&
    resolvedReference.effectiveReference.primaryAssistantEmployeeId.trim().length > 0
      ? resolvedReference.effectiveReference.primaryAssistantEmployeeId.trim()
      : null;

  try {
    const snapshot = await getManagedResourcesSnapshot(storageManager);
    const workspaceAgents = snapshot.agents.filter(
      entry => entry.source.workspaceId === effectiveWorkspaceId
    );
    const workspaceAliases = new Set(getWorkspaceReferenceIdAliases(effectiveWorkspaceId));
    const snapshotReference = snapshot.references.find(entry =>
      referenceIdMatches(workspaceAliases, entry.id)
    );
    const snapshotPrimaryAssistantEmployeeId =
      typeof snapshotReference?.primaryAssistantEmployeeId === 'string' &&
      snapshotReference.primaryAssistantEmployeeId.trim().length > 0
        ? snapshotReference.primaryAssistantEmployeeId.trim()
        : null;

    const matchManagedEmployeeId = (candidate: string | null): string | null => {
      if (!candidate) {
        return null;
      }
      const trimmedCandidate = candidate.trim();
      if (!trimmedCandidate) {
        return null;
      }
      return workspaceAgents.find(entry => entry.id === trimmedCandidate)?.id ?? null;
    };

    if (workspaceAgents.length === 0) {
      return (
        effectivePrimaryAssistantEmployeeId ||
        storedPrimaryAssistantEmployeeId ||
        snapshotPrimaryAssistantEmployeeId ||
        null
      );
    }

    return (
      matchManagedEmployeeId(effectivePrimaryAssistantEmployeeId) ||
      matchManagedEmployeeId(storedPrimaryAssistantEmployeeId) ||
      matchManagedEmployeeId(snapshotPrimaryAssistantEmployeeId) ||
      workspaceAgents[0]?.id ||
      effectivePrimaryAssistantEmployeeId ||
      storedPrimaryAssistantEmployeeId ||
      snapshotPrimaryAssistantEmployeeId ||
      null
    );
  } catch {
    return effectivePrimaryAssistantEmployeeId || storedPrimaryAssistantEmployeeId || null;
  }
}

export async function getManagedResourcesSnapshot(
  storageManager: FileStorageManager,
  options?: { bustCache?: boolean; readOnly?: boolean }
): Promise<ManagedResourcesSnapshot> {
  if (options?.readOnly) storageManager = storageManager.getCapacityReadView();
  const active = snapshotInFlight.get(storageManager);
  if (!options?.bustCache && active) {
    return active;
  }
  const computation = computeManagedResourcesSnapshot(storageManager, options);
  snapshotInFlight.set(storageManager, computation);
  try {
    const snapshot = await computation;
    // A refresh can supersede this read while package files are still loading.
    // Only the current computation may publish; its callers also receive fresh data.
    if (snapshotInFlight.get(storageManager) !== computation) {
      // The superseding computation already satisfies this forced refresh. Retrying
      // with bustCache again makes concurrent refreshes repeatedly supersede each
      // other, starving task/auth reads and continuously probing package files.
      return getManagedResourcesSnapshot(storageManager, { ...options, bustCache: false });
    }
    if (snapshotCache.get(storageManager)?.snapshot !== snapshot) {
      snapshotCache.set(storageManager, {
        snapshot,
        expiresAt: Date.now() + SNAPSHOT_CACHE_TTL_MS,
      });
    }
    return snapshot;
  } finally {
    if (snapshotInFlight.get(storageManager) === computation) {
      snapshotInFlight.delete(storageManager);
    }
  }
}

async function computeManagedResourcesSnapshot(
  storageManager: FileStorageManager,
  options?: { bustCache?: boolean; readOnly?: boolean }
): Promise<ManagedResourcesSnapshot> {
  const now = Date.now();
  const cached = snapshotCache.get(storageManager);
  // Refresh expired code-owned resources. getManagedResourcesSnapshot coalesces concurrent
  // callers, so refreshing does not require serving stale agent settings indefinitely.
  if (!options?.bustCache && cached && cached.expiresAt > now) {
    return cached.snapshot;
  }

  const references = await listPackageReferences(storageManager);

  const agents: ManagedAgentResource[] = [];
  const tasks: ManagedTaskResource[] = [];
  const retiredTasks: NonNullable<ManagedResourcesSnapshot['retiredTasks']> = [];
  const customTools: ManagedCustomToolResource[] = [];
  const skills: ManagedSkillResource[] = [];
  const widgets: ManagedWidgetResource[] = [];
  const conflicts: ManagedResourceConflict[] = [];
  const effectiveReferences: PackageReferenceRecord[] = [];
  const seenReferenceOrigins = new Map<string, string>();

  const seenEmployeeIds = new Map<string, ManagedResourceSelection>();
  const seenTaskIds = new Map<string, ManagedResourceSelection>();
  const seenCustomToolIds = new Map<string, ManagedResourceSelection>();
  const seenSkillIds = new Map<string, ManagedResourceSelection>();
  const seenWidgetIds = new Map<string, ManagedResourceSelection>();

  for (const reference of references) {
    const context = await loadPackageContextFromReference(storageManager, reference, options?.readOnly);
    if (!context) {
      continue;
    }
    const effectiveReference = buildEffectiveReference(reference, context);
    const source = buildManagedSourceDescriptor(effectiveReference);

    const referenceDedupKey = buildManagedReferenceDedupKey(effectiveReference, context);
    if (referenceDedupKey) {
      const existing = seenReferenceOrigins.get(referenceDedupKey);
      if (existing) {
        // Keep the newest reference (already first due listPackageReferences sorting).
        continue;
      }
      seenReferenceOrigins.set(referenceDedupKey, effectiveReference.id);
    }
    effectiveReferences.push(effectiveReference);
    const referencePrecedence = buildReferencePrecedence(effectiveReference);

    const selection = normalizeReferenceResourceSelection(effectiveReference.resourceSelection);
    const selectedAgents = getSelectionSet(selection, 'agents');
    const selectedTasks = getSelectionSet(selection, 'tasks');
    const selectedCustomTools = getSelectionSet(selection, 'customTools');
    const selectedSkills = getSelectionSet(selection, 'skills');
    const selectedWidgets = getSelectionSet(selection, 'widgets');

    const managedCustomToolOriginalIds = new Set<string>();
    const referenceCustomTools: ManagedCustomToolResource[] = [];
    context.manifest.resources.customTools.forEach((rawTool, index) => {
      const managedTool = toManagedCustomToolRecord(rawTool, source, index);
      if (!managedTool) {
        return;
      }
      if (selectedCustomTools && !selectedCustomTools.has(managedTool.id)) {
        return;
      }
      managedCustomToolOriginalIds.add(managedTool.id);
      referenceCustomTools.push(managedTool);
    });

    const managedLocalEmployeeIds = new Set<string>();
    context.manifest.resources.agents.forEach(rawAgent => {
      const originalEmployeeId = normalizeResourceId(
        typeof rawAgent.id === 'string' ? rawAgent.id : undefined,
        'agent'
      );
      if (originalEmployeeId) {
        managedLocalEmployeeIds.add(originalEmployeeId);
      }
    });

    context.manifest.resources.agents.forEach((rawAgent, index) => {
      const managedAgent = toManagedAgentResource(
        rawAgent,
        source,
        managedCustomToolOriginalIds,
        index,
        context.manifest.resources.deviceAssignments,
        context.manifest.resources.workspaceMemories
      );
      if (selectedAgents && !selectedAgents.has(managedAgent.id)) {
        return;
      }
      const existing = seenEmployeeIds.get(managedAgent.id);
      if (existing) {
        const comparison = compareReferencePrecedence(referencePrecedence, existing.precedence);
        if (comparison > 0) {
          agents[existing.index] = managedAgent;
          seenEmployeeIds.set(managedAgent.id, {
            referenceId: source.workspaceId,
            precedence: referencePrecedence,
            index: existing.index,
          });
          conflicts.push({
            resourceType: 'agent',
            resourceId: managedAgent.id,
            keptReferenceId: source.workspaceId,
            discardedReferenceId: existing.referenceId,
          });
          return;
        }
        conflicts.push({
          resourceType: 'agent',
          resourceId: managedAgent.id,
          keptReferenceId: existing.referenceId,
          discardedReferenceId: source.workspaceId,
        });
        return;
      }
      seenEmployeeIds.set(managedAgent.id, {
        referenceId: source.workspaceId,
        precedence: referencePrecedence,
        index: agents.length,
      });
      agents.push(managedAgent);
    });

    for (const id of context.manifest.resources.retiredTaskIds ?? []) {
      retiredTasks.push({ id, source, reason: 'retired' });
    }
    context.manifest.resources.tasks.forEach((rawTask, index) => {
      if (
        !shouldInstallManagerTask({
          task: rawTask,
          localDeviceId: process.env.AGLIT_MANAGED_DEVICE_ID,
          teams: context.manifest.resources.employeeTeams ?? [],
          assignments: context.manifest.resources.deviceAssignments ?? [],
          selectedAgents,
        })
      ) {
        const id = typeof rawTask.id === 'string' ? rawTask.id.trim() : '';
        if (id) retiredTasks.push({ id, source, reason: 'wrong_owner' });
        return;
      }
      const managedTask = toManagedTaskResource(
        rawTask,
        source,
        managedCustomToolOriginalIds,
        managedLocalEmployeeIds,
        index
      );
      if (selectedTasks && !selectedTasks.has(managedTask.id)) {
        return;
      }
      const existing = seenTaskIds.get(managedTask.id);
      if (existing) {
        const comparison = compareReferencePrecedence(referencePrecedence, existing.precedence);
        if (comparison > 0) {
          tasks[existing.index] = managedTask;
          seenTaskIds.set(managedTask.id, {
            referenceId: source.workspaceId,
            precedence: referencePrecedence,
            index: existing.index,
          });
          conflicts.push({
            resourceType: 'task',
            resourceId: managedTask.id,
            keptReferenceId: source.workspaceId,
            discardedReferenceId: existing.referenceId,
          });
          return;
        }
        conflicts.push({
          resourceType: 'task',
          resourceId: managedTask.id,
          keptReferenceId: existing.referenceId,
          discardedReferenceId: source.workspaceId,
        });
        return;
      }
      seenTaskIds.set(managedTask.id, {
        referenceId: source.workspaceId,
        precedence: referencePrecedence,
        index: tasks.length,
      });
      tasks.push(managedTask);
    });

    referenceCustomTools.forEach(managedTool => {
      const existing = seenCustomToolIds.get(managedTool.id);
      if (existing) {
        const comparison = compareReferencePrecedence(referencePrecedence, existing.precedence);
        if (comparison > 0) {
          customTools[existing.index] = managedTool;
          seenCustomToolIds.set(managedTool.id, {
            referenceId: source.workspaceId,
            precedence: referencePrecedence,
            index: existing.index,
          });
          conflicts.push({
            resourceType: 'custom_tool',
            resourceId: managedTool.id,
            keptReferenceId: source.workspaceId,
            discardedReferenceId: existing.referenceId,
          });
          return;
        }
        conflicts.push({
          resourceType: 'custom_tool',
          resourceId: managedTool.id,
          keptReferenceId: existing.referenceId,
          discardedReferenceId: source.workspaceId,
        });
        return;
      }
      seenCustomToolIds.set(managedTool.id, {
        referenceId: source.workspaceId,
        precedence: referencePrecedence,
        index: customTools.length,
      });
      customTools.push(managedTool);
    });

    context.manifest.resources.skills.forEach((rawSkill, index) => {
      const managedSkill = toManagedSkillResource(rawSkill, source, index, managedLocalEmployeeIds);
      if (selectedSkills && !selectedSkills.has(managedSkill.id)) {
        return;
      }
      const existing = seenSkillIds.get(managedSkill.id);
      if (existing) {
        const comparison = compareReferencePrecedence(referencePrecedence, existing.precedence);
        if (comparison > 0) {
          skills[existing.index] = managedSkill;
          seenSkillIds.set(managedSkill.id, {
            referenceId: source.workspaceId,
            precedence: referencePrecedence,
            index: existing.index,
          });
          conflicts.push({
            resourceType: 'skill',
            resourceId: managedSkill.id,
            keptReferenceId: source.workspaceId,
            discardedReferenceId: existing.referenceId,
          });
          return;
        }
        conflicts.push({
          resourceType: 'skill',
          resourceId: managedSkill.id,
          keptReferenceId: existing.referenceId,
          discardedReferenceId: source.workspaceId,
        });
        return;
      }
      seenSkillIds.set(managedSkill.id, {
        referenceId: source.workspaceId,
        precedence: referencePrecedence,
        index: skills.length,
      });
      skills.push(managedSkill);
    });

    context.manifest.resources.widgets.forEach((rawWidget, index) => {
      const managedWidget = toManagedWidgetResource(rawWidget, source, index);
      if (!managedWidget) {
        return;
      }
      if (selectedWidgets && !selectedWidgets.has(managedWidget.id)) {
        return;
      }
      const existing = seenWidgetIds.get(managedWidget.id);
      if (existing) {
        const comparison = compareReferencePrecedence(referencePrecedence, existing.precedence);
        if (comparison > 0) {
          widgets[existing.index] = managedWidget;
          seenWidgetIds.set(managedWidget.id, {
            referenceId: source.workspaceId,
            precedence: referencePrecedence,
            index: existing.index,
          });
          conflicts.push({
            resourceType: 'widget',
            resourceId: managedWidget.id,
            keptReferenceId: source.workspaceId,
            discardedReferenceId: existing.referenceId,
          });
          return;
        }
        conflicts.push({
          resourceType: 'widget',
          resourceId: managedWidget.id,
          keptReferenceId: existing.referenceId,
          discardedReferenceId: source.workspaceId,
        });
        return;
      }
      seenWidgetIds.set(managedWidget.id, {
        referenceId: source.workspaceId,
        precedence: referencePrecedence,
        index: widgets.length,
      });
      widgets.push(managedWidget);
    });
  }

  const snapshot: ManagedResourcesSnapshot = {
    generatedAt: new Date().toISOString(),
    references: effectiveReferences,
    agents,
    tasks,
    retiredTasks,
    customTools,
    skills,
    widgets,
    conflicts,
  };

  return snapshot;
}

export function invalidateManagedResourcesSnapshotCache(storageManager: FileStorageManager): void {
  // Replace rather than clear so pre-refresh failures cannot suppress recovered packages.
  failedReferenceCache.set(storageManager, new Map());
  snapshotInFlight.delete(storageManager);
  snapshotCache.delete(storageManager);
  packageManifestLoadCache.clear();
  bundledPackageReferencesCache = null;
}

export async function isManagedEmployeeId(
  storageManager: FileStorageManager,
  employeeId: string
): Promise<boolean> {
  if (process.env.AGLIT_ALLOW_MANAGED_AGENT_MUTATION === '1') {
    return false;
  }
  if (!employeeId) {
    return false;
  }
  const snapshot = await getManagedResourcesSnapshot(storageManager);
  return snapshot.agents.some(agent => agent.id === employeeId);
}

export async function isManagedTaskId(
  storageManager: FileStorageManager,
  taskId: string
): Promise<boolean> {
  if (!taskId) {
    return false;
  }
  const snapshot = await getManagedResourcesSnapshot(storageManager);
  return snapshot.tasks.some(task => task.id === taskId);
}

export async function isManagedCustomToolId(
  storageManager: FileStorageManager,
  toolId: string
): Promise<boolean> {
  if (!toolId) {
    return false;
  }
  const snapshot = await getManagedResourcesSnapshot(storageManager);
  return snapshot.customTools.some(tool => tool.id === toolId);
}

export async function isManagedSkillId(
  storageManager: FileStorageManager,
  skillId: string
): Promise<boolean> {
  if (!skillId) {
    return false;
  }
  const snapshot = await getManagedResourcesSnapshot(storageManager);
  return snapshot.skills.some(skill => skill.id === skillId);
}

export async function isManagedWidgetId(
  storageManager: FileStorageManager,
  widgetId: string
): Promise<boolean> {
  if (!widgetId) {
    return false;
  }
  const snapshot = await getManagedResourcesSnapshot(storageManager);
  return snapshot.widgets.some(widget => widget.id === widgetId);
}

/** Return code-owned assignments. Employee communication must pass the signing device to select
 * its explicit squad; unscoped reads are reserved for identity and workspace presentation.
 * Signature verification remains in consolidated middleware.
 */
export async function getWorkspaceDeviceAssignments(
  storageManager: FileStorageManager,
  workspaceId: string,
  teamDeviceId?: string
): Promise<EmployeeDeviceAssignment[]> {
  const aliases = new Set(getWorkspaceReferenceIdAliases(workspaceId));
  if (!aliases.size) throw new Error('Workspace identity is required for device assignments');
  const references = await listPackageReferences(storageManager);
  const reference = references.find(candidate => referenceIdMatches(aliases, candidate.id));
  if (!reference) throw new Error('Workspace device assignments are unavailable');
  const context = await loadPackageContextFromReference(storageManager, reference);
  if (!context) throw new Error('Workspace device assignments could not be loaded');
  const { employeeIds = [], deviceAssignments = [] } = context.manifest.resources;
  const roster = new Set(employeeIds);
  if (
    roster.size !== employeeIds.length ||
    employeeIds.some(id => typeof id !== 'string' || !id.trim())
  ) {
    throw new Error('Workspace requires unique nonempty employee identities');
  }
  const assigned = new Set<string>();
  for (const assignment of deviceAssignments) {
    if (!roster.has(assignment.employeeId) || assigned.has(assignment.employeeId)) {
      throw new Error('Workspace device assignment references an unknown or duplicate employee');
    }
    assigned.add(assignment.employeeId);
  }
  if (assigned.size !== roster.size) {
    throw new Error('Every workspace employee requires a primary laptop assignment');
  }
  validateEmployeeManagement(deviceAssignments);
  const { extendAttachedDeviceAssignments } = await import('../devices/agent-device-settings');
  const extendedAssignments = await extendAttachedDeviceAssignments(storageManager, workspaceId, deviceAssignments);
  return teamDeviceId === undefined
    ? extendedAssignments
    : selectEmployeeTeamAssignments(
        extendedAssignments,
        context.manifest.resources.employeeTeams ?? [],
        teamDeviceId
      );
}

// Compatibility for existing callers; all devices use the same team enrollment.
export const getManagedWorkspaceDeviceAssignments = getWorkspaceDeviceAssignments;

export async function getWorkspaceEnrollmentTeam(
  storage: FileStorageManager, workspaceId: string, deviceId: string
): Promise<{ teamId: string; assignments: EmployeeDeviceAssignment[] } | null> {
  const aliases = new Set(getWorkspaceReferenceIdAliases(workspaceId));
  const reference = (await listPackageReferences(storage)).find(candidate => referenceIdMatches(aliases, candidate.id));
  if (!reference) return null;
  const context = await loadPackageContextFromReference(storage, reference);
  if (!context) return null;
  const teams = (context.manifest.resources.employeeTeams ?? []).filter(team =>
    team.managerDeviceId === deviceId || team.icDeviceIds.includes(deviceId));
  if (teams.length !== 1) return null;
  return { teamId: teams[0].id,
    assignments: await getWorkspaceDeviceAssignments(storage, workspaceId, deviceId) };
}

export async function getManagedWorkspaceTicketAuthority(storage: FileStorageManager, workspaceId: string, deviceId: string) {
  const aliases = new Set(getWorkspaceReferenceIdAliases(workspaceId));
  const reference = (await listPackageReferences(storage)).find(candidate => referenceIdMatches(aliases,candidate.id));
  if (!reference) return null;
  const context = await loadPackageContextFromReference(storage,reference);
  if (!context) return null;
  const resources = context.manifest.resources;
  const teams = (resources.employeeTeams ?? []).filter(team => team.managerDeviceId === deviceId || team.icDeviceIds.includes(deviceId));
  if (teams.length !== 1 || !teams[0].taskIdPrefix) return null;
  const team = teams[0];
  const managers = (await getWorkspaceDeviceAssignments(storage,workspaceId,deviceId)).filter(entry => entry.primaryLaptopDeviceId === team.managerDeviceId && resources.employeeIds?.includes(entry.employeeId));
  if (managers.length !== 1 || !managers[0].primaryLaptopPublicKey) return null;
  return {teamId:team.id,prefix:team.taskIdPrefix,manager:managers[0]};
}

/** Select guidance only from the resolved code resource and its explicit employee assignment. */
export async function getManagedWorkspaceTeamTicketPrefix(
  storageManager: FileStorageManager,
  scope: { workspaceId: string; employeeId?: string; deviceId?: string }
): Promise<string | null> {
  const aliases = new Set(getWorkspaceReferenceIdAliases(scope.workspaceId));
  const reference = (await listPackageReferences(storageManager)).find(candidate =>
    referenceIdMatches(aliases, candidate.id)
  );
  if (!reference) return null;
  const context = await loadPackageContextFromReference(storageManager, reference);
  if (!context) return null;
  const resources = context.manifest.resources;
  const assignment = resources.deviceAssignments?.find(
    entry =>
      (scope.employeeId && entry.employeeId === scope.employeeId) ||
      (scope.deviceId && entry.primaryLaptopDeviceId === scope.deviceId)
  );
  if (!assignment || !resources.employeeIds?.includes(assignment.employeeId)) return null;
  const teams = (resources.employeeTeams ?? []).filter(
    team =>
      team.managerDeviceId === assignment.primaryLaptopDeviceId ||
      Boolean(assignment.primaryLaptopDeviceId && team.icDeviceIds.includes(assignment.primaryLaptopDeviceId))
  );
  if (teams.length !== 1) return null;
  return teams[0].taskIdPrefix?.trim() || null;
}

/** Select guidance only from the resolved code resource and its explicit employee assignment. */
export async function getManagedWorkspaceToolHints(
  storageManager: FileStorageManager,
  scope: { workspaceId: string; employeeId: string; deviceId: string; toolId: string; action: string }
): Promise<WorkspaceToolHint[]> {
  const aliases = new Set(getWorkspaceReferenceIdAliases(scope.workspaceId));
  const reference = (await listPackageReferences(storageManager)).find(candidate =>
    referenceIdMatches(aliases, candidate.id)
  );
  if (!reference) return [];
  const context = await loadPackageContextFromReference(storageManager, reference);
  if (!context) return [];
  const resources = context.manifest.resources;
  const assignment = resources.deviceAssignments?.find(
    entry => entry.employeeId === scope.employeeId && entry.primaryLaptopDeviceId === scope.deviceId
  );
  if (!assignment || !resources.employeeIds?.includes(assignment.employeeId)) return [];
  const selectedAgents = getSelectionSet(
    normalizeReferenceResourceSelection(reference.resourceSelection),
    'agents'
  );
  if (selectedAgents && !selectedAgents.has(scope.employeeId)) return [];
  const teams = (resources.employeeTeams ?? []).filter(
    team =>
      team &&
      typeof team.id === 'string' &&
      (team.managerDeviceId === scope.deviceId ||
        (Array.isArray(team.icDeviceIds) && team.icDeviceIds.includes(scope.deviceId)))
  );
  // Ambiguous membership cannot select a team policy. Workspace-wide rules still apply.
  const teamId = teams.length === 1 ? teams[0].id : undefined;
  const audience = resources.deviceAssignments?.some(
    entry => entry.managerEmployeeId === assignment.employeeId
  )
    ? 'manager'
    : 'employee';
  const seen = new Set<string>();
  return (resources.toolHints ?? [])
    .filter(hint => {
      if (
        !hint ||
        typeof hint.id !== 'string' ||
        !hint.id.trim() ||
        seen.has(hint.id) ||
        hint.toolId !== scope.toolId ||
        !Array.isArray(hint.actions) ||
        !hint.actions.includes(scope.action) ||
        typeof hint.text !== 'string' ||
        !hint.text.trim() ||
        hint.text.length > 1200 ||
        (hint.teamId !== undefined && hint.teamId !== teamId) ||
        (hint.audience !== undefined && hint.audience !== audience)
      )
        return false;
      seen.add(hint.id);
      return true;
    })
    .slice(0, 3);
}
