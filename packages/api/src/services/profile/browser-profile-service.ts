import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { inject, injectable } from 'tsyringe';

import { StorageManager } from '../core/storage-manager';

export interface BrowserSecuritySettings {
  allowedOrigins?: string[]; // e.g., ["https://company.com", "https://*.trusted.com"] - empty = allow all
  blockedOrigins?: string[]; // e.g., ["https://*.ads.com", "https://malicious.com"] - checked first
}

export interface BrowserProfile {
  id: string;
  name: string;
  description: string;
  createdAt: Date;
  updatedAt: Date;
  lastUsed?: Date;
  isActive: boolean;
  settings: {
    securitySettings?: BrowserSecuritySettings;
    // Future extensibility for profile-specific settings
    [key: string]: any;
  };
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
  private dataDir: string;
  private profilesDir: string;
  private metadataFile: string;
  private profiles: Map<string, BrowserProfile> = new Map();
  private profileUpdateListeners: ((eventData: any) => void)[] = [];

  constructor(@inject('StorageManager') private storageManager: StorageManager) {
    // Create browser-profiles directory structure
    this.dataDir = path.join(this.storageManager.getPath('userData'), 'browser-profiles');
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
      console.error('Failed to create browser profile directories:', error);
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
              const profile: BrowserProfile = JSON.parse(profileData);

              // Convert date strings back to Date objects
              profile.createdAt = new Date(profile.createdAt);
              profile.updatedAt = new Date(profile.updatedAt);
              if (profile.lastUsed) {
                profile.lastUsed = new Date(profile.lastUsed);
              }

              this.profiles.set(profileId, profile);
            }
          } catch (error) {
            console.error(`Failed to load profile ${profileId}:`, error);
          }
        }
      }

      console.log(`✅ [BrowserProfileService] Loaded ${this.profiles.size} browser profiles`);
    } catch (error) {
      console.error('Failed to load browser profiles:', error);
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
      console.error('Failed to save browser profiles metadata:', error);
      throw error;
    }
  }

  private saveProfile(profile: BrowserProfile): void {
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
    const profileId = randomUUID();
    const now = new Date();

    const profile: BrowserProfile = {
      id: profileId,
      name: request.name,
      description: request.description || '',
      createdAt: now,
      updatedAt: now,
      isActive: false,
      settings: request.settings || {}
    };

    this.saveProfile(profile);

    console.log(`✅ [BrowserProfileService] Created profile: ${profile.name} (${profileId})`);

    this.notifyListeners({
      type: 'profile_created',
      profileId: profile.id,
      profile
    });

    return profile;
  }

  public async getProfile(profileId: string): Promise<BrowserProfile | null> {
    return this.profiles.get(profileId) || null;
  }

  public async listProfiles(): Promise<BrowserProfile[]> {
    return Array.from(this.profiles.values()).sort((a, b) =>
      b.updatedAt.getTime() - a.updatedAt.getTime()
    );
  }

  public async updateProfile(profileId: string, request: UpdateProfileRequest): Promise<BrowserProfile> {
    const profile = this.profiles.get(profileId);
    if (!profile) {
      throw new Error(`Profile not found: ${profileId}`);
    }

    // Update fields
    if (request.name !== undefined) profile.name = request.name;
    if (request.description !== undefined) profile.description = request.description;
    if (request.settings !== undefined) {
      profile.settings = { ...profile.settings, ...request.settings };
    }

    profile.updatedAt = new Date();

    this.saveProfile(profile);

    console.log(`✅ [BrowserProfileService] Updated profile: ${profile.name} (${profileId})`);

    return profile;
  }

  public async deleteProfile(profileId: string): Promise<void> {
    const profile = this.profiles.get(profileId);
    if (!profile) {
      throw new Error(`Profile not found: ${profileId}`);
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
    const profile = this.profiles.get(profileId);
    if (!profile) {
      throw new Error(`Profile not found: ${profileId}`);
    }

    // Mark all other profiles as inactive
    const profiles = Array.from(this.profiles.values());
    for (const p of profiles) {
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

    console.log(`✅ [BrowserProfileService] Marked profile as used: ${profile.name} (${profileId})`);
  }


  public getProfileDataDirectory(profileId: string): string {
    return this.getProfileDataPath(profileId);
  }

  public getSecurityArguments(profileId: string): string[] {
    const profile = this.profiles.get(profileId);
    if (!profile?.settings.securitySettings) {
      return []; // No security restrictions
    }

    const settings = profile.settings.securitySettings;
    const args: string[] = [];

    // Add blocked origins (checked first by Chromium)
    if (settings.blockedOrigins?.length) {
      args.push(`--blocked-origins=${settings.blockedOrigins.join(',')}`);
    }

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
    if (this.profiles.size > 0) {
      return; // Profiles already exist
    }

    console.log('🔧 [BrowserProfileService] Creating default browser profiles...');

    try {
      // Create Local Browser Profile (localhost only)
      await this.createProfile({
        name: 'Local Browser Profile',
        description: 'Restricted to localhost endpoints only',
        settings: {
          securitySettings: {
            allowedOrigins: [
              'http://localhost:*',
              'https://localhost:*',
              'http://127.0.0.1:*',
              'https://127.0.0.1:*',
              'http://*.local:*',
              'https://*.local:*'
            ]
          }
        }
      });

      // Create Global Browser Profile (basic security)
      await this.createProfile({
        name: 'Global Browser Profile',
        description: 'Full internet access with basic ad/tracker blocking',
        settings: {
          securitySettings: {
            blockedOrigins: [
              'https://*.ads.com',
              'https://*.doubleclick.net',
              'https://*.googleadservices.com',
              'https://*.googlesyndication.com'
            ]
          }
        }
      });

      console.log('✅ [BrowserProfileService] Default browser profiles created successfully');
    } catch (error) {
      console.error('❌ [BrowserProfileService] Failed to create default profiles:', error);
    }
  }
}
