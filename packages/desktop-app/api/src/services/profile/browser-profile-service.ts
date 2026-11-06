import { inject, singleton } from 'tsyringe';

import { FileStorageManager } from '../core/file-storage-manager';
import {
  BROWSER_PROFILE_SESSION_MODES,
  MANAGED_BROWSER_PROFILE_DEFINITIONS,
  ManagedBrowserProfileDefinition,
  type BrowserProfileCookieDefinition,
  type BrowserProfileMetadataDefinition,
  type BrowserProfileSessionModeDefinition,
  type BrowserProfileSessionOptionsDefinition,
  type BrowserProfileSettingsDefinition,
  type BrowserSecuritySettingsDefinition,
} from './defaults';

export type BrowserSecuritySettings = BrowserSecuritySettingsDefinition;

export type BrowserProfileSettings = Omit<
  BrowserProfileSettingsDefinition,
  'securitySettings' | 'metadata'
> & {
  securitySettings?: BrowserSecuritySettings;
  metadata?: (BrowserProfileMetadataDefinition & Record<string, unknown>) | undefined;
  networkAccessControls?: {
    allowAllByDefault?: boolean;
    allowedDomains?: string[];
    [key: string]: unknown;
  };
  sessionOptions?: {
    mode?: BrowserProfileSessionModeDefinition;
    initialCookies?: BrowserProfileCookieDefinition[];
  };
  [key: string]: unknown;
};

export interface BrowserProfile {
  id: string;
  name: string;
  description: string;
  createdAt: Date;
  updatedAt: Date;
  lastUsed?: Date;
  isActive: boolean;
  isDefault?: boolean;
  version?: number;
  settings: BrowserProfileSettings;
  usageStats?: BrowserProfileUsageStats;
  /**
   * Tracks the source if this profile was imported.
   * When present, indicates the profile was imported from an external source.
   */
  importSource?: {
    /** Original resource ID from the source archive */
    employeeId: string;
    /** ISO timestamp when the profile was imported */
    importedAt: string;
    /** Original URL from which the archive was imported */
    sourceUrl?: string;
  };
}

export interface BrowserProfileUsageStats {
  totalSessions: number;
  completedSessions: number;
  activeSessions: number;
  lastSessionStartedAt?: Date;
  lastSessionEndedAt?: Date;
}

import { BaseProfileService, ProfileResource } from './base-profile-service';

/**
 * Browser-specific resource tracked for browser profiles.
 */
export interface BrowserProfileResource extends ProfileResource {
  /** Current URL (may be stale) */
  url?: string;
  /** Window ID for native apps */
  windowId?: string | number;
}

@singleton()
export class BrowserProfileService extends BaseProfileService<BrowserProfileResource> {
  protected readonly resourceTypeName = 'Browser';

  private readonly databaseKey = 'browser-profiles';
  private readonly metadataKey = '__metadata__';
  private readonly activeResourcesKey = 'active-resources';
  private profiles: Map<string, BrowserProfile> = new Map();
  private initializationPromise: Promise<void> | null = null;

  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
    super();
    // Load persisted active resources first
    this.loadActiveResources();
    // Kick off async initialization without blocking constructor
    void this.ensureInitialized();
  }

  /**
   * Get the file path for persisting active browser resources.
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
        cat => !BrowserProfileService.RESERVED_CATEGORIES.map(r => r.toLowerCase()).includes(cat)
      );
    return filtered.length > 0 ? filtered : undefined;
  }

  private normalizeSettings(
    settings?: BrowserProfileSettings | null,
    options?: { preserveReservedCategories?: boolean }
  ): BrowserProfileSettings {
    const normalized: BrowserProfileSettings = { ...(settings || {}) };
    normalized.sessionOptions = this.normalizeSessionOptions(normalized.sessionOptions);

    if (normalized.securitySettings && !Array.isArray(normalized.securitySettings.allowedOrigins)) {
      delete normalized.securitySettings.allowedOrigins;
    }
    if (Array.isArray(normalized.securitySettings?.allowedOrigins)) {
      const allowedOrigins = normalized.securitySettings.allowedOrigins
        .filter((origin): origin is string => typeof origin === 'string')
        .map(origin => origin.trim())
        .filter(origin => origin.length > 0);

      const lowerAllowedOrigins = new Set(allowedOrigins.map(origin => origin.toLowerCase()));
      const hasRedditScope = Array.from(lowerAllowedOrigins).some(origin =>
        /^https:\/\/(?:\*\.)?(?:www\.)?reddit\.com\/\*/.test(origin)
      );
      if (hasRedditScope) {
        const redditDependencies = [
          'https://*.reddit.com/*',
          'https://redditstatic.com/*',
          'https://*.redditstatic.com/*',
          'https://redd.it/*',
          'https://*.redd.it/*',
          'https://redditmedia.com/*',
          'https://*.redditmedia.com/*',
        ];
        for (const origin of redditDependencies) {
          if (!lowerAllowedOrigins.has(origin.toLowerCase())) {
            allowedOrigins.push(origin);
            lowerAllowedOrigins.add(origin.toLowerCase());
          }
        }
      }

      normalized.securitySettings = {
        ...(normalized.securitySettings || {}),
        allowedOrigins: Array.from(new Set(allowedOrigins)),
      };
    }

    // Normalize categories: strip reserved categories for non-managed profiles, always lowercase
    if (normalized.metadata?.categories) {
      normalized.metadata = {
        ...normalized.metadata,
        categories: options?.preserveReservedCategories
          ? this.normalizeCategories(normalized.metadata.categories)
          : this.stripReservedCategories(normalized.metadata.categories),
      };
    }

    return normalized;
  }

  private normalizeSessionOptions(
    sessionOptions?: BrowserProfileSessionOptionsDefinition | null
  ): BrowserProfileSessionOptionsDefinition | undefined {
    if (!sessionOptions || typeof sessionOptions !== 'object') {
      return undefined;
    }

    const normalized: BrowserProfileSessionOptionsDefinition = {};
    const rawMode = sessionOptions.mode;
    if (
      typeof rawMode === 'string' &&
      (BROWSER_PROFILE_SESSION_MODES as readonly string[]).includes(rawMode)
    ) {
      normalized.mode = rawMode as BrowserProfileSessionModeDefinition;
    }

    if (Array.isArray(sessionOptions.initialCookies)) {
      const cookies = sessionOptions.initialCookies
        .filter(
          (
            cookie: BrowserProfileCookieDefinition | null | undefined
          ): cookie is BrowserProfileCookieDefinition => {
            const candidate = cookie as BrowserProfileCookieDefinition | null | undefined;
            if (!candidate || typeof candidate !== 'object') {
              return false;
            }
            return typeof candidate.name === 'string' && typeof candidate.value === 'string';
          }
        )
        .map((cookie: BrowserProfileCookieDefinition) => ({
          name: cookie.name.trim(),
          value: cookie.value,
          url: typeof cookie.url === 'string' ? cookie.url : undefined,
          domain: typeof cookie.domain === 'string' ? cookie.domain : undefined,
          path: typeof cookie.path === 'string' ? cookie.path : undefined,
          expires: typeof cookie.expires === 'number' ? cookie.expires : undefined,
          httpOnly: typeof cookie.httpOnly === 'boolean' ? cookie.httpOnly : undefined,
          secure: typeof cookie.secure === 'boolean' ? cookie.secure : undefined,
          sameSite:
            cookie.sameSite === 'Strict' || cookie.sameSite === 'Lax' || cookie.sameSite === 'None'
              ? cookie.sameSite
              : undefined,
        }))
        .filter((cookie: BrowserProfileCookieDefinition) => cookie.name.length > 0);

      if (cookies.length > 0) {
        normalized.initialCookies = cookies;
      }
    }

    return Object.keys(normalized).length > 0 ? normalized : undefined;
  }

  private getProfileDataPath(profileId: string): string {
    return this.storageManager.getFullFilePath(['browser-profiles', 'profiles', profileId], {
      ensureDirectory: true,
    });
  }

  private async ensureInitialized(): Promise<void> {
    if (!this.initializationPromise) {
      this.initializationPromise = this.initialize();
    }
    return this.initializationPromise;
  }

  private async initialize(): Promise<void> {
    await this.loadProfiles();
    await this.createDefaultProfilesIfNeeded();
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

          const profile: BrowserProfile = {
            ...storedProfile,
            createdAt: safeParseDate(storedProfile.createdAt),
            updatedAt: safeParseDate(storedProfile.updatedAt),
            lastUsed: storedProfile.lastUsed ? safeParseDate(storedProfile.lastUsed) : undefined,
          };

          const isManaged = storedProfile.settings?.metadata?.managed === true;
          profile.settings = this.normalizeSettings(profile.settings, {
            preserveReservedCategories: isManaged,
          });
          profile.version = typeof storedProfile.version === 'number' ? storedProfile.version : 1;
          profile.isDefault = isManaged;
          profile.usageStats = this.normalizeUsageStats(storedProfile.usageStats);

          this.profiles.set(profileId, profile);
        } catch (error) {
          console.error(`Failed to load profile ${profileId}:`, error);
        }
      }

      console.log(`✅ [BrowserProfileService] Loaded ${this.profiles.size} browser profiles`);
    } catch (error) {
      console.error('Failed to load browser profiles:', error);
    }
  }

  private async saveMetadata(): Promise<void> {
    try {
      const metadata = {
        profiles: Array.from(this.profiles.keys()),
        lastUpdated: new Date().toISOString(),
      };

      await this.storageManager.put(this.databaseKey, this.metadataKey, metadata);
    } catch (error) {
      console.error('Failed to save browser profiles metadata:', error);
      throw error;
    }
  }

  private async saveProfile(profile: BrowserProfile): Promise<void> {
    try {
      const isManaged = profile.settings?.metadata?.managed === true;
      profile.isDefault = isManaged;
      profile.settings = this.normalizeSettings(profile.settings, {
        preserveReservedCategories: isManaged,
      });

      const serializedUsageStats = profile.usageStats
        ? {
            totalSessions: profile.usageStats.totalSessions,
            completedSessions: profile.usageStats.completedSessions,
            activeSessions: profile.usageStats.activeSessions,
            lastSessionStartedAt: profile.usageStats.lastSessionStartedAt
              ? profile.usageStats.lastSessionStartedAt.toISOString()
              : undefined,
            lastSessionEndedAt: profile.usageStats.lastSessionEndedAt
              ? profile.usageStats.lastSessionEndedAt.toISOString()
              : undefined,
          }
        : {
            totalSessions: 0,
            completedSessions: 0,
            activeSessions: 0,
            lastSessionStartedAt: undefined,
            lastSessionEndedAt: undefined,
          };

      const serializedProfile = {
        ...profile,
        usageStats: serializedUsageStats,
        createdAt: profile.createdAt.toISOString(),
        updatedAt: profile.updatedAt.toISOString(),
        lastUsed: profile.lastUsed ? profile.lastUsed.toISOString() : undefined,
        version: profile.version ?? 1,
      };

      await this.storageManager.put(this.databaseKey, profile.id, serializedProfile);

      // Ensure a dedicated directory exists for external integrations (e.g., Playwright)
      this.getProfileDataPath(profile.id);

      this.profiles.set(profile.id, profile);
      await this.saveMetadata();

    } catch (error) {
      console.error(`Failed to save profile ${profile.id}:`, error);
      throw error;
    }
  }

  private normalizeUsageStats(raw: any): BrowserProfileUsageStats {
    const stats: BrowserProfileUsageStats = {
      totalSessions:
        typeof raw?.totalSessions === 'number'
          ? raw.totalSessions
          : Number(raw?.totalSessions) || 0,
      completedSessions:
        typeof raw?.completedSessions === 'number'
          ? raw.completedSessions
          : Number(raw?.completedSessions) || 0,
      activeSessions:
        typeof raw?.activeSessions === 'number'
          ? raw.activeSessions
          : Number(raw?.activeSessions) || 0,
    };

    if (raw?.lastSessionStartedAt) {
      const started = new Date(raw.lastSessionStartedAt);
      if (!Number.isNaN(started.getTime())) {
        stats.lastSessionStartedAt = started;
      }
    }

    if (raw?.lastSessionEndedAt) {
      const ended = new Date(raw.lastSessionEndedAt);
      if (!Number.isNaN(ended.getTime())) {
        stats.lastSessionEndedAt = ended;
      }
    }

    return stats;
  }

  public async getProfile(profileId: string): Promise<BrowserProfile | null> {
    await this.ensureInitialized();
    return this.profiles.get(profileId) || null;
  }

  public async upsertImportedProfile(
    definition: {
      id: string;
      name?: string;
      description?: string;
      version?: number;
      settings?: BrowserProfileSettingsDefinition;
    },
    options: {
      targetId?: string;
      nameOverride?: string;
      importSource: NonNullable<BrowserProfile['importSource']>;
    }
  ): Promise<BrowserProfile> {
    await this.ensureInitialized();

    const targetId = options.targetId ?? definition.id;
    if (!targetId) {
      throw new Error('targetId is required to import a browser profile');
    }

    const existing = this.profiles.get(targetId) ?? null;
    const now = new Date();

    const definitionSettings = (definition.settings ?? {}) as BrowserProfileSettings;
    const mergedSettings: BrowserProfileSettings = {
      ...(existing?.settings || {}),
      ...definitionSettings,
    };

    const normalizedSettings = this.normalizeSettings(mergedSettings, {
      preserveReservedCategories: true,
    });

    const profile: BrowserProfile = {
      id: targetId,
      name: options.nameOverride ?? definition.name ?? existing?.name ?? 'Browser Profile',
      description: definition.description ?? existing?.description ?? '',
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      lastUsed: existing?.lastUsed,
      isActive: existing?.isActive ?? false,
      isDefault: true,
      version: definition.version ?? existing?.version ?? 1,
      settings: normalizedSettings,
      usageStats: existing?.usageStats ?? {
        totalSessions: 0,
        completedSessions: 0,
        activeSessions: 0,
      },
      importSource: options.importSource,
    };

    console.log(
      `🛠️ [BrowserProfileService] Upserting imported profile ${targetId} with ${profile.settings.securitySettings?.allowedOrigins?.length ?? 0} allowed origins`
    );
    await this.saveProfile(profile);
    return profile;
  }

  public getSecurityArguments(profileId: string): string[] {
    const profile = this.profiles.get(profileId);
    if (!profile?.settings.securitySettings) {
      return []; // No security restrictions
    }

    const settings = profile.settings.securitySettings;
    const args: string[] = [];

    // Add allowed origins (only if specified - empty means allow all)
    if (settings.allowedOrigins?.length) {
      args.push(`--allowed-origins=${settings.allowedOrigins.join(',')}`);
    }

    return args;
  }

  public getSecuritySettings(profileId: string): BrowserSecuritySettings | null {
    const profile = this.profiles.get(profileId);
    return profile?.settings.securitySettings || null;
  }

  private async createDefaultProfilesIfNeeded(): Promise<void> {
    try {
      for (const definition of MANAGED_BROWSER_PROFILE_DEFINITIONS) {
        await this.ensureManagedProfile(definition);
      }

      console.log('✅ [BrowserProfileService] Default browser profiles ensured');
    } catch (error) {
      console.error('❌ [BrowserProfileService] Failed to create default profiles:', error);
    }
  }

  private async ensureManagedProfile(definition: ManagedBrowserProfileDefinition): Promise<void> {
    const normalizedName = definition.name.toLowerCase();
    const existingById = this.profiles.get(definition.id) || null;
    const existingByNameEntry = Array.from(this.profiles.entries()).find(
      ([, profile]) => profile.name?.toLowerCase() === normalizedName
    );

    const now = new Date();
    const baseProfile = existingById || existingByNameEntry?.[1] || null;

    const {
      metadata: definitionMetadata = {},
      securitySettings: definitionSecurityRaw = {},
      ...definitionSettingsRest
    } = definition.settings;
    const definitionSecurity = definitionSecurityRaw as BrowserSecuritySettings;

    if (existingById) {
      const existingSecurity = existingById.settings?.securitySettings || {};
      const metadata = existingById.settings?.metadata || {};
      const existingCategories = Array.isArray(metadata.categories) ? metadata.categories : [];
      const definitionCategories = Array.isArray(definitionMetadata.categories)
        ? definitionMetadata.categories
        : [];
      const needsUpdate =
        existingById.name !== definition.name ||
        existingById.description !== definition.description ||
        metadata.slug !== definition.slug ||
        metadata.managed !== true ||
        JSON.stringify(existingSecurity.allowedOrigins || []) !==
          JSON.stringify(definitionSecurity.allowedOrigins || []) ||
        JSON.stringify(existingCategories) !== JSON.stringify(definitionCategories);

      if (!needsUpdate) {
        return;
      }
    }

    const existingMetadata = (baseProfile?.settings?.metadata ||
      {}) as BrowserProfileMetadataDefinition & Record<string, unknown>;
    const existingCategories = Array.isArray(existingMetadata.categories)
      ? existingMetadata.categories.filter(Boolean)
      : [];
    const definitionCategories = Array.isArray(definitionMetadata.categories)
      ? definitionMetadata.categories.filter(Boolean)
      : [];
    const metadataCategories =
      existingCategories.length > 0 ? existingCategories : definitionCategories;

    const mergedMetadata: NonNullable<BrowserProfileSettings['metadata']> = {
      ...existingMetadata,
      ...definitionMetadata,
      managed: true,
      slug: definition.slug,
    };

    if (metadataCategories.length > 0) {
      mergedMetadata.categories = metadataCategories;
    }

    const combinedSettings: BrowserProfileSettings = {
      ...(baseProfile?.settings || {}),
      ...(definitionSettingsRest as BrowserProfileSettings),
      securitySettings: {
        ...definitionSecurity,
      },
      metadata: mergedMetadata,
    };

    const mergedSettings = this.normalizeSettings(combinedSettings, {
      preserveReservedCategories: true,
    });

    const managedProfile: BrowserProfile = {
      id: definition.id,
      name: definition.name,
      description: definition.description,
      createdAt: baseProfile?.createdAt || now,
      updatedAt: now,
      lastUsed: baseProfile?.lastUsed,
      isActive: baseProfile?.isActive ?? false,
      isDefault: true,
      version: baseProfile ? (baseProfile.version ?? 1) + 1 : (definition.version ?? 1),
      settings: mergedSettings,
    };

    // Remove previously stored profile with different ID to avoid duplicates
    if (!existingById && existingByNameEntry && existingByNameEntry[0] !== definition.id) {
      const [existingId] = existingByNameEntry;
      this.profiles.delete(existingId);
      await this.storageManager.delete(this.databaseKey, existingId);
    }

    await this.saveProfile(managedProfile);
    this.profiles.set(managedProfile.id, managedProfile);
  }
}
