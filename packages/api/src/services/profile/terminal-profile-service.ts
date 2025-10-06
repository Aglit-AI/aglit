import { randomUUID } from 'crypto';
import { inject, injectable } from 'tsyringe';

import { FileStorageManager } from '../core/file-storage-manager';

export type LLMProvider = 'claude' | 'codex' | 'default';

export interface TerminalSecuritySettings {
  shell?: string; // Shell to use (bash, zsh, etc.)
  workingDirectory?: string; // Starting directory
  allowedCommands?: string[]; // Allowlist of commands (use ["*"] for all commands)
  allowedReadDirectories?: string[]; // Allowlist of directories for read operations
  allowedWriteDirectories?: string[]; // Allowlist of directories for write operations
  environmentVariables?: { [key: string]: string }; // Custom environment variables
  timeoutSeconds?: number; // Command timeout
  maxProcesses?: number; // Maximum concurrent processes
  primaryProvider?: LLMProvider; // Primary LLM provider for file analysis
  executionMode?: 'container' | 'unrestricted';
}

export interface TerminalProfile {
  id: string;
  name: string;
  description: string;
  createdAt: Date;
  updatedAt: Date;
  lastUsed?: Date;
  isActive: boolean;
  version?: number;
  settings: {
    securitySettings?: TerminalSecuritySettings;
    metadata?: {
      managed?: boolean;
      slug?: string;
    };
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

const DEFAULT_ALLOWED_READ_DIRECTORIES = ['${workspace}', '${session}', '/tmp'];
const DEFAULT_ALLOWED_WRITE_DIRECTORIES = ['${workspace}', '${session}', '/tmp'];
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
  'df',
  'claude',
  'codex',
  'aglit'
];

const MANAGED_TERMINAL_PROFILES = [
  {
    id: 'terminal-profile-session-sandboxed',
    slug: 'session-sandbox',
    name: 'Session Sandbox',
    description: 'Restricts execution to the current session directory.',
    securitySettings: {
      shell: 'bash',
      executionMode: 'container' as const,
      allowedCommands: [...DEFAULT_ALLOWED_COMMANDS],
      allowedReadDirectories: ['${session}', '/tmp'],
      allowedWriteDirectories: ['${session}', '/tmp'],
      timeoutSeconds: 600,
      maxProcesses: 5,
      primaryProvider: 'default' as const
    },
    version: 1
  },
  {
    id: 'terminal-profile-aglit-dev',
    slug: 'aglit-dev',
    name: 'Aglit Repository Sandbox',
    description: 'Unrestricted tooling within the Aglit AI repository for debugging the desktop app.',
    securitySettings: {
      shell: 'bash',
      executionMode: 'unrestricted',
      allowedCommands: [
        ...DEFAULT_ALLOWED_COMMANDS,
        'npm',
        'npx',
        'node',
        'yarn',
        'pnpm',
        'git',
        'kill',
        'lsof',
        'ps',
        'open'
      ],
      allowedReadDirectories: ['${workspace}'],
      allowedWriteDirectories: ['${workspace}'],
      timeoutSeconds: 900,
      maxProcesses: 10,
      primaryProvider: 'default'
    },
    version: 1
  },
  {
    id: 'terminal-profile-no-sandbox',
    slug: 'no-sandbox',
    name: 'No Sandbox',
    description: 'Provides unrestricted access to the local environment. Use with caution.',
    securitySettings: {
      shell: 'bash',
      executionMode: 'unrestricted' as const,
      allowedCommands: ['*'],
      allowedReadDirectories: ['*'],
      allowedWriteDirectories: ['*'],
      primaryProvider: 'default' as const
    },
    version: 1
  },
  {
    id: 'terminal-profile-tool-builder-sandbox',
    slug: 'tool-builder-sandbox',
    name: 'Tool Builder Sandbox',
    description: 'Read access to the developer home with writes constrained to session and tool output directories.',
    securitySettings: {
      shell: 'bash',
      executionMode: 'container' as const,
      allowedCommands: [...DEFAULT_ALLOWED_COMMANDS, 'rm'],
      allowedReadDirectories: ['~', '${session}', '/tmp'],
      allowedWriteDirectories: ['${session}', '${session_tools}', '/tmp'],
      timeoutSeconds: 600,
      maxProcesses: 5,
      primaryProvider: 'default' as const
    },
    version: 1
  }
] as const;

const DEPRECATED_TERMINAL_PROFILE_NAMES = ['Default Global'];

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
            const legacyDirs = storedProfile.settings.accessControls.allowedDirectories || [];
            const uniqueDirs = Array.from(new Set(Array.isArray(legacyDirs) ? legacyDirs.filter(Boolean) : []));
            storedProfile.settings.sandbox = {
              allowedReadDirectories: uniqueDirs.length ? uniqueDirs : [...DEFAULT_ALLOWED_READ_DIRECTORIES],
              allowedWriteDirectories: uniqueDirs.length ? uniqueDirs : [...DEFAULT_ALLOWED_WRITE_DIRECTORIES],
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

            const normalizeList = (values?: string[], fallback?: string[]): string[] => {
              const list = Array.isArray(values) ? values.filter(Boolean) : [];
              if (list.length) {
                return Array.from(new Set(list));
              }
              return fallback ? [...fallback] : [];
            };

            const legacyDirectories = normalizeList((security as any).allowedDirectories);
            const readDirectories = normalizeList(
              security.allowedReadDirectories,
              legacyDirectories.length ? legacyDirectories : DEFAULT_ALLOWED_READ_DIRECTORIES
            );
            const writeDirectories = normalizeList(
              security.allowedWriteDirectories,
              legacyDirectories.length ? legacyDirectories : DEFAULT_ALLOWED_WRITE_DIRECTORIES
            );
            security.allowedReadDirectories = readDirectories;
            security.allowedWriteDirectories = writeDirectories;
            delete (security as any).allowedDirectories;

            storedProfile.settings.sandbox = {
              allowedReadDirectories: [...security.allowedReadDirectories],
              allowedWriteDirectories: [...security.allowedWriteDirectories],
              allowedCommands: security.allowedCommands
            };
          }

          const profile: TerminalProfile = {
            ...storedProfile,
            createdAt: new Date(storedProfile.createdAt),
            updatedAt: new Date(storedProfile.updatedAt),
            lastUsed: storedProfile.lastUsed ? new Date(storedProfile.lastUsed) : undefined
          };

          profile.version = typeof storedProfile.version === 'number' ? storedProfile.version : 1;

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
        lastUsed: profile.lastUsed ? profile.lastUsed.toISOString() : undefined,
        version: profile.version ?? 1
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
      version: 1,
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

      const normalizeList = (values?: string[], fallback?: string[]): string[] => {
        const list = Array.isArray(values) ? values.filter(Boolean) : [];
        if (list.length) {
          return Array.from(new Set(list));
        }
        return fallback ? [...fallback] : [];
      };

      const legacyDirectories = normalizeList((profile.settings.securitySettings as any).allowedDirectories);
      const readDirectories = normalizeList(
        profile.settings.securitySettings.allowedReadDirectories,
        legacyDirectories.length ? legacyDirectories : DEFAULT_ALLOWED_READ_DIRECTORIES
      );
      const writeDirectories = normalizeList(
        profile.settings.securitySettings.allowedWriteDirectories,
        legacyDirectories.length ? legacyDirectories : DEFAULT_ALLOWED_WRITE_DIRECTORIES
      );
      profile.settings.securitySettings.allowedReadDirectories = readDirectories;
      profile.settings.securitySettings.allowedWriteDirectories = writeDirectories;
      delete (profile.settings.securitySettings as any).allowedDirectories;

      profile.settings.sandbox = {
        allowedReadDirectories: [...profile.settings.securitySettings.allowedReadDirectories],
        allowedWriteDirectories: [...profile.settings.securitySettings.allowedWriteDirectories],
        allowedCommands: profile.settings.securitySettings.allowedCommands
      };
    }

    await this.saveProfile(profile);
    this.profiles.set(profileId, profile);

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
      const normalizeList = (values?: string[], fallback?: string[]): string[] => {
        const list = Array.isArray(values) ? values.filter(Boolean) : [];
        if (list.length) {
          return Array.from(new Set(list));
        }
        return fallback ? [...fallback] : [];
      };

      const legacyDirectories = normalizeList((profile.settings.securitySettings as any).allowedDirectories);
      const readDirectories = normalizeList(
        profile.settings.securitySettings.allowedReadDirectories,
        legacyDirectories.length ? legacyDirectories : DEFAULT_ALLOWED_READ_DIRECTORIES
      );
      const writeDirectories = normalizeList(
        profile.settings.securitySettings.allowedWriteDirectories,
        legacyDirectories.length ? legacyDirectories : DEFAULT_ALLOWED_WRITE_DIRECTORIES
      );
      profile.settings.securitySettings.allowedReadDirectories = readDirectories;
      profile.settings.securitySettings.allowedWriteDirectories = writeDirectories;
      delete (profile.settings.securitySettings as any).allowedDirectories;

      profile.settings.sandbox = {
        allowedReadDirectories: [...profile.settings.securitySettings.allowedReadDirectories],
        allowedWriteDirectories: [...profile.settings.securitySettings.allowedWriteDirectories],
        allowedCommands: profile.settings.securitySettings.allowedCommands
      };
    }

    profile.version = (profile.version ?? 1) + 1;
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
    try {
      const existingProfiles = Array.from(this.profiles.values());

      // Remove deprecated default profiles (e.g., Default Global)
      const deprecatedProfiles = existingProfiles.filter(profile =>
        DEPRECATED_TERMINAL_PROFILE_NAMES.includes(profile.name)
      );

      for (const profile of deprecatedProfiles) {
        if (profile.isActive) {
          console.warn(`⚠️ [TerminalProfileService] Skipping removal of active deprecated profile: ${profile.name}`);
          continue;
        }

        await this.removeProfileInternal(profile.id, profile);
        console.log(`🧹 [TerminalProfileService] Removed deprecated terminal profile: ${profile.name} (${profile.id})`);
      }

      for (const definition of MANAGED_TERMINAL_PROFILES) {
        await this.ensureManagedProfile(definition);
      }

      console.log('✅ [TerminalProfileService] Default terminal profiles ensured');
    } catch (error) {
      console.error('❌ [TerminalProfileService] Failed to create default terminal profiles:', error);
    }
  }

  private async ensureManagedProfile(definition: typeof MANAGED_TERMINAL_PROFILES[number]): Promise<void> {
    const existingById = this.profiles.get(definition.id) || null;
    const existingByNameEntry = Array.from(this.profiles.entries()).find(([, profile]) =>
      profile.name?.toLowerCase() === definition.name.toLowerCase()
    );

    const baseProfile = existingById || existingByNameEntry?.[1] || null;
    const now = new Date();

    const securitySettings: TerminalSecuritySettings = {
      ...definition.securitySettings,
      allowedCommands: [...(definition.securitySettings.allowedCommands || [])],
      allowedReadDirectories: [...(definition.securitySettings.allowedReadDirectories || [])],
      allowedWriteDirectories: [...(definition.securitySettings.allowedWriteDirectories || [])]
    };

    if (existingById) {
      const existingSecurity = existingById.settings?.securitySettings || {};
      const definitionSecurity = securitySettings;
      const metadata = existingById.settings?.metadata || {};
      const needsUpdate =
        existingById.name !== definition.name ||
        existingById.description !== definition.description ||
        metadata.slug !== definition.slug ||
        metadata.managed !== true ||
        existingSecurity.shell !== definitionSecurity.shell ||
        existingSecurity.timeoutSeconds !== definitionSecurity.timeoutSeconds ||
        existingSecurity.maxProcesses !== definitionSecurity.maxProcesses ||
        existingSecurity.primaryProvider !== definitionSecurity.primaryProvider ||
        JSON.stringify(existingSecurity.allowedCommands || []) !== JSON.stringify(definitionSecurity.allowedCommands || []) ||
        JSON.stringify(existingSecurity.allowedReadDirectories || []) !==
          JSON.stringify(definitionSecurity.allowedReadDirectories || []) ||
        JSON.stringify(existingSecurity.allowedWriteDirectories || []) !==
          JSON.stringify(definitionSecurity.allowedWriteDirectories || []);

      if (!needsUpdate) {
        return;
      }
    }

    const managedProfile: TerminalProfile = {
      id: definition.id,
      name: definition.name,
      description: definition.description,
      createdAt: baseProfile?.createdAt || now,
      updatedAt: now,
      lastUsed: baseProfile?.lastUsed,
      isActive: baseProfile?.isActive ?? false,
      version: baseProfile
        ? (baseProfile.version ?? 1) + 1
        : definition.version ?? 1,
      settings: {
        ...(baseProfile?.settings || {}),
        securitySettings,
        sandbox: {
          allowedReadDirectories: [...(securitySettings.allowedReadDirectories || [])],
          allowedWriteDirectories: [...(securitySettings.allowedWriteDirectories || [])],
          allowedCommands: [...(securitySettings.allowedCommands || [])]
        },
        metadata: {
          ...(baseProfile?.settings?.metadata || {}),
          managed: true,
          slug: definition.slug
        }
      }
    };

    if (!existingById && existingByNameEntry && existingByNameEntry[0] !== definition.id) {
      const [legacyId] = existingByNameEntry;
      this.profiles.delete(legacyId);
      await this.storageManager.delete(this.databaseKey, legacyId);
    }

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
      profile
    });
  }
}
