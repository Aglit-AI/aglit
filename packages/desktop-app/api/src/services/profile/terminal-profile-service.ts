import { Provider } from '@aglit-ai/types';
import { randomUUID } from 'crypto';
import { inject, singleton } from 'tsyringe';

import { FileStorageManager } from '../core/file-storage-manager';
import {
  DEFAULT_TERMINAL_ALLOWED_COMMANDS,
  DEFAULT_TERMINAL_ALLOWED_READ_DIRECTORIES,
  DEFAULT_TERMINAL_ALLOWED_WRITE_DIRECTORIES,
  MANAGED_TERMINAL_PROFILE_DEFINITIONS,
  ManagedTerminalProfileDefinition,
  TerminalProfileMetadataDefinition,
  TerminalSecuritySettingsDefinition,
} from './defaults';

export type LLMProvider = Provider | 'default';

export interface TerminalSecuritySettings extends TerminalSecuritySettingsDefinition {
  workingDirectory?: string; // Starting directory
  environmentVariables?: { [key: string]: string }; // Custom environment variables
}

export interface TerminalProfile {
  id: string;
  name: string;
  description: string;
  createdAt: Date;
  updatedAt: Date;
  lastUsed?: Date;
  isActive: boolean;
  isDefault?: boolean;
  version?: number;
  settings: {
    securitySettings?: TerminalSecuritySettings;
    metadata?: {
      managed?: boolean;
      slug?: string;
      categories?: string[];
    };
    // Future extensibility for profile-specific settings
    [key: string]: any;
  };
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

export interface CreateTerminalProfileRequest {
  name: string;
  description?: string;
  settings?: { [key: string]: any };
}

export interface UpdateTerminalProfileRequest {
  name?: string;
  description?: string;
  settings?: { [key: string]: any };
}

import { BaseProfileService, ProfileResource } from './base-profile-service';

/**
 * Terminal-specific resource tracked for terminal/container profiles.
 */
export interface TerminalProfileResource extends ProfileResource {
  /** Working directory of the terminal */
  workingDirectory?: string;
  /** Shell being used (e.g., bash, zsh) */
  shell?: string;
  /** Whether the terminal is currently active */
  isActive?: boolean;
}

const DEFAULT_ALLOWED_READ_DIRECTORIES = [...DEFAULT_TERMINAL_ALLOWED_READ_DIRECTORIES];
const DEFAULT_ALLOWED_WRITE_DIRECTORIES = [...DEFAULT_TERMINAL_ALLOWED_WRITE_DIRECTORIES];
const DEFAULT_ALLOWED_COMMANDS = [...DEFAULT_TERMINAL_ALLOWED_COMMANDS];

const MANAGED_TERMINAL_PROFILES = MANAGED_TERMINAL_PROFILE_DEFINITIONS;

const DEPRECATED_TERMINAL_PROFILE_NAMES = ['Default Global'];

@singleton()
export class TerminalProfileService extends BaseProfileService<TerminalProfileResource> {
  protected readonly resourceTypeName = 'Terminal';

  private readonly databaseKey = 'terminal-profiles';
  private readonly metadataKey = '__metadata__';
  private readonly activeResourcesKey = 'active-resources';
  private profiles: Map<string, TerminalProfile> = new Map();
  private profileUpdateListeners: ((eventData: any) => void)[] = [];
  private initializationPromise: Promise<void> | null = null;

  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
    super();
    // Load persisted active resources first
    this.loadActiveResources();
    void this.ensureInitialized();
  }

  /**
   * Get the file path for persisting active terminal resources.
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
        cat => !TerminalProfileService.RESERVED_CATEGORIES.map(r => r.toLowerCase()).includes(cat)
      );
    return filtered.length > 0 ? filtered : undefined;
  }

  private async ensureInitialized(): Promise<void> {
    if (!this.initializationPromise) {
      this.initializationPromise = this.initialize();
    }
    return this.initializationPromise;
  }

  private sanitizePortMappings(
    mappings?: Array<{ hostPort?: unknown; containerPort?: unknown; protocol?: unknown }>
  ): Array<{ hostPort: number; containerPort: number; protocol: 'tcp' | 'udp' }> {
    if (!Array.isArray(mappings)) {
      return [];
    }

    const normalized: Array<{ hostPort: number; containerPort: number; protocol: 'tcp' | 'udp' }> =
      [];

    for (const entry of mappings) {
      if (!entry) {
        continue;
      }

      const hostPort = Number((entry as { hostPort?: unknown }).hostPort);
      const containerPort = Number((entry as { containerPort?: unknown }).containerPort);
      if (!Number.isFinite(hostPort) || !Number.isFinite(containerPort)) {
        continue;
      }

      const protocolValue = String(
        (entry as { protocol?: unknown }).protocol ?? 'tcp'
      ).toLowerCase();
      const protocol: 'tcp' | 'udp' = protocolValue === 'udp' ? 'udp' : 'tcp';
      normalized.push({ hostPort, containerPort, protocol });
    }

    const unique = new Map<
      string,
      { hostPort: number; containerPort: number; protocol: 'tcp' | 'udp' }
    >();
    for (const mapping of normalized) {
      const key = `${mapping.protocol}:${mapping.hostPort}:${mapping.containerPort}`;
      if (!unique.has(key)) {
        unique.set(key, mapping);
      }
    }

    return Array.from(unique.values()).sort((a, b) => {
      if (a.hostPort !== b.hostPort) {
        return a.hostPort - b.hostPort;
      }
      if (a.containerPort !== b.containerPort) {
        return a.containerPort - b.containerPort;
      }
      return a.protocol.localeCompare(b.protocol);
    });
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

          if (storedProfile.defaultWorkingDirectory) {
            storedProfile.settings = storedProfile.settings || {};
            storedProfile.settings.securitySettings = {
              ...(storedProfile.settings.securitySettings || {}),
              workingDirectory: storedProfile.defaultWorkingDirectory,
            };
            delete storedProfile.defaultWorkingDirectory;
          }

          if (storedProfile.settings?.securitySettings) {
            const security = storedProfile.settings.securitySettings;
            const profileName =
              typeof storedProfile.name === 'string' ? storedProfile.name.toLowerCase() : '';
            if (
              security.allowedCommands?.length === 1 &&
              security.allowedCommands[0] === '*' &&
              profileName.includes('secure terminal')
            ) {
              security.allowedCommands = [...DEFAULT_ALLOWED_COMMANDS];
            }

            if (!security.allowedCommands || security.allowedCommands.length === 0) {
              security.allowedCommands = [...DEFAULT_ALLOWED_COMMANDS];
            }

            security.containerRuntime =
              security.containerRuntime === 'docker' ? 'docker' : 'podman';

            const normalizeList = (values?: string[], fallback?: string[]): string[] => {
              const list = Array.isArray(values) ? values.filter(Boolean) : [];
              const normalized = list.length
                ? Array.from(new Set(list))
                : fallback
                  ? [...fallback]
                  : [];

              const ensureSessionEntries = new Set(normalized);
              ensureSessionEntries.add('${session}');
              ensureSessionEntries.add('${session_tools}');

              return Array.from(ensureSessionEntries);
            };

            const readDirectories = normalizeList(
              security.allowedReadDirectories,
              DEFAULT_ALLOWED_READ_DIRECTORIES
            );
            const writeDirectories = normalizeList(
              security.allowedWriteDirectories,
              DEFAULT_ALLOWED_WRITE_DIRECTORIES
            );
            security.allowedReadDirectories = readDirectories;
            security.allowedWriteDirectories = writeDirectories;
            security.containerRuntime =
              security.containerRuntime === 'docker' ? 'docker' : 'podman';

            security.portMappings = this.sanitizePortMappings(security.portMappings);
            security.networkAccess = security.networkAccess ?? 'proxy';
          }

          // Helper to safely parse dates, returning current time for invalid values
          const safeParseDate = (value: unknown): Date => {
            if (!value) return new Date();
            const date = new Date(value as string | number);
            return Number.isNaN(date.getTime()) ? new Date() : date;
          };

          const profile: TerminalProfile = {
            ...storedProfile,
            createdAt: safeParseDate(storedProfile.createdAt),
            updatedAt: safeParseDate(storedProfile.updatedAt),
            lastUsed: storedProfile.lastUsed ? safeParseDate(storedProfile.lastUsed) : undefined,
          };

          profile.version = typeof storedProfile.version === 'number' ? storedProfile.version : 1;
          profile.isDefault = profile.settings?.metadata?.managed === true;

          this.profiles.set(profileId, profile);
        } catch (error) {
          console.error(`Failed to load terminal profile ${profileId}:`, error);
        }
      }

      console.log(`✅ [TerminalProfileService] Loaded ${this.profiles.size} terminal profiles`);
    } catch (error) {
      console.error('Failed to load terminal profiles:', error);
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
      console.error('Failed to save terminal profiles metadata:', error);
      throw error;
    }
  }

  private getProfileDirectory(profileId: string): string {
    return this.storageManager.getFullFilePath(['terminal-profiles', 'profiles', profileId], {
      ensureDirectory: true,
    });
  }

  private async saveProfile(profile: TerminalProfile): Promise<void> {
    try {
      profile.isDefault = profile.settings?.metadata?.managed === true;

      const serializedProfile = {
        ...profile,
        createdAt: profile.createdAt.toISOString(),
        updatedAt: profile.updatedAt.toISOString(),
        lastUsed: profile.lastUsed ? profile.lastUsed.toISOString() : undefined,
        version: profile.version ?? 1,
      };

      await this.storageManager.put(this.databaseKey, profile.id, serializedProfile);

      this.getProfileDirectory(profile.id);

      this.profiles.set(profile.id, profile);
      await this.saveMetadata();

      this.notifyListeners({
        type: 'profile_updated',
        profileId: profile.id,
        profile,
      });
    } catch (error) {
      console.error(`Failed to save terminal profile ${profile.id}:`, error);
      throw error;
    }
  }

  private notifyListeners(eventData: any): void {
    for (const listener of this.profileUpdateListeners) {
      try {
        listener(eventData);
      } catch (error) {
        console.error('Terminal profile update listener error:', error);
      }
    }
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

  public async createProfile(request: CreateTerminalProfileRequest): Promise<TerminalProfile> {
    await this.ensureInitialized();

    const profileId = this.generateProfileId(request.name);
    const now = new Date();

    const profile: TerminalProfile = {
      id: profileId,
      name: request.name,
      description: request.description || '',
      createdAt: now,
      updatedAt: now,
      isActive: false,
      isDefault: false,
      version: 1,
      settings: request.settings || {},
    };

    const defaultWorkingDirectory = (request as any).defaultWorkingDirectory as string | undefined;
    if (defaultWorkingDirectory && !profile.settings?.securitySettings?.workingDirectory) {
      profile.settings = profile.settings || {};
      profile.settings.securitySettings = {
        ...(profile.settings.securitySettings || {}),
        workingDirectory: defaultWorkingDirectory,
      };
    }

    if (profile.settings?.securitySettings) {
      const profileName = profile.name.toLowerCase();
      if (
        profileName.includes('secure terminal') &&
        profile.settings.securitySettings.allowedCommands?.length === 1 &&
        profile.settings.securitySettings.allowedCommands[0] === '*'
      ) {
        profile.settings.securitySettings.allowedCommands = [...DEFAULT_ALLOWED_COMMANDS];
      }

      if (
        !profile.settings.securitySettings.allowedCommands ||
        profile.settings.securitySettings.allowedCommands.length === 0
      ) {
        profile.settings.securitySettings.allowedCommands = [...DEFAULT_ALLOWED_COMMANDS];
      }

      const normalizeList = (values?: string[], fallback?: string[]): string[] => {
        const list = Array.isArray(values) ? values.filter(Boolean) : [];
        const normalized = list.length ? Array.from(new Set(list)) : fallback ? [...fallback] : [];

        const ensureSessionEntries = new Set(normalized);
        ensureSessionEntries.add('${session}');
        ensureSessionEntries.add('${session_tools}');

        return Array.from(ensureSessionEntries);
      };

      const readDirectories = normalizeList(
        profile.settings.securitySettings.allowedReadDirectories,
        DEFAULT_ALLOWED_READ_DIRECTORIES
      );
      const writeDirectories = normalizeList(
        profile.settings.securitySettings.allowedWriteDirectories,
        DEFAULT_ALLOWED_WRITE_DIRECTORIES
      );
      profile.settings.securitySettings.allowedReadDirectories = readDirectories;
      profile.settings.securitySettings.allowedWriteDirectories = writeDirectories;
      profile.settings.securitySettings.containerRuntime =
        profile.settings.securitySettings.containerRuntime || 'podman';

      profile.settings.securitySettings.portMappings = this.sanitizePortMappings(
        profile.settings.securitySettings.portMappings as Array<{
          hostPort?: unknown;
          containerPort?: unknown;
          protocol?: unknown;
        }>
      );
      profile.settings.securitySettings.networkAccess =
        profile.settings.securitySettings.networkAccess ?? 'proxy';
    }

    // Strip reserved categories from user-created profiles
    if (profile.settings?.metadata?.categories) {
      profile.settings.metadata.categories = this.stripReservedCategories(
        profile.settings.metadata.categories
      );
    }

    await this.saveProfile(profile);
    this.profiles.set(profileId, profile);

    console.log(
      `✅ [TerminalProfileService] Created terminal profile: ${profile.name} (${profileId})`
    );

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
        .replace(/^-+|-+$/g, '') || 'terminal-profile';

    let candidate: string;
    do {
      candidate = `${sanitizedBase}-${randomUUID()}`;
    } while (this.profiles.has(candidate));

    return candidate;
  }

  public async getProfile(profileId: string): Promise<TerminalProfile | null> {
    await this.ensureInitialized();
    return this.profiles.get(profileId) || null;
  }

  public async upsertImportedProfile(
    definition: {
      id: string;
      name?: string;
      description?: string;
      version?: number;
      settings?: TerminalProfile['settings'];
    },
    options: {
      targetId?: string;
      nameOverride?: string;
      importSource: NonNullable<TerminalProfile['importSource']>;
    }
  ): Promise<TerminalProfile> {
    await this.ensureInitialized();

    const targetId = options.targetId ?? definition.id;
    if (!targetId) {
      throw new Error('targetId is required to import a terminal profile');
    }

    const existing = this.profiles.get(targetId) ?? null;
    const now = new Date();
    const mergedSettings = {
      ...(existing?.settings || {}),
      ...(definition.settings || {}),
    };

    const profile: TerminalProfile = {
      id: targetId,
      name: options.nameOverride ?? definition.name ?? existing?.name ?? 'Terminal Profile',
      description: definition.description ?? existing?.description ?? '',
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      lastUsed: existing?.lastUsed,
      isActive: existing?.isActive ?? false,
      isDefault: false,
      version: definition.version ?? existing?.version ?? 1,
      settings: mergedSettings,
      importSource: options.importSource,
    };

    await this.saveProfile(profile);
    return profile;
  }

  public async listProfiles(): Promise<TerminalProfile[]> {
    await this.ensureInitialized();
    return Array.from(this.profiles.values()).sort(
      (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()
    );
  }

  public async updateProfile(
    profileId: string,
    request: UpdateTerminalProfileRequest
  ): Promise<TerminalProfile> {
    await this.ensureInitialized();

    const profile = this.profiles.get(profileId);
    if (!profile) {
      throw new Error(`Profile not found: ${profileId}`);
    }

    // Prevent updates to managed/default profiles
    if (profile.settings?.metadata?.managed || profile.isDefault) {
      throw new Error('Default container profiles cannot be modified.');
    }

    if (request.name !== undefined) profile.name = request.name;
    if (request.description !== undefined) profile.description = request.description;
    if (request.settings !== undefined) {
      const existingSettings = profile.settings || {};
      const incomingSettings = request.settings || {};
      const mergedSettings: any = { ...existingSettings };

      if (incomingSettings.securitySettings) {
        mergedSettings.securitySettings = {
          ...(existingSettings.securitySettings || {}),
          ...incomingSettings.securitySettings,
        };
      }

      for (const [key, value] of Object.entries(incomingSettings)) {
        if (key === 'securitySettings') {
          continue;
        }
        mergedSettings[key] = value;
      }

      profile.settings = mergedSettings;
    }

    if (profile.settings?.securitySettings) {
      const profileName = profile.name.toLowerCase();
      if (
        profileName.includes('secure terminal') &&
        profile.settings.securitySettings.allowedCommands?.length === 1 &&
        profile.settings.securitySettings.allowedCommands[0] === '*'
      ) {
        profile.settings.securitySettings.allowedCommands = [...DEFAULT_ALLOWED_COMMANDS];
      }

      if (
        !profile.settings.securitySettings.allowedCommands ||
        profile.settings.securitySettings.allowedCommands.length === 0
      ) {
        profile.settings.securitySettings.allowedCommands = [...DEFAULT_ALLOWED_COMMANDS];
      }
      const normalizeList = (values?: string[], fallback?: string[]): string[] => {
        const list = Array.isArray(values) ? values.filter(Boolean) : [];
        const normalized = list.length ? Array.from(new Set(list)) : fallback ? [...fallback] : [];

        const ensureSessionEntries = new Set(normalized);
        ensureSessionEntries.add('${session}');
        ensureSessionEntries.add('${session_tools}');

        return Array.from(ensureSessionEntries);
      };

      const readDirectories = normalizeList(
        profile.settings.securitySettings.allowedReadDirectories,
        DEFAULT_ALLOWED_READ_DIRECTORIES
      );
      const writeDirectories = normalizeList(
        profile.settings.securitySettings.allowedWriteDirectories,
        DEFAULT_ALLOWED_WRITE_DIRECTORIES
      );
      profile.settings.securitySettings.allowedReadDirectories = readDirectories;
      profile.settings.securitySettings.allowedWriteDirectories = writeDirectories;
      profile.settings.securitySettings.containerRuntime =
        profile.settings.securitySettings.containerRuntime || 'podman';

      profile.settings.securitySettings.portMappings = this.sanitizePortMappings(
        profile.settings.securitySettings.portMappings as Array<{
          hostPort?: unknown;
          containerPort?: unknown;
          protocol?: unknown;
        }>
      );
      profile.settings.securitySettings.networkAccess =
        profile.settings.securitySettings.networkAccess ?? 'proxy';
    }

    // Strip reserved categories from user-updated profiles
    if (profile.settings?.metadata?.categories) {
      profile.settings.metadata.categories = this.stripReservedCategories(
        profile.settings.metadata.categories
      );
    }

    profile.version = (profile.version ?? 1) + 1;
    profile.updatedAt = new Date();

    await this.saveProfile(profile);

    console.log(
      `✅ [TerminalProfileService] Updated terminal profile: ${profile.name} (${profileId})`
    );

    return profile;
  }

  public async deleteProfile(profileId: string): Promise<void> {
    await this.ensureInitialized();

    const profile = this.profiles.get(profileId);
    if (!profile) {
      throw new Error(`Profile not found: ${profileId}`);
    }

    if (profile.settings?.metadata?.managed || profile.isDefault) {
      throw new Error('Default container profiles cannot be deleted.');
    }

    try {
      // Delete from database
      this.profiles.delete(profileId);
      await this.storageManager.delete(this.databaseKey, profileId);
      await this.saveMetadata();

      // Note: Profile directory cleanup is handled by terminal sessions when they close
      console.log(
        `✅ [TerminalProfileService] Deleted terminal profile: ${profile.name} (${profileId})`
      );

      this.notifyListeners({
        type: 'profile_deleted',
        profileId,
        profile,
      });
    } catch (error) {
      console.error(`Failed to delete terminal profile ${profileId}:`, error);
      throw error;
    }
  }

  public async markProfileAsUsed(profileId: string): Promise<void> {
    await this.ensureInitialized();

    const profile = this.profiles.get(profileId);
    if (!profile) {
      throw new Error(`Profile not found: ${profileId}`);
    }

    profile.isActive = true;
    profile.lastUsed = new Date();
    profile.updatedAt = new Date();

    await this.saveProfile(profile);

    console.log(
      `✅ [TerminalProfileService] Marked terminal profile as used: ${profile.name} (${profileId})`
    );
  }

  public getProfileDataDirectory(profileId: string): string {
    void this.ensureInitialized();
    return this.getProfileDirectory(profileId);
  }

  public getSecuritySettings(profileId: string): TerminalSecuritySettings | null {
    const profile = this.profiles.get(profileId);
    return profile?.settings.securitySettings || null;
  }

  private async createDefaultProfilesIfNeeded(): Promise<void> {
    try {
      const existingProfiles = Array.from(this.profiles.values());

      // Remove deprecated default profiles (e.g., Default Global)
      const deprecatedProfiles = existingProfiles.filter(profile =>
        DEPRECATED_TERMINAL_PROFILE_NAMES.includes(profile.name)
      );

      for (const profile of deprecatedProfiles) {
        if (profile.isActive) {
          console.warn(
            `⚠️ [TerminalProfileService] Skipping removal of active deprecated profile: ${profile.name}`
          );
          continue;
        }

        await this.removeProfileInternal(profile.id, profile);
        console.log(
          `🧹 [TerminalProfileService] Removed deprecated terminal profile: ${profile.name} (${profile.id})`
        );
      }

      for (const definition of MANAGED_TERMINAL_PROFILES) {
        await this.ensureManagedProfile(definition);
      }

      console.log('✅ [TerminalProfileService] Default terminal profiles ensured');
    } catch (error) {
      console.error(
        '❌ [TerminalProfileService] Failed to create default terminal profiles:',
        error
      );
    }
  }

  private async ensureManagedProfile(definition: ManagedTerminalProfileDefinition): Promise<void> {
    const existingById = this.profiles.get(definition.id) || null;
    const isManagedDefinition = (profile: TerminalProfile): boolean =>
      profile.settings?.metadata?.managed === true &&
      profile.settings.metadata.slug === definition.slug;
    // Names and reserved IDs alone cannot authorize replacing stored policy.
    // Preserve user profiles, including a same-name profile with proxy networking.
    if (existingById && !isManagedDefinition(existingById)) {
      throw new Error('Canonical terminal profile ID is occupied by unrelated stored policy');
    }
    // Noncanonical profiles remain separate even if an import copied managed
    // markers. Only the existing canonical record can be reconciled here.
    const baseProfile = existingById;
    const now = new Date();

    const definitionSecurity = definition.securitySettings || {};
    const securitySettings: TerminalSecuritySettings = {
      ...definitionSecurity,
      allowedCommands: [...(definitionSecurity.allowedCommands || [])],
      allowedReadDirectories: [...(definitionSecurity.allowedReadDirectories || [])],
      allowedWriteDirectories: [...(definitionSecurity.allowedWriteDirectories || [])],
    };

    securitySettings.containerRuntime =
      securitySettings.containerRuntime === 'docker' ? 'docker' : 'podman';

    securitySettings.portMappings = this.sanitizePortMappings(
      securitySettings.portMappings as Array<{
        hostPort?: unknown;
        containerPort?: unknown;
        protocol?: unknown;
      }>
    );
    securitySettings.networkAccess = securitySettings.networkAccess ?? 'proxy';

    const definitionMetadata = definition.metadata || {};

    if (existingById) {
      const existingSecurity = existingById.settings?.securitySettings || {};
      const definitionSecurity = securitySettings;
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
        JSON.stringify(existingCategories) !== JSON.stringify(definitionCategories) ||
        existingSecurity.shell !== definitionSecurity.shell ||
        existingSecurity.executionMode !== definitionSecurity.executionMode ||
        existingSecurity.timeoutSeconds !== definitionSecurity.timeoutSeconds ||
        existingSecurity.maxProcesses !== definitionSecurity.maxProcesses ||
        existingSecurity.primaryProvider !== definitionSecurity.primaryProvider ||
        existingSecurity.networkAccess !== definitionSecurity.networkAccess ||
        JSON.stringify(existingSecurity.allowedCommands || []) !==
          JSON.stringify(definitionSecurity.allowedCommands || []) ||
        JSON.stringify(existingSecurity.allowedReadDirectories || []) !==
          JSON.stringify(definitionSecurity.allowedReadDirectories || []) ||
        JSON.stringify(existingSecurity.allowedWriteDirectories || []) !==
          JSON.stringify(definitionSecurity.allowedWriteDirectories || []) ||
        JSON.stringify(existingSecurity.portMappings || []) !==
          JSON.stringify(definitionSecurity.portMappings || []);

      if (!needsUpdate) {
        return;
      }
    }

    // Build merged metadata, including categories from definition
    const mergedMetadata: TerminalProfileMetadataDefinition & Record<string, unknown> = {
      ...(baseProfile?.settings?.metadata || {}),
      ...definitionMetadata,
      managed: true,
      slug: definition.slug,
    };

    // Ensure categories from definition are preserved
    if (Array.isArray(definitionMetadata.categories) && definitionMetadata.categories.length > 0) {
      mergedMetadata.categories = definitionMetadata.categories;
    }

    const managedProfile: TerminalProfile = {
      id: definition.id,
      name: definition.name,
      description: definition.description,
      createdAt: baseProfile?.createdAt || now,
      updatedAt: now,
      lastUsed: baseProfile?.lastUsed,
      isActive: baseProfile?.isActive ?? false,
      isDefault: true,
      version: baseProfile ? (baseProfile.version ?? 1) + 1 : (definition.version ?? 1),
      settings: {
        ...(baseProfile?.settings || {}),
        securitySettings,
        metadata: mergedMetadata,
      },
    };

    await this.saveProfile(managedProfile);
    this.profiles.set(managedProfile.id, managedProfile);
  }

  private async removeProfileInternal(profileId: string, profile: TerminalProfile): Promise<void> {
    this.profiles.delete(profileId);
    await this.storageManager.delete(this.databaseKey, profileId);
    await this.saveMetadata();

    this.notifyListeners({
      type: 'profile_deleted',
      profileId,
      profile,
    });
  }
}
