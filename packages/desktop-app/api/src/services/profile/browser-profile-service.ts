import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { inject, injectable } from 'tsyringe';

import { FileStorageManager } from '../core/file-storage-manager';
import {
  DEFAULT_BROWSER_PROFILE_IDS,
  MANAGED_BROWSER_PROFILE_DEFINITIONS,
  type BrowserProfileMetadataDefinition,
  type BrowserProfileSettingsDefinition,
  type BrowserSecuritySettingsDefinition,
  ManagedBrowserProfileDefinition,
} from './defaults';

const PROFILE_DIRECTORY_EXCLUDES = new Set([
  'Crashpad',
  'GPUCache',
  'GrShaderCache',
  'ShaderCache',
  'VideoDecodeStats',
  'Code Cache',
  'Service Worker/CacheStorage',
  'Service Worker/ScriptCache',
  'Service Worker/Database',
  'BrowserMetrics',
  'Media Cache',
  'WebRTC Logs',
  'Application Cache',
  'BrowserMetrics-spare.pma',
  'Network Action Predictor',
  'OptimizationGuide',
  'OptimizationHints',
  'OriginTrials',
  'Platform Notifications',
]);

const USER_DATA_ROOT_COPY_ITEMS = [
  'Local State',
  'Local State-journal',
  'First Run',
  'Origin Bound Certs',
  'SSLErrorAssistant',
  'TransportSecurity',
] as const;

interface UserChromePaths {
  userDataDir: string;
  profileDir: string;
  profileName: string;
}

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

@injectable()
export class BrowserProfileService {
  private readonly databaseKey = 'browser-profiles';
  private readonly metadataKey = '__metadata__';
  private profiles: Map<string, BrowserProfile> = new Map();
  private profileUpdateListeners: ((eventData: any) => void)[] = [];
  private initializationPromise: Promise<void> | null = null;

  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
    // Kick off async initialization without blocking constructor
    void this.ensureInitialized();
  }

  private getProfileDataPath(profileId: string): string {
    return this.storageManager.getFullFilePath(['browser-profiles', 'profiles', profileId], { ensureDirectory: true });
  }

  private getProfileMetadataPath(profileId: string): string {
    return this.storageManager.getFullFilePath(['browser-profiles', 'profiles', profileId, 'profile.json'], { ensureParent: true });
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

          const profile: BrowserProfile = {
            ...storedProfile,
            createdAt: new Date(storedProfile.createdAt),
            updatedAt: new Date(storedProfile.updatedAt),
            lastUsed: storedProfile.lastUsed ? new Date(storedProfile.lastUsed) : undefined
          };

          profile.version = typeof storedProfile.version === 'number' ? storedProfile.version : 1;
          profile.isDefault = profile.settings?.metadata?.managed === true;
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
        lastUpdated: new Date().toISOString()
      };

      await this.storageManager.put(this.databaseKey, this.metadataKey, metadata);
    } catch (error) {
      console.error('Failed to save browser profiles metadata:', error);
      throw error;
    }
  }

  private async saveProfile(profile: BrowserProfile): Promise<void> {
    try {
      profile.isDefault = profile.settings?.metadata?.managed === true;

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
        version: profile.version ?? 1
      };

      await this.storageManager.put(this.databaseKey, profile.id, serializedProfile);

      // Ensure a dedicated directory exists for external integrations (e.g., Playwright)
      this.getProfileDataPath(profile.id);

      this.profiles.set(profile.id, profile);
      await this.saveMetadata();

      this.notifyListeners({
        type: 'profile_updated',
        profileId: profile.id,
        profile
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
      totalSessions: typeof raw?.totalSessions === 'number' ? raw.totalSessions : Number(raw?.totalSessions) || 0,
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
      settings: request.settings || {}
    };

    await this.saveProfile(profile);
    this.profiles.set(profileId, profile);

    console.log(`✅ [BrowserProfileService] Created profile: ${profile.name} (${profileId})`);

    this.notifyListeners({
      type: 'profile_created',
      profileId: profile.id,
      profile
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

  public async listProfiles(): Promise<BrowserProfile[]> {
    await this.ensureInitialized();
    return Array.from(this.profiles.values()).sort((a, b) =>
      b.updatedAt.getTime() - a.updatedAt.getTime()
    );
  }

  /**
   * Get a fallback browser profile when an agent does not have one configured.
   * Prefers unrestricted profiles (no allowedOrigins) to ensure full web access.
   */
  public async getDefaultProfile(preference: 'unrestricted' | 'any' = 'unrestricted'): Promise<BrowserProfile | null> {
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

  public async getDefaultProfileId(preference: 'unrestricted' | 'any' = 'unrestricted'): Promise<string | undefined> {
    const profile = await this.getDefaultProfile(preference);
    return profile?.id;
  }

  public async updateProfile(profileId: string, request: UpdateProfileRequest): Promise<BrowserProfile> {
    await this.ensureInitialized();
    const profile = this.profiles.get(profileId);
    if (!profile) {
      throw new Error(`Profile not found: ${profileId}`);
    }

    // Update fields
    if (request.name !== undefined) profile.name = request.name;
    if (request.description !== undefined) profile.description = request.description;
    if (request.settings !== undefined) {
      const mergedSettings = { ...profile.settings, ...request.settings };

      if (request.settings.securitySettings) {
        mergedSettings.securitySettings = {
          ...(profile.settings?.securitySettings || {}),
          ...request.settings.securitySettings
        };
      }

      if (request.settings.metadata) {
        mergedSettings.metadata = {
          ...(profile.settings?.metadata || {}),
          ...request.settings.metadata
        };
      }

      profile.settings = mergedSettings;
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
        profile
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

    console.log(`✅ [BrowserProfileService] Marked profile as used: ${profile.name} (${profileId})`);
  }

  public async markProfileAsInactive(profileId: string): Promise<void> {
    await this.ensureInitialized();
    const profile = this.profiles.get(profileId);
    if (!profile) {
      console.warn(`⚠️ [BrowserProfileService] Profile not found while marking inactive: ${profileId}`);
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

    console.log(`ℹ️ [BrowserProfileService] Marked profile as inactive: ${profile.name} (${profileId})`);
  }


  public getProfileDataDirectory(profileId: string): string {
    void this.ensureInitialized();
    return this.getProfileDataPath(profileId);
  }

  public async recordSessionStart(profileId: string, startedAt?: Date): Promise<void> {
    await this.ensureInitialized();
    const profile = this.profiles.get(profileId);
    if (!profile) {
      console.warn(`⚠️ [BrowserProfileService] recordSessionStart: Profile not found (${profileId})`);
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
    const browserDataSource = path.join(sourcePath, 'browser-data');

    await fs.promises.mkdir(targetPath, { recursive: true });

    let hasData = this.directoryHasChromeArtifacts(browserDataSource);

    if (!hasData && this.isNoSandboxProfile(profileId)) {
      hasData = await this.seedProfileFromUserChrome(profileId, browserDataSource);
    }

    if (!hasData) {
      console.log(
        `ℹ️ [BrowserProfileService] Profile ${profileId} has no stored data to clone; using fresh profile`
      );
      return;
    }

    console.log(
      `📋 [BrowserProfileService] Cloning profile data from ${browserDataSource} to ${targetPath}`
    );

    await this.copyChromeProfileArtifacts(browserDataSource, targetPath);

    console.log(`✅ [BrowserProfileService] Profile data cloned successfully`);
  }

  /**
   * Recursively copy a directory
   */
  private async copyDirectoryRecursive(source: string, target: string): Promise<void> {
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

  private isNoSandboxProfile(profileId: string): boolean {
    if (profileId === DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX) {
      return true;
    }

    const profile = this.profiles.get(profileId);
    const slug = profile?.settings?.metadata?.slug;
    return slug === 'global';
  }

  private directoryHasChromeArtifacts(directory: string): boolean {
    if (!fs.existsSync(directory)) {
      return false;
    }

    try {
      const entries = fs.readdirSync(directory);
      return entries.length > 0;
    } catch {
      return false;
    }
  }

  private async copyChromeProfileArtifacts(sourceDir: string, targetDir: string): Promise<void> {
    await fs.promises.mkdir(targetDir, { recursive: true });

    let copiedAny = false;

    for (const item of USER_DATA_ROOT_COPY_ITEMS) {
      const sourcePath = path.join(sourceDir, item);
      const destinationPath = path.join(targetDir, item);
      copiedAny = (await this.copyChromeArtifact(sourcePath, destinationPath, item)) || copiedAny;
    }

    const profileDirectories = await this.getStoredProfileDirectories(sourceDir);
    if (profileDirectories.length === 0) {
      console.warn(
        `⚠️ [BrowserProfileService] No stored Chrome profile directories found in ${sourceDir}`
      );
      const fallbackProfileDir = path.join(targetDir, 'Default');
      const fallbackCopied = await this.copySelectedProfileArtifacts(
        sourceDir,
        fallbackProfileDir,
        'Default'
      );

      if (fallbackCopied) {
        console.log(
          `ℹ️ [BrowserProfileService] Applied legacy profile layout fallback when cloning Chrome profile`
        );
      } else if (!copiedAny) {
        console.warn(
          `⚠️ [BrowserProfileService] No root-level Chrome artifacts were copied either; cloned profile will be empty`
        );
      }
      return;
    }

    const selectedProfile = profileDirectories[0];
    console.log(
      `🎯 [BrowserProfileService] Using stored Chrome profile folder "${selectedProfile}" for cloning`
    );

    const sourceProfileDir = path.join(sourceDir, selectedProfile);
    const targetProfileDir = path.join(targetDir, selectedProfile);
    const profileCopied = await this.copySelectedProfileArtifacts(
      sourceProfileDir,
      targetProfileDir,
      selectedProfile
    );

    if (!profileCopied && !copiedAny) {
      console.warn(
        `⚠️ [BrowserProfileService] Unable to copy any artifacts from stored profile ${selectedProfile}`
      );
    }
  }

  private async copyChromeArtifact(source: string, destination: string, label: string): Promise<boolean> {
    if (!fs.existsSync(source)) {
      return false;
    }

    try {
      const stats = await fs.promises.stat(source);
      if (stats.isDirectory()) {
        await fs.promises.rm(destination, { recursive: true, force: true }).catch(() => {
          // Ignore removal errors; destination may not exist yet
        });
        await this.copyDirectoryRecursive(source, destination);
      } else {
        await fs.promises.mkdir(path.dirname(destination), { recursive: true });
        await fs.promises.rm(destination, { force: true }).catch(() => {
          // Ignore removal errors
        });
        await fs.promises.copyFile(source, destination);
      }
      const friendlyLabel = label || path.basename(destination);
      console.log(`  ✓ Copied: ${friendlyLabel}`);
      return true;
    } catch (error) {
      const friendlyLabel = label || path.basename(destination);
      console.warn(`  ⚠️ Failed to copy ${friendlyLabel}:`, error);
      return false;
    }
  }

  private async copySelectedProfileArtifacts(
    sourceProfileDir: string,
    targetProfileDir: string,
    profileName: string
  ): Promise<boolean> {
    await fs.promises.mkdir(targetProfileDir, { recursive: true });

    let copiedAnything = false;

    copiedAnything =
      (await this.copyDirectoryWithFilters(sourceProfileDir, targetProfileDir, '')) || copiedAnything;

    return copiedAnything;
  }

  private async copyDirectoryWithFilters(
    sourceDir: string,
    targetDir: string,
    baseLabel: string
  ): Promise<boolean> {
    await fs.promises.mkdir(targetDir, { recursive: true });

    let copied = false;

    try {
      const entries = await fs.promises.readdir(sourceDir, { withFileTypes: true });

      for (const entry of entries) {
        const entryName = entry.name;
        const sourcePath = path.join(sourceDir, entryName);
        const destinationPath = path.join(targetDir, entryName);
        const relativePath = baseLabel ? `${baseLabel}/${entryName}` : entryName;
        const entryLabel = relativePath;

        if (this.shouldExcludeProfileArtifact(entryLabel)) {
          continue;
        }

        if (entry.isDirectory()) {
          copied =
            (await this.copyDirectoryWithFilters(sourcePath, destinationPath, entryLabel)) || copied;
        } else if (entry.isFile()) {
          copied =
            (await this.copyChromeArtifact(sourcePath, destinationPath, entryLabel)) || copied;
        }
      }
    } catch (error) {
      console.warn(
        `⚠️ [BrowserProfileService] Failed to copy directory ${sourceDir} (label: ${baseLabel}):`,
        error
      );
    }

    return copied;
  }

  private shouldExcludeProfileArtifact(relativePath: string): boolean {
    if (!relativePath) {
      return false;
    }

    const normalized = relativePath.replace(/\\/g, '/');
    const segments = normalized.split('/');
    const leaf = segments[segments.length - 1] ?? normalized;

    if (PROFILE_DIRECTORY_EXCLUDES.has(normalized)) {
      return true;
    }

    if (PROFILE_DIRECTORY_EXCLUDES.has(leaf)) {
      return true;
    }

    // Check for prefix matches (e.g., "Service Worker/" entries)
    for (const excluded of PROFILE_DIRECTORY_EXCLUDES) {
      if (normalized.startsWith(`${excluded}/`)) {
        return true;
      }
    }

    return false;
  }

  private async getStoredProfileDirectories(sourceDir: string): Promise<string[]> {
    if (!fs.existsSync(sourceDir)) {
      return [];
    }

    try {
      const entries = await fs.promises.readdir(sourceDir, { withFileTypes: true });
      const directoryNames = entries.filter(entry => entry.isDirectory()).map(entry => entry.name);
      return this.sortProfileNames(directoryNames);
    } catch (error) {
      console.warn(
        `⚠️ [BrowserProfileService] Failed to enumerate stored Chrome profiles in ${sourceDir}:`,
        error
      );
      return [];
    }
  }

  private sortProfileNames(names: string[]): string[] {
    const weight = (name: string): number => {
      if (name === 'Default') {
        return -1;
      }

      const profileMatch = /^Profile (\d+)$/.exec(name);
      if (profileMatch) {
        return parseInt(profileMatch[1], 10);
      }

      return Number.MAX_SAFE_INTEGER;
    };

    return [...names].sort((a, b) => {
      const weightDiff = weight(a) - weight(b);
      if (weightDiff !== 0) {
        return weightDiff;
      }
      return a.localeCompare(b);
    });
  }

  private getUserChromeProfilePaths(): UserChromePaths | null {
    const home = os.homedir();
    if (!home) {
      return null;
    }

    const platform = process.platform;
    const userDataCandidates: string[] = [];

    if (platform === 'darwin') {
      userDataCandidates.push(
        path.join(home, 'Library', 'Application Support', 'Google', 'Chrome'),
        path.join(home, 'Library', 'Application Support', 'Google', 'Chrome Beta'),
        path.join(home, 'Library', 'Application Support', 'Chromium')
      );
    } else if (platform === 'win32') {
      const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
      userDataCandidates.push(
        path.join(localAppData, 'Google', 'Chrome', 'User Data'),
        path.join(localAppData, 'Google', 'Chrome Beta', 'User Data'),
        path.join(localAppData, 'Chromium', 'User Data')
      );
    } else {
      const configRoot = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
      userDataCandidates.push(
        path.join(configRoot, 'google-chrome'),
        path.join(configRoot, 'google-chrome-beta'),
        path.join(configRoot, 'chromium'),
        path.join(configRoot, 'chromium-browser')
      );
    }

    for (const userDataDir of userDataCandidates) {
      if (!fs.existsSync(userDataDir)) {
        continue;
      }

      try {
        const entries = fs.readdirSync(userDataDir, { withFileTypes: true });
        const directoryNames = entries
          .filter(entry => entry.isDirectory())
          .map(entry => entry.name);
        const sortedProfileNames = this.sortProfileNames(directoryNames);

        for (const profileName of sortedProfileNames) {
          const profileDir = path.join(userDataDir, profileName);
          const preferencesPath = path.join(profileDir, 'Preferences');

          if (fs.existsSync(profileDir) && fs.existsSync(preferencesPath)) {
            return { userDataDir, profileDir, profileName };
          }
        }
      } catch (error) {
        console.warn(
          `⚠️ [BrowserProfileService] Unable to inspect Chrome user data directory ${userDataDir}:`,
          error
        );
      }
    }

    return null;
  }

  private async seedProfileFromUserChrome(profileId: string, destinationDir: string): Promise<boolean> {
    const chromePaths = this.getUserChromeProfilePaths();
    if (!chromePaths) {
      console.warn(
        `⚠️ [BrowserProfileService] Unable to locate user Chrome profile for seeding ${profileId}`
      );
      return false;
    }

    const { userDataDir, profileDir, profileName } = chromePaths;
    console.log(
      `📦 [BrowserProfileService] Seeding ${profileId} from user Chrome profile "${profileName}" at ${profileDir}`
    );

    await fs.promises.mkdir(destinationDir, { recursive: true });

    const storedProfileDir = path.join(destinationDir, profileName);
    const profileCopied = await this.copySelectedProfileArtifacts(
      profileDir,
      storedProfileDir,
      profileName
    );

    let copied = profileCopied;

    for (const item of USER_DATA_ROOT_COPY_ITEMS) {
      const sourcePath = path.join(userDataDir, item);
      if (!fs.existsSync(sourcePath)) {
        continue;
      }

      const destinationPath = path.join(destinationDir, item);
      copied = (await this.copyChromeArtifact(sourcePath, destinationPath, item)) || copied;
    }

    if (!copied) {
      console.warn(
        `⚠️ [BrowserProfileService] No transferable data found in user Chrome profile (${profileDir})`
      );
    }

    return copied;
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
    const existingByNameEntry = Array.from(this.profiles.entries()).find(([, profile]) =>
      profile.name?.toLowerCase() === normalizedName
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
      const needsUpdate =
        existingById.name !== definition.name ||
        existingById.description !== definition.description ||
        metadata.slug !== definition.slug ||
        metadata.managed !== true ||
        JSON.stringify(existingSecurity.allowedOrigins || []) !== JSON.stringify(definitionSecurity.allowedOrigins || []);

      if (!needsUpdate) {
        return;
      }
    }

    const existingMetadata = (baseProfile?.settings?.metadata || {}) as BrowserProfileMetadataDefinition & Record<string, unknown>;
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

    const managedProfile: BrowserProfile = {
      id: definition.id,
      name: definition.name,
      description: definition.description,
      createdAt: baseProfile?.createdAt || now,
      updatedAt: now,
      lastUsed: baseProfile?.lastUsed,
      isActive: baseProfile?.isActive ?? false,
      isDefault: true,
      version: baseProfile
        ? (baseProfile.version ?? 1) + 1
        : definition.version ?? 1,
      settings: {
        ...(baseProfile?.settings || {}),
        ...definitionSettingsRest,
        securitySettings: {
          ...definitionSecurity,
        },
        metadata: mergedMetadata,
      },
    };

    // Remove legacy profile with different ID to avoid duplicates
    if (!existingById && existingByNameEntry && existingByNameEntry[0] !== definition.id) {
      const [legacyId] = existingByNameEntry;
      this.profiles.delete(legacyId);
      await this.storageManager.delete(this.databaseKey, legacyId);
    }

    await this.saveProfile(managedProfile);
    this.profiles.set(managedProfile.id, managedProfile);
  }
}
