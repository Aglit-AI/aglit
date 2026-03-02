import { randomUUID } from 'crypto';
import { inject, singleton } from 'tsyringe';

import {
  DEFAULT_BROWSER_APP_BUNDLE_IDS,
  DEFAULT_DESKTOP_APP_PROFILE_IDS,
  MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS,
  type DesktopAppProfileSettingsDefinition,
  type DesktopAppSecuritySettingsDefinition,
  type ManagedDesktopAppProfileDefinition,
} from '@aglit-ai/types';

import { FileStorageManager } from '../core/file-storage-manager';

export interface DesktopAppSecuritySettings extends DesktopAppSecuritySettingsDefinition {}

export interface DesktopAppProfileSettings extends Omit<
  DesktopAppProfileSettingsDefinition,
  'securitySettings'
> {
  securitySettings: DesktopAppSecuritySettings;
}

export interface DesktopAppProfile {
  id: string;
  name: string;
  description?: string;
  createdAt: Date;
  updatedAt: Date;
  lastUsed?: Date;
  isActive: boolean;
  isDefault?: boolean;
  version?: number;
  settings: DesktopAppProfileSettings;
  /**
   * Tracks the source if this profile was imported.
   */
  importSource?: {
    /** Original resource ID from the source package/archive */
    agentId: string;
    /** ISO timestamp when the profile was imported */
    importedAt: string;
    /** Optional source URL/identifier */
    sourceUrl?: string;
  };
}

export interface CreateDesktopAppProfileRequest {
  name: string;
  description?: string;
  allowedAppIds: string[];
}

export interface UpdateDesktopAppProfileRequest {
  name?: string;
  description?: string;
  allowedAppIds?: string[];
}

import { BaseProfileService, ProfileResource } from './base-profile-service';

/**
 * Desktop app-specific resource tracked for desktop app profiles.
 */
export interface DesktopAppProfileResource extends ProfileResource {
  /** Bundle ID of the app (e.g., com.apple.finder) */
  appId: string;
  /** Window ID for the specific window */
  windowId?: string | number;
  /** Window title/name */
  windowName?: string;
  /** App display name */
  appName?: string;
}

@singleton()
export class DesktopAppProfileService extends BaseProfileService<DesktopAppProfileResource> {
  protected readonly resourceTypeName = 'App';

  private readonly databaseKey = 'desktop-app-profiles';
  private readonly metadataKey = '__metadata__';
  private readonly activeResourcesKey = 'active-resources';
  private profiles: Map<string, DesktopAppProfile> = new Map();
  private initializationPromise: Promise<void> | null = null;

  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
    super();
    // Load persisted active resources first
    this.loadActiveResources();
    void this.ensureInitialized();
  }

  /**
   * Get the file path for persisting active desktop app resources.
   */
  protected getResourceStoragePath(): string | null {
    return this.storageManager.getFullFilePath([
      this.databaseKey,
      this.activeResourcesKey + '.json',
    ]);
  }

  /**
   * Reserved categories that can only be used by managed/system profiles.
   */
  private static readonly RESERVED_CATEGORIES = ['System'];

  /**
   * Normalize categories to lowercase.
   */
  private normalizeCategories(categories?: string[]): string[] | undefined {
    if (!Array.isArray(categories)) {
      return undefined;
    }
    const normalized = categories.map(cat => cat.toLowerCase());
    return normalized.length > 0 ? normalized : undefined;
  }

  /**
   * Strip reserved categories from a categories array.
   * Used to prevent user-created or imported profiles from using system-only categories.
   */
  private stripReservedCategories(categories?: string[]): string[] | undefined {
    if (!Array.isArray(categories)) {
      return undefined;
    }
    const filtered = categories
      .map(cat => cat.toLowerCase())
      .filter(
        cat => !DesktopAppProfileService.RESERVED_CATEGORIES.map(r => r.toLowerCase()).includes(cat)
      );
    return filtered.length > 0 ? filtered : undefined;
  }

  async listProfiles(): Promise<DesktopAppProfile[]> {
    await this.ensureInitialized();
    return Array.from(this.profiles.values()).map(profile => ({ ...profile }));
  }

  async getProfile(profileId: string): Promise<DesktopAppProfile | null> {
    await this.ensureInitialized();
    return this.profiles.get(profileId) || null;
  }

  async createProfile(request: CreateDesktopAppProfileRequest): Promise<DesktopAppProfile> {
    await this.ensureInitialized();
    const sanitizedName = (request.name || '').trim();
    if (!sanitizedName) {
      throw new Error('Profile name is required');
    }

    const allowedAppIds = this.normalizeAllowedAppIds(request.allowedAppIds);
    if (allowedAppIds.length === 0) {
      throw new Error('Provide at least one bundle ID or "*" wildcard');
    }

    const now = new Date();
    const profile: DesktopAppProfile = {
      id: randomUUID(),
      name: sanitizedName,
      description: request.description?.trim() || '',
      createdAt: now,
      updatedAt: now,
      isActive: true,
      isDefault: false,
      version: 1,
      settings: {
        securitySettings: {
          allowedAppIds,
        },
      },
    };

    await this.saveProfile(profile);
    this.profiles.set(profile.id, profile);
    return profile;
  }

  async updateProfile(
    profileId: string,
    updates: UpdateDesktopAppProfileRequest
  ): Promise<DesktopAppProfile> {
    await this.ensureInitialized();
    const existing = this.profiles.get(profileId);
    if (!existing) {
      throw new Error('Desktop app profile not found');
    }
    if (this.isManagedProfile(existing.settings)) {
      throw new Error('Managed profiles cannot be updated');
    }

    let nextName = existing.name;
    if (typeof updates.name === 'string') {
      const trimmed = updates.name.trim();
      if (!trimmed) {
        throw new Error('Profile name cannot be empty');
      }
      nextName = trimmed;
    }

    let nextDescription = existing.description || '';
    if (typeof updates.description === 'string') {
      nextDescription = updates.description.trim();
    }

    let nextAllowedAppIds = existing.settings.securitySettings.allowedAppIds;
    if (updates.allowedAppIds !== undefined) {
      const normalized = this.normalizeAllowedAppIds(updates.allowedAppIds);
      if (normalized.length === 0) {
        throw new Error('Provide at least one bundle ID or "*" wildcard');
      }
      nextAllowedAppIds = normalized;
    }

    const updatedProfile: DesktopAppProfile = {
      ...existing,
      name: nextName,
      description: nextDescription,
      updatedAt: new Date(),
      version: (existing.version ?? 1) + 1,
      settings: {
        ...(existing.settings || {}),
        securitySettings: {
          allowedAppIds: nextAllowedAppIds,
        },
      },
    };

    await this.saveProfile(updatedProfile);
    this.profiles.set(profileId, updatedProfile);
    return updatedProfile;
  }

  async upsertImportedProfile(
    definition: {
      id: string;
      name?: string;
      description?: string;
      version?: number;
      settings?: DesktopAppProfileSettingsDefinition;
    },
    options: {
      targetId?: string;
      nameOverride?: string;
      importSource: NonNullable<DesktopAppProfile['importSource']>;
    }
  ): Promise<DesktopAppProfile> {
    await this.ensureInitialized();

    const targetId = options.targetId ?? definition.id;
    if (!targetId) {
      throw new Error('targetId is required to import a desktop app profile');
    }

    const existing = this.profiles.get(targetId) ?? null;
    const now = new Date();

    const definitionSettings = (definition.settings ?? {}) as DesktopAppProfileSettings;
    const allowedAppIds = this.normalizeAllowedAppIds(
      definitionSettings.securitySettings?.allowedAppIds ??
        existing?.settings?.securitySettings?.allowedAppIds
    );
    if (allowedAppIds.length === 0) {
      throw new Error('Imported desktop app profile must include allowed app IDs');
    }

    const existingMetadata = (existing?.settings?.metadata || {}) as Record<string, unknown>;
    const incomingMetadata = (definitionSettings.metadata || {}) as Record<string, unknown>;
    const mergedCategories = this.stripReservedCategories(
      this.normalizeCategories(
        (incomingMetadata.categories as string[] | undefined) ??
          (existingMetadata.categories as string[] | undefined)
      )
    );

    const profile: DesktopAppProfile = {
      id: targetId,
      name:
        options.nameOverride ??
        definition.name ??
        existing?.name ??
        '[Imported] Desktop App Profile',
      description: definition.description ?? existing?.description ?? '',
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      lastUsed: existing?.lastUsed,
      isActive: existing?.isActive ?? false,
      isDefault: false,
      version: definition.version ?? existing?.version ?? 1,
      settings: {
        ...(existing?.settings || {}),
        ...definitionSettings,
        securitySettings: {
          allowedAppIds,
        },
        metadata: {
          ...existingMetadata,
          ...incomingMetadata,
          managed: false,
          categories: mergedCategories,
        } as DesktopAppProfileSettingsDefinition['metadata'],
      },
      importSource: options.importSource,
    };

    await this.saveProfile(profile);
    this.profiles.set(targetId, profile);
    return profile;
  }

  async deleteProfile(profileId: string): Promise<void> {
    await this.ensureInitialized();
    const existing = this.profiles.get(profileId);
    if (!existing) {
      throw new Error('Desktop app profile not found');
    }
    if (this.isManagedProfile(existing.settings)) {
      throw new Error('Managed profiles cannot be deleted');
    }

    await this.storageManager.delete(this.databaseKey, profileId);
    this.profiles.delete(profileId);
  }

  async getAllowedAppIds(profileId?: string | null): Promise<string[]> {
    await this.ensureInitialized();

    // If no profile ID specified, use default all-access profile
    if (!profileId) {
      const defaultProfile = this.profiles.get(
        DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP
      );
      return defaultProfile?.settings.securitySettings.allowedAppIds ?? ['*', 'desktop'];
    }

    // Profile ID was explicitly specified - look it up
    const profile = this.profiles.get(profileId);
    if (!profile) {
      // Security: if a specific profile was requested but not found,
      // return empty array (no access) rather than falling back to all-access.
      // This prevents granting unintended access when imported profiles
      // haven't been loaded or don't exist.
      console.warn(
        `[DesktopAppProfileService] Profile ${profileId} not found, returning empty allowedAppIds for security`
      );
      return [];
    }

    return profile.settings.securitySettings.allowedAppIds;
  }

  getDefaultProfileId(): string {
    return DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP;
  }

  /**
   * Reload all profiles from storage.
   * Call this after importing profiles to ensure they're available in memory.
   */
  async reloadProfiles(): Promise<void> {
    await this.loadProfiles();
    await this.ensureManagedProfiles();
  }

  private async ensureInitialized(): Promise<void> {
    if (!this.initializationPromise) {
      this.initializationPromise = this.initialize();
    }
    return this.initializationPromise;
  }

  private async initialize(): Promise<void> {
    await this.loadProfiles();
    await this.ensureManagedProfiles();
  }

  private isManagedProfile(settings?: DesktopAppProfileSettings | null): boolean {
    const metadata = settings?.metadata as DesktopAppProfileSettingsDefinition['metadata'];
    return Boolean(metadata && (metadata as { managed?: boolean }).managed);
  }

  private async loadProfiles(): Promise<void> {
    try {
      const profileIds = await this.storageManager.list(this.databaseKey);

      for (const profileId of profileIds) {
        if (profileId === this.metadataKey) {
          continue;
        }

        try {
          const storedProfile = await this.storageManager.get<any>(this.databaseKey, profileId);
          if (!storedProfile) {
            continue;
          }

          // Helper to safely parse dates, returning current time for invalid values
          const safeParseDate = (value: unknown): Date => {
            if (!value) return new Date();
            const date = new Date(value as string | number);
            return Number.isNaN(date.getTime()) ? new Date() : date;
          };

          const profile: DesktopAppProfile = {
            ...storedProfile,
            createdAt: safeParseDate(storedProfile.createdAt),
            updatedAt: safeParseDate(storedProfile.updatedAt),
            lastUsed: storedProfile.lastUsed ? safeParseDate(storedProfile.lastUsed) : undefined,
            settings: {
              ...(storedProfile.settings || {}),
              securitySettings: {
                allowedAppIds: this.normalizeAllowedAppIds(
                  storedProfile.settings?.securitySettings?.allowedAppIds
                ),
              },
            },
          };

          this.profiles.set(profileId, profile);
        } catch (error) {
          console.error(`Failed to load desktop app profile ${profileId}:`, error);
        }
      }
    } catch (error) {
      console.error('Failed to load desktop app profiles:', error);
    }
  }

  private async ensureManagedProfiles(): Promise<void> {
    for (const definition of MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS) {
      await this.ensureManagedProfile(definition);
    }
  }

  private async ensureManagedProfile(definition: ManagedDesktopAppProfileDefinition) {
    const existing = this.profiles.get(definition.id);
    const now = new Date();
    const allowedAppIds = this.normalizeAllowedAppIds(
      definition.settings.securitySettings.allowedAppIds
    );

    const definitionMetadata = definition.settings.metadata || {};
    const existingMetadata = (existing?.settings?.metadata || {}) as Record<string, unknown>;
    const existingCategories = Array.isArray(existingMetadata.categories)
      ? existingMetadata.categories
      : [];
    const definitionCategories = Array.isArray(definitionMetadata.categories)
      ? definitionMetadata.categories
      : [];

    if (
      existing &&
      existing.settings.securitySettings.allowedAppIds.join(',') === allowedAppIds.join(',') &&
      existing.name === definition.name &&
      existing.description === definition.description &&
      existingMetadata.slug === definition.slug &&
      existingMetadata.managed === true &&
      JSON.stringify(existingCategories) === JSON.stringify(definitionCategories)
    ) {
      return;
    }

    const managedProfile: DesktopAppProfile = {
      id: definition.id,
      name: definition.name,
      description: definition.description,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      lastUsed: existing?.lastUsed,
      isActive: existing?.isActive ?? true,
      isDefault: true,
      version: existing ? (existing.version ?? 1) + 1 : (definition.version ?? 1),
      settings: {
        securitySettings: {
          allowedAppIds,
        },
        metadata: {
          ...definitionMetadata,
          managed: true,
          slug: definition.slug,
          categories: definitionCategories.length > 0 ? definitionCategories : undefined,
        },
      },
    };

    await this.saveProfile(managedProfile);
    this.profiles.set(managedProfile.id, managedProfile);
  }

  private normalizeAllowedAppIds(input?: unknown): string[] {
    if (!Array.isArray(input)) {
      return [];
    }

    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const value of input) {
      if (typeof value !== 'string') {
        continue;
      }
      const trimmed = value.trim();
      if (!trimmed) {
        continue;
      }
      const key = trimmed.toLowerCase();
      if (key === 'browser') {
        for (const bundleId of DEFAULT_BROWSER_APP_BUNDLE_IDS) {
          const normalizedBundle = bundleId.trim();
          if (!normalizedBundle) {
            continue;
          }
          const normalizedKey = normalizedBundle.toLowerCase();
          if (seen.has(normalizedKey)) {
            continue;
          }
          seen.add(normalizedKey);
          deduped.push(normalizedBundle);
        }
        continue;
      }
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      deduped.push(trimmed);
    }
    return deduped;
  }

  private async saveProfile(profile: DesktopAppProfile): Promise<void> {
    const serialized = {
      ...profile,
      createdAt: profile.createdAt.toISOString(),
      updatedAt: profile.updatedAt.toISOString(),
      lastUsed: profile.lastUsed?.toISOString(),
    };
    await this.storageManager.put(this.databaseKey, profile.id, serialized);
    this.profiles.set(profile.id, profile);
  }
}
