import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { inject, injectable } from 'tsyringe';

import { StorageManager } from '../core/storage-manager';

export type LLMProvider = 'claude' | 'codex' | 'gemini' | 'grok';

export interface TerminalSecuritySettings {
  shell?: string; // Shell to use (bash, rbash, zsh, etc.)
  workingDirectory?: string; // Starting directory
  allowedCommands?: string[]; // Allowlist of commands
  blockedCommands?: string[]; // Blocklist of commands
  allowedDirectories?: string[]; // Allowlist of directories
  restrictedDirectories?: string[]; // Restricted directories
  environmentVariables?: { [key: string]: string }; // Custom environment variables
  timeoutSeconds?: number; // Command timeout
  maxProcesses?: number; // Maximum concurrent processes
  useRestrictedShell?: boolean; // Use restricted shell (rbash, etc.)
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

@injectable()
export class TerminalProfileService {
  private dataDir: string;
  private profilesDir: string;
  private metadataFile: string;
  private profiles: Map<string, TerminalProfile> = new Map();
  private profileUpdateListeners: ((eventData: any) => void)[] = [];

  constructor(@inject('StorageManager') private storageManager: StorageManager) {
    // Create terminal-profiles directory structure
    this.dataDir = path.join(this.storageManager.userDataPath, 'terminal-profiles');
    this.profilesDir = path.join(this.dataDir, 'profiles');
    this.metadataFile = path.join(this.dataDir, 'metadata.json');

    // Ensure directories exist
    this.ensureDirectories();

    // Load existing profiles
    this.loadProfiles();

    // Create default profiles if none exist
    this.createDefaultProfilesIfNeeded();
  }

  private ensureDirectories(): void {
    try {
      if (!fs.existsSync(this.dataDir)) {
        fs.mkdirSync(this.dataDir, { recursive: true });
      }
      if (!fs.existsSync(this.profilesDir)) {
        fs.mkdirSync(this.profilesDir, { recursive: true });
      }
    } catch (error) {
      console.error('Failed to create terminal profile directories:', error);
    }
  }

  private getProfileDataPath(profileId: string): string {
    return path.join(this.profilesDir, profileId);
  }

  private getProfileMetadataPath(profileId: string): string {
    return path.join(this.getProfileDataPath(profileId), 'profile.json');
  }

  private loadProfiles(): void {
    try {
      if (fs.existsSync(this.metadataFile)) {
        const data = fs.readFileSync(this.metadataFile, 'utf8');
        const metadata = JSON.parse(data);

        // Load each profile
        for (const profileId of metadata.profiles || []) {
          try {
            const profilePath = this.getProfileMetadataPath(profileId);
            if (fs.existsSync(profilePath)) {
              const profileData = fs.readFileSync(profilePath, 'utf8');
              const profile: TerminalProfile = JSON.parse(profileData);

              // Convert date strings back to Date objects
              profile.createdAt = new Date(profile.createdAt);
              profile.updatedAt = new Date(profile.updatedAt);
              if (profile.lastUsed) {
                profile.lastUsed = new Date(profile.lastUsed);
              }

              this.profiles.set(profileId, profile);
            }
          } catch (error) {
            console.error(`Failed to load terminal profile ${profileId}:`, error);
          }
        }
      }

      console.log(`✅ [TerminalProfileService] Loaded ${this.profiles.size} terminal profiles`);
    } catch (error) {
      console.error('Failed to load terminal profiles:', error);
    }
  }

  private saveMetadata(): void {
    try {
      const metadata = {
        profiles: Array.from(this.profiles.keys()),
        lastUpdated: new Date().toISOString()
      };

      fs.writeFileSync(this.metadataFile, JSON.stringify(metadata, null, 2));
    } catch (error) {
      console.error('Failed to save terminal profiles metadata:', error);
      throw error;
    }
  }

  private saveProfile(profile: TerminalProfile): void {
    try {
      const profileDir = this.getProfileDataPath(profile.id);

      // Ensure profile directory exists
      if (!fs.existsSync(profileDir)) {
        fs.mkdirSync(profileDir, { recursive: true });
      }

      // Save profile metadata
      const profilePath = this.getProfileMetadataPath(profile.id);
      fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2));

      // Update in-memory store
      this.profiles.set(profile.id, profile);

      // Save metadata index
      this.saveMetadata();

      // Notify listeners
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

    this.saveProfile(profile);

    console.log(`✅ [TerminalProfileService] Created profile: ${profile.name} (${profileId})`);

    this.notifyListeners({
      type: 'profile_created',
      profileId: profile.id,
      profile
    });

    return profile;
  }

  public async getProfile(profileId: string): Promise<TerminalProfile | null> {
    return this.profiles.get(profileId) || null;
  }

  public async listProfiles(): Promise<TerminalProfile[]> {
    return Array.from(this.profiles.values()).sort((a, b) =>
      b.updatedAt.getTime() - a.updatedAt.getTime()
    );
  }

  public async updateProfile(profileId: string, request: UpdateTerminalProfileRequest): Promise<TerminalProfile> {
    const profile = this.profiles.get(profileId);
    if (!profile) {
      throw new Error(`Terminal profile not found: ${profileId}`);
    }

    // Update fields
    if (request.name !== undefined) profile.name = request.name;
    if (request.description !== undefined) profile.description = request.description;
    if (request.settings !== undefined) {
      profile.settings = { ...profile.settings, ...request.settings };
    }

    profile.updatedAt = new Date();

    this.saveProfile(profile);

    console.log(`✅ [TerminalProfileService] Updated profile: ${profile.name} (${profileId})`);

    return profile;
  }

  public async deleteProfile(profileId: string): Promise<void> {
    const profile = this.profiles.get(profileId);
    if (!profile) {
      throw new Error(`Terminal profile not found: ${profileId}`);
    }

    try {
      // Remove profile directory and all its contents
      const profileDir = this.getProfileDataPath(profileId);
      if (fs.existsSync(profileDir)) {
        fs.rmSync(profileDir, { recursive: true, force: true });
      }

      // Remove from in-memory store
      this.profiles.delete(profileId);

      // Update metadata
      this.saveMetadata();

      console.log(`✅ [TerminalProfileService] Deleted profile: ${profile.name} (${profileId})`);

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
    const profile = this.profiles.get(profileId);
    if (!profile) {
      throw new Error(`Terminal profile not found: ${profileId}`);
    }

    // Mark all other profiles as inactive
    for (const p of Array.from(this.profiles.values())) {
      if (p.id !== profileId && p.isActive) {
        p.isActive = false;
        this.saveProfile(p);
      }
    }

    // Mark this profile as active and update last used
    profile.isActive = true;
    profile.lastUsed = new Date();
    profile.updatedAt = new Date();

    this.saveProfile(profile);

    console.log(`✅ [TerminalProfileService] Marked profile as used: ${profile.name} (${profileId})`);
  }

  public getProfileDataDirectory(profileId: string): string {
    return this.getProfileDataPath(profileId);
  }

  public validateCommandExecution(profileId: string, command: string): { allowed: boolean; reason?: string } {
    const profile = this.profiles.get(profileId);
    if (!profile || !profile.settings.securitySettings) {
      return { allowed: true }; // No restrictions if no profile or no security settings
    }

    const security = profile.settings.securitySettings;

    // Check blocked commands first (takes precedence)
    if (security.blockedCommands?.length) {
      for (const blockedCommand of security.blockedCommands) {
        if (command.startsWith(blockedCommand)) {
          return { allowed: false, reason: `Command '${blockedCommand}' is blocked` };
        }
      }
    }

    // If allowlist exists, command must be on it
    if (security.allowedCommands?.length) {
      const commandBase = command.split(' ')[0]; // Get the base command
      for (const allowedCommand of security.allowedCommands) {
        if (commandBase === allowedCommand || command.startsWith(allowedCommand)) {
          return { allowed: true };
        }
      }
      return { allowed: false, reason: `Command '${commandBase}' is not on the allowlist` };
    }

    return { allowed: true };
  }

  public getSecuritySettings(profileId: string): TerminalSecuritySettings | null {
    const profile = this.profiles.get(profileId);
    return profile?.settings.securitySettings || null;
  }

  private async createDefaultProfilesIfNeeded(): Promise<void> {
    if (this.profiles.size > 0) {
      return; // Profiles already exist
    }

    console.log('🔧 [TerminalProfileService] Creating default terminal profile...');

    try {
      // Create Default Terminal Profile with rbash security
      await this.createProfile({
        name: 'Default Terminal Profile',
        description: 'Restricted bash shell in home directory',
        settings: {
          securitySettings: {
            shell: 'rbash',
            workingDirectory: '~',
            allowedCommands: [
              'ls', 'cat', 'grep', 'find', 'head', 'tail', 'echo', 'pwd',
              'wc', 'sort', 'uniq', 'cut', 'awk', 'sed', 'less', 'more'
            ],
            blockedCommands: [
              'rm', 'rmdir', 'mv', 'cp', 'chmod', 'chown', 'chgrp',
              'sudo', 'su', 'passwd', 'crontab', 'systemctl', 'service'
            ],
            allowedDirectories: ['~', '~/Documents', '~/Downloads', '~/Desktop'],
            restrictedDirectories: ['/etc', '/usr', '/sys', '/proc', '/root', '/boot'],
            timeoutSeconds: 30,
            maxProcesses: 5,
            environmentVariables: {
              'PATH': '/usr/local/bin:/usr/bin:/bin',
              'SHELL': '/bin/rbash'
            },
            primaryProvider: 'claude'
          }
        }
      });

      console.log('✅ [TerminalProfileService] Default terminal profile created successfully');
    } catch (error) {
      console.error('❌ [TerminalProfileService] Failed to create default profile:', error);
    }
  }
}
