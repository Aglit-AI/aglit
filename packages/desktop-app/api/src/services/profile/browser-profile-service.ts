import { randomUUID } from 'crypto';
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
    agentId: string;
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

export interface CreateProfileRequest {
  name: string;
  description?: string;
  settings?: { [key: string]: any };
}

export interface UpdateProfileRequest {
  name?: string;
  description?: string;
  settings?: { [key: string]: any };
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
  private profileUpdateListeners: ((eventData: any) => void)[] = [];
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

      this.notifyListeners({
        type: 'profile_updated',
        profileId: profile.id,
        profile,
      });
    } catch (error) {
      console.error(`Failed to save profile ${profile.id}:`, error);
      throw error;
    }
  }

  private notifyListeners(eventData: any): void {
    for (const listener of this.profileUpdateListeners) {
      try {
        listener(eventData);
      } catch (error) {
        console.error('Profile update listener error:', error);
      }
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

  private ensureUsageStats(profile: BrowserProfile): BrowserProfileUsageStats {
    if (!profile.usageStats) {
      profile.usageStats = {
        totalSessions: 0,
        completedSessions: 0,
        activeSessions: 0,
      };
    }
    return profile.usageStats;
  }

  public onProfileUpdate(listener: (eventData: any) => void): void {
    this.profileUpdateListeners.push(listener);
  }

  public removeProfileUpdateListener(listener: (eventData: any) => void): void {
    const index = this.profileUpdateListeners.indexOf(listener);
    if (index > -1) {
      this.profileUpdateListeners.splice(index, 1);
    }
  }

  public async createProfile(request: CreateProfileRequest): Promise<BrowserProfile> {
    await this.ensureInitialized();

    const profileId = this.generateProfileId(request.name);
    const now = new Date();

    const profile: BrowserProfile = {
      id: profileId,
      name: request.name,
      description: request.description || '',
      createdAt: now,
      updatedAt: now,
      isActive: false,
      isDefault: false,
      version: 1,
      settings: this.normalizeSettings(request.settings || {}),
    };

    await this.saveProfile(profile);
    this.profiles.set(profileId, profile);

    console.log(`✅ [BrowserProfileService] Created profile: ${profile.name} (${profileId})`);

    this.notifyListeners({
      type: 'profile_created',
      profileId: profile.id,
      profile,
    });

    return profile;
  }

  private generateProfileId(name?: string): string {
    const sanitizedBase =
      (name ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'browser-profile';

    let candidate: string;
    do {
      candidate = `${sanitizedBase}-${randomUUID()}`;
    } while (this.profiles.has(candidate));

    return candidate;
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

  public async listProfiles(): Promise<BrowserProfile[]> {
    await this.ensureInitialized();
    return Array.from(this.profiles.values()).sort(
      (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()
    );
  }

  /**
   * Get a fallback browser profile when an agent does not have one configured.
   * Prefers unrestricted profiles (no allowedOrigins) to ensure full web access.
   */
  public async getDefaultProfile(
    preference: 'unrestricted' | 'any' = 'unrestricted'
  ): Promise<BrowserProfile | null> {
    const profiles = await this.listProfiles();
    if (profiles.length === 0) {
      return null;
    }

    if (preference === 'unrestricted') {
      const unrestricted = profiles.find(profile => {
        const allowedOrigins = profile.settings?.securitySettings?.allowedOrigins;
        return !allowedOrigins || allowedOrigins.length === 0;
      });

      if (unrestricted) {
        return unrestricted;
      }
    }

    return profiles[0];
  }

  public async getDefaultProfileId(
    preference: 'unrestricted' | 'any' = 'unrestricted'
  ): Promise<string | undefined> {
    const profile = await this.getDefaultProfile(preference);
    return profile?.id;
  }

  public async updateProfile(
    profileId: string,
    request: UpdateProfileRequest
  ): Promise<BrowserProfile> {
    await this.ensureInitialized();
    const profile = this.profiles.get(profileId);
    if (!profile) {
      throw new Error(`Profile not found: ${profileId}`);
    }

    // Prevent updates to managed/default profiles
    if (profile.settings?.metadata?.managed || profile.isDefault) {
      throw new Error('Default browser profiles cannot be modified.');
    }

    // Update fields
    if (request.name !== undefined) profile.name = request.name;
    if (request.description !== undefined) profile.description = request.description;
    if (request.settings !== undefined) {
      const mergedSettings = { ...profile.settings, ...request.settings };

      if (request.settings.securitySettings) {
        mergedSettings.securitySettings = {
          ...(profile.settings?.securitySettings || {}),
          ...request.settings.securitySettings,
        };
      }

      if (request.settings.metadata) {
        mergedSettings.metadata = {
          ...(profile.settings?.metadata || {}),
          ...request.settings.metadata,
        };
      }

      profile.settings = this.normalizeSettings(mergedSettings);
    }

    profile.updatedAt = new Date();
    profile.version = (profile.version ?? 1) + 1;

    await this.saveProfile(profile);

    console.log(`✅ [BrowserProfileService] Updated profile: ${profile.name} (${profileId})`);

    return profile;
  }

  public async deleteProfile(profileId: string): Promise<void> {
    await this.ensureInitialized();
    const profile = this.profiles.get(profileId);
    if (!profile) {
      throw new Error(`Profile not found: ${profileId}`);
    }

    if (profile.settings?.metadata?.managed || profile.isDefault) {
      throw new Error('Default browser profiles cannot be deleted.');
    }

    try {
      // Delete from database
      this.profiles.delete(profileId);
      await this.storageManager.delete(this.databaseKey, profileId);
      await this.saveMetadata();

      // Note: Profile directory cleanup is handled by Playwright automatically when sessions close
      console.log(`✅ [BrowserProfileService] Deleted profile: ${profile.name} (${profileId})`);

      this.notifyListeners({
        type: 'profile_deleted',
        profileId,
        profile,
      });
    } catch (error) {
      console.error(`Failed to delete profile ${profileId}:`, error);
      throw error;
    }
  }

  public async markProfileAsUsed(profileId: string): Promise<void> {
    await this.ensureInitialized();
    const profile = this.profiles.get(profileId);
    if (!profile) {
      throw new Error(`Profile not found: ${profileId}`);
    }

    // Mark this profile as active and update last used
    // Note: Multiple profiles can be active simultaneously to support multiple sessions
    profile.isActive = true;
    profile.lastUsed = new Date();
    profile.updatedAt = new Date();

    await this.saveProfile(profile);

    console.log(
      `✅ [BrowserProfileService] Marked profile as used: ${profile.name} (${profileId})`
    );
  }

  public async markProfileAsInactive(profileId: string): Promise<void> {
    await this.ensureInitialized();
    const profile = this.profiles.get(profileId);
    if (!profile) {
      console.warn(
        `⚠️ [BrowserProfileService] Profile not found while marking inactive: ${profileId}`
      );
      return;
    }

    if (!profile.isActive) {
      return;
    }

    profile.isActive = false;
    profile.updatedAt = new Date();
    const stats = this.ensureUsageStats(profile);
    stats.activeSessions = 0;

    await this.saveProfile(profile);

    console.log(
      `ℹ️ [BrowserProfileService] Marked profile as inactive: ${profile.name} (${profileId})`
    );
  }

  public getProfileDataDirectory(profileId: string): string {
    void this.ensureInitialized();
    return this.getProfileDataPath(profileId);
  }

  public async recordSessionStart(profileId: string, startedAt?: Date): Promise<void> {
    await this.ensureInitialized();
    const profile = this.profiles.get(profileId);
    if (!profile) {
      console.warn(
        `⚠️ [BrowserProfileService] recordSessionStart: Profile not found (${profileId})`
      );
      return;
    }

    const stats = this.ensureUsageStats(profile);
    stats.totalSessions += 1;
    stats.activeSessions += 1;
    stats.lastSessionStartedAt = startedAt ?? new Date();

    profile.usageStats = stats;
    profile.isActive = true;
    profile.updatedAt = new Date();

    await this.saveProfile(profile);
  }

  public async recordSessionEnd(profileId: string, endedAt?: Date): Promise<void> {
    await this.ensureInitialized();
    const profile = this.profiles.get(profileId);
    if (!profile) {
      console.warn(`⚠️ [BrowserProfileService] recordSessionEnd: Profile not found (${profileId})`);
      return;
    }

    const stats = this.ensureUsageStats(profile);
    stats.activeSessions = Math.max(0, stats.activeSessions - 1);
    stats.completedSessions += 1;
    if (stats.completedSessions > stats.totalSessions) {
      stats.totalSessions = stats.completedSessions;
    }
    stats.lastSessionEndedAt = endedAt ?? new Date();

    profile.usageStats = stats;
    profile.isActive = stats.activeSessions > 0;
    profile.updatedAt = new Date();

    await this.saveProfile(profile);
  }

  /**
   * Clone a browser profile's data to a temporary directory for isolated sessions
   * Only copies essential data: cookies, localStorage, session storage, etc.
   */
  public async cloneProfileData(profileId: string, targetPath: string): Promise<void> {
    await this.ensureInitialized();

    const profile = this.profiles.get(profileId);
    if (!profile) {
      throw new Error(`Browser profile not found: ${profileId}`);
    }

    const sourcePath = this.getProfileDataPath(profileId);
    const browserDataSource = `${sourcePath}/browser-data`;

    // Import filesystem modules
    const fs = await import('fs');
    const path = await import('path');

    // Ensure target directory exists
    await fs.promises.mkdir(targetPath, { recursive: true });

    // Check if source profile has been used (has browser-data directory)
    const hasData = fs.existsSync(browserDataSource);
    if (!hasData) {
      console.log(
        `ℹ️ [BrowserProfileService] Profile ${profileId} has no data to clone, creating empty fork`
      );
      return;
    }

    console.log(
      `📋 [BrowserProfileService] Cloning profile data from ${browserDataSource} to ${targetPath}`
    );

    // Copy essential Chrome profile data (cookies, storage, etc.)
    const essentialFiles = [
      'Cookies',
      'Cookies-journal',
      'Local Storage',
      'Session Storage',
      'IndexedDB',
      'Service Worker',
      'databases',
      'Local Extension Settings',
      'Preferences',
      'Secure Preferences',
    ];

    for (const item of essentialFiles) {
      const sourcePath = path.join(browserDataSource, item);
      const targetPath_item = path.join(targetPath, item);

      if (!fs.existsSync(sourcePath)) {
        continue; // Skip if source doesn't exist
      }

      try {
        const stats = await fs.promises.stat(sourcePath);
        if (stats.isDirectory()) {
          // Recursively copy directory
          await this.copyDirectoryRecursive(sourcePath, targetPath_item);
        } else {
          // Copy file
          await fs.promises.copyFile(sourcePath, targetPath_item);
        }
        console.log(`  ✓ Copied: ${item}`);
      } catch (error) {
        console.warn(`  ⚠️ Failed to copy ${item}:`, error);
        // Continue with other files even if one fails
      }
    }

    console.log(`✅ [BrowserProfileService] Profile data cloned successfully`);
  }

  /**
   * Recursively copy a directory
   */
  private async copyDirectoryRecursive(source: string, target: string): Promise<void> {
    const fs = await import('fs');
    const path = await import('path');

    await fs.promises.mkdir(target, { recursive: true });

    const entries = await fs.promises.readdir(source, { withFileTypes: true });

    for (const entry of entries) {
      const sourcePath = path.join(source, entry.name);
      const targetPath = path.join(target, entry.name);

      if (entry.isDirectory()) {
        await this.copyDirectoryRecursive(sourcePath, targetPath);
      } else {
        await fs.promises.copyFile(sourcePath, targetPath);
      }
    }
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
