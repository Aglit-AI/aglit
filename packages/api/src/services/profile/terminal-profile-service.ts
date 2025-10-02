import { randomUUID } from 'crypto';
import { inject, injectable } from 'tsyringe';

import { FileStorageManager } from '../core/file-storage-manager';

export type LLMProvider = 'claude' | 'codex' | 'default';

export interface TerminalSecuritySettings {
  shell?: string; // Shell to use (bash, zsh, etc.)
  workingDirectory?: string; // Starting directory
  allowedCommands?: string[]; // Allowlist of commands (use ["*"] for all commands)
  allowedDirectories?: string[]; // Allowlist of directories (use ["*"] for all directories)
  environmentVariables?: { [key: string]: string }; // Custom environment variables
  timeoutSeconds?: number; // Command timeout
  maxProcesses?: number; // Maximum concurrent processes
  primaryProvider?: LLMProvider; // Primary LLM provider for file analysis
}

export interface TerminalProfile {
  id: string;
  name: string;
  description: string;
  createdAt: Date;
  updatedAt: Date;
  lastUsed?: Date;
  isActive: boolean;
  settings: {
    securitySettings?: TerminalSecuritySettings;
    // Future extensibility for profile-specific settings
    [key: string]: any;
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

const DEFAULT_ALLOWED_DIRECTORIES = ['${workspace}', '${session}', '/tmp'];
const DEFAULT_ALLOWED_COMMANDS = [
  'ls',
  'cat',
  'grep',
  'find',
  'mkdir',
  'cp',
  'mv',
  'echo',
  'pwd',
  'head',
  'tail',
  'wc',
  'sort',
  'uniq',
  'touch',
  'file',
  'du',
  'df'
];

@injectable()
export class TerminalProfileService {
  private readonly databaseKey = 'terminal-profiles';
  private readonly metadataKey = '__metadata__';
  private profiles: Map<string, TerminalProfile> = new Map();
  private profileUpdateListeners: ((eventData: any) => void)[] = [];
  private initializationPromise: Promise<void> | null = null;

  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
    void this.ensureInitialized();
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

          if (storedProfile.settings?.accessControls && !storedProfile.settings?.sandbox) {
            storedProfile.settings.sandbox = {
              allowedDirectories: storedProfile.settings.accessControls.allowedDirectories || [],
              allowedCommands: storedProfile.settings.accessControls.allowedCommands || []
            };
            delete storedProfile.settings.accessControls;
          }

          if (storedProfile.settings?.sandbox && !storedProfile.settings?.securitySettings) {
            storedProfile.settings.securitySettings = {
              ...storedProfile.settings.sandbox
            };
          }

          if (storedProfile.defaultWorkingDirectory) {
            storedProfile.settings = storedProfile.settings || {};
            storedProfile.settings.securitySettings = {
              ...(storedProfile.settings.securitySettings || {}),
              workingDirectory: storedProfile.defaultWorkingDirectory
            };
            delete storedProfile.defaultWorkingDirectory;
          }

          if (storedProfile.settings?.securitySettings) {
            const security = storedProfile.settings.securitySettings;
            const profileName = typeof storedProfile.name === 'string' ? storedProfile.name.toLowerCase() : '';
            if (security.allowedCommands?.length === 1 && security.allowedCommands[0] === '*' && profileName.includes('secure terminal')) {
              security.allowedCommands = [...DEFAULT_ALLOWED_COMMANDS];
            }

            if (!security.allowedCommands || security.allowedCommands.length === 0) {
              security.allowedCommands = [...DEFAULT_ALLOWED_COMMANDS];
            }

            if (!security.allowedDirectories || security.allowedDirectories.length === 0) {
              security.allowedDirectories = [...DEFAULT_ALLOWED_DIRECTORIES];
            }

            storedProfile.settings.sandbox = {
              allowedDirectories: [...security.allowedDirectories],
              allowedCommands: security.allowedCommands
            };
          }

          const profile: TerminalProfile = {
            ...storedProfile,
            createdAt: new Date(storedProfile.createdAt),
            updatedAt: new Date(storedProfile.updatedAt),
            lastUsed: storedProfile.lastUsed ? new Date(storedProfile.lastUsed) : undefined
          };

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
        lastUpdated: new Date().toISOString()
      };

      await this.storageManager.put(this.databaseKey, this.metadataKey, metadata);
    } catch (error) {
      console.error('Failed to save terminal profiles metadata:', error);
      throw error;
    }
  }

  private getProfileDirectory(profileId: string): string {
    return this.storageManager.getFullFilePath(['terminal-profiles', 'profiles', profileId], { ensureDirectory: true });
  }

  private async saveProfile(profile: TerminalProfile): Promise<void> {
    try {
      const serializedProfile = {
        ...profile,
        createdAt: profile.createdAt.toISOString(),
        updatedAt: profile.updatedAt.toISOString(),
        lastUsed: profile.lastUsed ? profile.lastUsed.toISOString() : undefined
      };

      await this.storageManager.put(this.databaseKey, profile.id, serializedProfile);

      this.getProfileDirectory(profile.id);

      this.profiles.set(profile.id, profile);
      await this.saveMetadata();

      this.notifyListeners({
        type: 'profile_updated',
        profileId: profile.id,
        profile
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

    const profileId = randomUUID();
    const now = new Date();

    const profile: TerminalProfile = {
      id: profileId,
      name: request.name,
      description: request.description || '',
      createdAt: now,
      updatedAt: now,
      isActive: false,
      settings: request.settings || {}
    };

    if (profile.settings?.sandbox && !profile.settings.securitySettings) {
      profile.settings.securitySettings = { ...profile.settings.sandbox };
    }

    const defaultWorkingDirectory = (request as any).defaultWorkingDirectory as string | undefined;
    if (defaultWorkingDirectory && !profile.settings?.securitySettings?.workingDirectory) {
      profile.settings = profile.settings || {};
      profile.settings.securitySettings = {
        ...(profile.settings.securitySettings || {}),
        workingDirectory: defaultWorkingDirectory
      };
    }

    if (profile.settings?.securitySettings) {
      const profileName = profile.name.toLowerCase();
      if (profileName.includes('secure terminal') && profile.settings.securitySettings.allowedCommands?.length === 1 && profile.settings.securitySettings.allowedCommands[0] === '*') {
        profile.settings.securitySettings.allowedCommands = [...DEFAULT_ALLOWED_COMMANDS];
      }

      if (!profile.settings.securitySettings.allowedCommands || profile.settings.securitySettings.allowedCommands.length === 0) {
        profile.settings.securitySettings.allowedCommands = [...DEFAULT_ALLOWED_COMMANDS];
      }

      if (!profile.settings.securitySettings.allowedDirectories || profile.settings.securitySettings.allowedDirectories.length === 0) {
        profile.settings.securitySettings.allowedDirectories = [...DEFAULT_ALLOWED_DIRECTORIES];
      }

      profile.settings.sandbox = {
        allowedDirectories: [...profile.settings.securitySettings.allowedDirectories],
        allowedCommands: profile.settings.securitySettings.allowedCommands
      };
    }

    await this.saveProfile(profile);

    console.log(`✅ [TerminalProfileService] Created terminal profile: ${profile.name} (${profileId})`);

    this.notifyListeners({
      type: 'profile_created',
      profileId: profile.id,
      profile
    });

    return profile;
  }

  public async getProfile(profileId: string): Promise<TerminalProfile | null> {
    await this.ensureInitialized();
    return this.profiles.get(profileId) || null;
  }

  public async listProfiles(): Promise<TerminalProfile[]> {
    await this.ensureInitialized();
    return Array.from(this.profiles.values())
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  }

  public async updateProfile(profileId: string, request: UpdateTerminalProfileRequest): Promise<TerminalProfile> {
    await this.ensureInitialized();

    const profile = this.profiles.get(profileId);
    if (!profile) {
      throw new Error(`Profile not found: ${profileId}`);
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
          ...incomingSettings.securitySettings
        };
      }

      if (incomingSettings.sandbox) {
        mergedSettings.sandbox = {
          ...(existingSettings.sandbox || {}),
          ...incomingSettings.sandbox
        };
      }

      for (const [key, value] of Object.entries(incomingSettings)) {
        if (key === 'securitySettings' || key === 'sandbox') {
          continue;
        }
        mergedSettings[key] = value;
      }

      profile.settings = mergedSettings;
    }

    if (profile.settings?.sandbox && !profile.settings.securitySettings) {
      profile.settings.securitySettings = { ...profile.settings.sandbox };
    }

    if (profile.settings?.securitySettings) {
      const profileName = profile.name.toLowerCase();
      if (profileName.includes('secure terminal') && profile.settings.securitySettings.allowedCommands?.length === 1 && profile.settings.securitySettings.allowedCommands[0] === '*') {
        profile.settings.securitySettings.allowedCommands = [...DEFAULT_ALLOWED_COMMANDS];
      }

      if (!profile.settings.securitySettings.allowedCommands || profile.settings.securitySettings.allowedCommands.length === 0) {
        profile.settings.securitySettings.allowedCommands = [...DEFAULT_ALLOWED_COMMANDS];
      }

      if (!profile.settings.securitySettings.allowedDirectories || profile.settings.securitySettings.allowedDirectories.length === 0) {
        profile.settings.securitySettings.allowedDirectories = [...DEFAULT_ALLOWED_DIRECTORIES];
      }

      profile.settings.sandbox = {
        allowedDirectories: [...profile.settings.securitySettings.allowedDirectories],
        allowedCommands: profile.settings.securitySettings.allowedCommands
      };
    }

    profile.updatedAt = new Date();

    await this.saveProfile(profile);

    console.log(`✅ [TerminalProfileService] Updated terminal profile: ${profile.name} (${profileId})`);

    return profile;
  }

  public async deleteProfile(profileId: string): Promise<void> {
    await this.ensureInitialized();

    const profile = this.profiles.get(profileId);
    if (!profile) {
      throw new Error(`Profile not found: ${profileId}`);
    }

    try {
      // Delete from database
      this.profiles.delete(profileId);
      await this.storageManager.delete(this.databaseKey, profileId);
      await this.saveMetadata();

      // Note: Profile directory cleanup is handled by terminal sessions when they close
      console.log(`✅ [TerminalProfileService] Deleted terminal profile: ${profile.name} (${profileId})`);

      this.notifyListeners({
        type: 'profile_deleted',
        profileId,
        profile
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

    console.log(`✅ [TerminalProfileService] Marked terminal profile as used: ${profile.name} (${profileId})`);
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
    if (this.profiles.size > 0) {
      return;
    }

    console.log('🔧 [TerminalProfileService] Creating default terminal profiles...');

    try {
      const now = new Date();

      const defaultProfile: TerminalProfile = {
        id: randomUUID(),
        name: 'Default Terminal Profile',
        description: 'Full access terminal profile for trusted environments',
        createdAt: now,
        updatedAt: now,
        isActive: false,
        settings: {
          securitySettings: {
            shell: 'bash',
            allowedCommands: ['*'],
            allowedDirectories: ['*'],
            timeoutSeconds: 600,
            maxProcesses: 10,
            primaryProvider: 'default'
          }
        }
      };

      await this.saveProfile(defaultProfile);

      console.log('✅ [TerminalProfileService] Default terminal profiles created successfully');
    } catch (error) {
      console.error('❌ [TerminalProfileService] Failed to create default terminal profiles:', error);
    }
  }
}
