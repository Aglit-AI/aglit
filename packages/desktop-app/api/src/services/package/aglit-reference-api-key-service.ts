import { ApiKeyService } from '../auth/api-key-service.js';
import { FileStorageManager } from '../core/file-storage-manager.js';
import { getManagedResourcesSnapshot } from './managed-aglit-pointer-service.js';

const PACKAGE_TRACKING_DATABASE = 'package-resources';
const PACKAGE_REFERENCE_KEY_PREFIX = 'reference:';
const AGLIT_REFERENCE_API_KEY_NAMESPACE_PREFIX = 'aglit_reference';
const EMAIL_EXACT_PATTERN_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_DOMAIN_WILDCARD_PATTERN_RE = /^\*@[a-z0-9.-]+\.[a-z]{2,}$/i;
const COMPANY_DOMAIN_PATTERN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

interface PackageReferenceRecord {
  id: string;
  slug: string;
  displayName?: string;
  enabled?: boolean;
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
  websiteBranding?: unknown;
}

interface AglitWebsiteBrandingBackground {
  path: string;
  sourceUrl?: string;
}

interface AglitWebsiteBrandingFont {
  family: string;
  weight?: string;
  style?: string;
  path: string;
  sourceUrl?: string;
}

interface AglitWebsiteBranding {
  capturedAt?: string;
  sourcePageUrl?: string;
  background?: AglitWebsiteBrandingBackground;
  fonts?: AglitWebsiteBrandingFont[];
}

export interface AglitReferenceAccess {
  workspaceId: string;
  slug: string;
  displayName?: string;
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
  websiteBranding?: AglitWebsiteBranding;
  apiKeyId?: string;
  apiKeyName?: string;
}

export interface ResolveAglitReferenceAccessOptions {
  expectedReferenceId?: string;
}

export interface ApiKeyValidationResult {
  valid: boolean;
  source: 'agent' | 'aglit_reference' | null;
  aglitAccess?: AglitReferenceAccess;
}

export interface ValidateAgentOrAglitApiKeyOptions {
  agentId: string;
  apiKey: string;
  apiKeyService: ApiKeyService;
  storageManager: FileStorageManager;
  expectedReferenceId?: string;
}

const trimOptionalString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const normalizeWebsiteBranding = (value: unknown): AglitWebsiteBranding | undefined => {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const capturedAt = trimOptionalString(record.capturedAt);
  const sourcePageUrl = trimOptionalString(record.sourcePageUrl);
  const backgroundRecord =
    record.background && typeof record.background === 'object'
      ? (record.background as Record<string, unknown>)
      : null;
  const backgroundPath = trimOptionalString(backgroundRecord?.path);
  const backgroundSourceUrl = trimOptionalString(backgroundRecord?.sourceUrl);
  const background = backgroundPath
    ? {
        path: backgroundPath,
        ...(backgroundSourceUrl ? { sourceUrl: backgroundSourceUrl } : {}),
      }
    : undefined;
  const fonts = Array.isArray(record.fonts)
    ? record.fonts
        .map(entry => {
          if (!entry || typeof entry !== 'object') {
            return null;
          }
          const fontRecord = entry as Record<string, unknown>;
          const family = trimOptionalString(fontRecord.family);
          const path = trimOptionalString(fontRecord.path);
          if (!family || !path) {
            return null;
          }
          const weight = trimOptionalString(fontRecord.weight);
          const style = trimOptionalString(fontRecord.style);
          const sourceUrl = trimOptionalString(fontRecord.sourceUrl);
          return {
            family,
            path,
            ...(weight ? { weight } : {}),
            ...(style ? { style } : {}),
            ...(sourceUrl ? { sourceUrl } : {}),
          };
        })
        .filter(
          (
            entry
          ): entry is {
            family: string;
            path: string;
            weight?: string;
            style?: string;
            sourceUrl?: string;
          } => Boolean(entry)
        )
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

const buildReferenceApiKeyScopeId = (workspaceId: string): string =>
  `${AGLIT_REFERENCE_API_KEY_NAMESPACE_PREFIX}:${workspaceId}`;

const normalizeRemoteAccessAllowedEmailPatterns = (
  value: unknown,
  companyId?: string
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

  if (unique.size === 0) {
    const normalizedCompanyId =
      typeof companyId === 'string' && companyId.trim().length > 0
        ? companyId.trim().toLowerCase()
        : '';
    if (COMPANY_DOMAIN_PATTERN_RE.test(normalizedCompanyId)) {
      unique.add(`*@${normalizedCompanyId}`);
    }
  }

  return Array.from(unique);
};

const toAglitReferenceAccess = (
  record: PackageReferenceRecord,
  apiKeyId?: string,
  apiKeyName?: string
): AglitReferenceAccess => ({
  workspaceId: record.id,
  slug: record.slug,
  displayName: trimOptionalString(record.displayName),
  companyId: trimOptionalString(record.companyId),
  organizationId: trimOptionalString(record.organizationId),
  teamId: trimOptionalString(record.teamId),
  companyName: trimOptionalString(record.companyName),
  organizationName: trimOptionalString(record.organizationName),
  teamName: trimOptionalString(record.teamName),
  companyLogoUrl: trimOptionalString(record.companyLogoUrl),
  remoteAccessAllowedEmailPatterns: normalizeRemoteAccessAllowedEmailPatterns(
    record.remoteAccessAllowedEmailPatterns,
    trimOptionalString(record.companyId)
  ),
  primaryAssistantAgentId: trimOptionalString(record.primaryAssistantAgentId),
  primaryAssistantName: trimOptionalString(record.primaryAssistantName),
  primaryAssistantShortDescription: trimOptionalString(record.primaryAssistantShortDescription),
  primaryAssistantExamplePhrases: Array.isArray(record.primaryAssistantExamplePhrases)
    ? record.primaryAssistantExamplePhrases
        .map(entry => (typeof entry === 'string' ? entry.trim() : ''))
        .filter((entry): entry is string => entry.length > 0)
    : undefined,
  websiteBranding: normalizeWebsiteBranding(record.websiteBranding),
  apiKeyId: trimOptionalString(apiKeyId),
  apiKeyName: trimOptionalString(apiKeyName),
});

const listEnabledAglitReferences = async (
  storageManager: FileStorageManager,
  expectedReferenceId?: string
): Promise<PackageReferenceRecord[]> => {
  if (expectedReferenceId) {
    const key = `${PACKAGE_REFERENCE_KEY_PREFIX}${expectedReferenceId}`;
    const single = await storageManager.get<PackageReferenceRecord>(PACKAGE_TRACKING_DATABASE, key);
    if (
      !single ||
      single.enabled === false ||
      trimOptionalString(single.id) !== expectedReferenceId
    ) {
      try {
        const snapshot = await getManagedResourcesSnapshot(storageManager, { bustCache: true });
        const matched = snapshot.references.find(
          entry =>
            typeof entry.id === 'string' &&
            entry.id.trim() === expectedReferenceId &&
            entry.enabled !== false
        );
        return matched ? [matched as PackageReferenceRecord] : [];
      } catch {
        return [];
      }
    }
    return [single];
  }

  const keys = await storageManager.list(PACKAGE_TRACKING_DATABASE, PACKAGE_REFERENCE_KEY_PREFIX);
  if (keys.length === 0) {
    return [];
  }

  const references = await Promise.all(
    keys.map(key => storageManager.get<PackageReferenceRecord>(PACKAGE_TRACKING_DATABASE, key))
  );

  return references.filter((entry): entry is PackageReferenceRecord => {
    if (!entry) {
      return false;
    }
    const id = trimOptionalString(entry.id);
    const slug = trimOptionalString(entry.slug);
    if (!id || !slug) {
      return false;
    }
    return entry.enabled !== false;
  });
};

export async function resolveAglitReferenceAccessByApiKey(
  apiKey: string,
  apiKeyService: ApiKeyService,
  storageManager: FileStorageManager,
  options: ResolveAglitReferenceAccessOptions = {}
): Promise<AglitReferenceAccess | null> {
  const trimmedApiKey = trimOptionalString(apiKey);
  if (!trimmedApiKey) {
    return null;
  }

  const expectedReferenceId = trimOptionalString(options.expectedReferenceId);
  const references = await listEnabledAglitReferences(storageManager, expectedReferenceId);
  for (const reference of references) {
    const scopeId = buildReferenceApiKeyScopeId(reference.id);
    const isValid = await apiKeyService.validateApiKey(scopeId, trimmedApiKey);
    if (!isValid) {
      continue;
    }

    const keys = await apiKeyService.getApiKeys(scopeId);
    const matched = keys.find(entry => entry.key === trimmedApiKey);
    return toAglitReferenceAccess(reference, matched?.id, matched?.name);
  }

  return null;
}

export async function resolveAglitReferenceAccessByReferenceId(
  workspaceId: string,
  storageManager: FileStorageManager
): Promise<AglitReferenceAccess | null> {
  const trimmedWorkspaceId = trimOptionalString(workspaceId);
  if (!trimmedWorkspaceId) {
    return null;
  }

  const references = await listEnabledAglitReferences(storageManager, trimmedWorkspaceId);
  if (references.length === 0) {
    return null;
  }

  return toAglitReferenceAccess(references[0]);
}

export async function validateAgentOrAglitApiKey(
  options: ValidateAgentOrAglitApiKeyOptions
): Promise<ApiKeyValidationResult> {
  const trimmedAgentId = trimOptionalString(options.agentId);
  const trimmedApiKey = trimOptionalString(options.apiKey);
  if (!trimmedApiKey) {
    return { valid: false, source: null };
  }

  const expectedReferenceId = trimOptionalString(options.expectedReferenceId);
  const preferReference = Boolean(expectedReferenceId);

  if (preferReference) {
    const referenceAccess = await resolveAglitReferenceAccessByApiKey(
      trimmedApiKey,
      options.apiKeyService,
      options.storageManager,
      { expectedReferenceId }
    );
    if (referenceAccess) {
      return {
        valid: true,
        source: 'aglit_reference',
        aglitAccess: referenceAccess,
      };
    }
  }

  if (trimmedAgentId) {
    const isAgentKeyValid = await options.apiKeyService.validateApiKey(
      trimmedAgentId,
      trimmedApiKey
    );
    if (isAgentKeyValid) {
      return { valid: true, source: 'agent' };
    }
  }

  if (!preferReference) {
    const referenceAccess = await resolveAglitReferenceAccessByApiKey(
      trimmedApiKey,
      options.apiKeyService,
      options.storageManager
    );
    if (referenceAccess) {
      return {
        valid: true,
        source: 'aglit_reference',
        aglitAccess: referenceAccess,
      };
    }
  }

  return { valid: false, source: null };
}
