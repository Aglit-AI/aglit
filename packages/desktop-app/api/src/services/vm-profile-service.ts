import { singleton } from 'tsyringe';
import { VMProfile } from '@aglit-ai/types';

@singleton()
export class VMProfileService {
  private profiles: Map<string, VMProfile> = new Map();

  constructor() {
    this.initializeDefaultProfiles();
  }

  private initializeDefaultProfiles(): void {
    const defaultProfiles: VMProfile[] = [
      {
        id: 'ubuntu-dev',
        name: 'Ubuntu Development',
        description: 'Ubuntu 22.04 LTS with development tools',
        ostype: 'Ubuntu_64',
        resources: {
          cpu: 2,
          memory: 2048, // 2GB
          vram: 128,
          disk: 20 * 1024, // 20GB in MB
        },
        network: {
          type: 'nat',
          natRules: [
            { name: 'ssh', protocol: 'tcp', hostPort: 2222, guestPort: 22 },
            { name: 'web', protocol: 'tcp', hostPort: 8080, guestPort: 80 },
          ],
        },
        boot: {
          order: ['disk', 'dvd', 'none', 'none'],
          acpi: true,
          ioapic: true,
          pae: true,
        },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: 'ubuntu-minimal',
        name: 'Ubuntu Minimal',
        description: 'Lightweight Ubuntu for basic agent tasks',
        ostype: 'Ubuntu_64',
        resources: {
          cpu: 1,
          memory: 1024, // 1GB
          vram: 64,
          disk: 10 * 1024, // 10GB in MB
        },
        network: {
          type: 'nat',
          natRules: [{ name: 'ssh', protocol: 'tcp', hostPort: 2223, guestPort: 22 }],
        },
        boot: {
          order: ['disk', 'dvd', 'none', 'none'],
          acpi: true,
          ioapic: false,
          pae: false,
        },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: 'ubuntu-secure',
        name: 'Ubuntu Secure',
        description: 'Isolated Ubuntu with no network access',
        ostype: 'Ubuntu_64',
        resources: {
          cpu: 1,
          memory: 1024, // 1GB
          vram: 64,
          disk: 8 * 1024, // 8GB in MB
        },
        network: {
          type: 'none', // No network access
        },
        boot: {
          order: ['disk', 'dvd', 'none', 'none'],
          acpi: true,
          ioapic: false,
          pae: false,
        },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: 'macos-dev',
        name: 'macOS Development',
        description: 'macOS Ventura for iOS/macOS development',
        ostype: 'MacOS_64',
        resources: {
          cpu: 4,
          memory: 8192, // 8GB (macOS needs more RAM)
          vram: 512,
          disk: 80 * 1024, // 80GB in MB (macOS needs more space)
        },
        network: {
          type: 'nat',
          natRules: [
            { name: 'ssh', protocol: 'tcp', hostPort: 2224, guestPort: 22 },
            { name: 'vnc', protocol: 'tcp', hostPort: 5900, guestPort: 5900 },
            { name: 'xcode-server', protocol: 'tcp', hostPort: 20300, guestPort: 20300 },
          ],
        },
        boot: {
          order: ['disk', 'dvd', 'none', 'none'],
          acpi: true,
          ioapic: true,
          pae: true,
        },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: 'windows-dev',
        name: 'Windows Development',
        description: 'Windows 10 with development tools',
        ostype: 'Windows10_64',
        resources: {
          cpu: 4,
          memory: 4096, // 4GB
          vram: 256,
          disk: 50 * 1024, // 50GB in MB
        },
        network: {
          type: 'nat',
          natRules: [
            { name: 'rdp', protocol: 'tcp', hostPort: 3389, guestPort: 3389 },
            { name: 'web', protocol: 'tcp', hostPort: 8081, guestPort: 80 },
          ],
        },
        boot: {
          order: ['disk', 'dvd', 'none', 'none'],
          acpi: true,
          ioapic: true,
          pae: true,
        },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];

    defaultProfiles.forEach(profile => {
      this.profiles.set(profile.id, profile);
    });
  }

  async createProfile(profile: Omit<VMProfile, 'id' | 'createdAt' | 'updatedAt'>): Promise<string> {
    const id = `profile_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const now = new Date().toISOString();

    const newProfile: VMProfile = {
      ...profile,
      id,
      createdAt: now,
      updatedAt: now,
    };

    this.profiles.set(id, newProfile);
    return id;
  }

  async updateProfile(
    profileId: string,
    updates: Partial<Omit<VMProfile, 'id' | 'createdAt'>>
  ): Promise<void> {
    const existingProfile = this.profiles.get(profileId);
    if (!existingProfile) {
      throw new Error(`Profile not found: ${profileId}`);
    }

    const updatedProfile: VMProfile = {
      ...existingProfile,
      ...updates,
      id: profileId, // Ensure ID cannot be changed
      createdAt: existingProfile.createdAt, // Preserve creation time
      updatedAt: new Date().toISOString(),
    };

    this.profiles.set(profileId, updatedProfile);
  }

  async deleteProfile(profileId: string): Promise<void> {
    if (!this.profiles.has(profileId)) {
      throw new Error(`Profile not found: ${profileId}`);
    }

    // Prevent deletion of default profiles
    const defaultProfileIds = ['ubuntu-dev', 'ubuntu-minimal', 'ubuntu-secure', 'windows-dev'];
    if (defaultProfileIds.includes(profileId)) {
      throw new Error(`Cannot delete default profile: ${profileId}`);
    }

    this.profiles.delete(profileId);
  }

  async getProfile(profileId: string): Promise<VMProfile> {
    const profile = this.profiles.get(profileId);
    if (!profile) {
      throw new Error(`Profile not found: ${profileId}`);
    }

    return { ...profile }; // Return a copy
  }

  async listProfiles(): Promise<VMProfile[]> {
    return Array.from(this.profiles.values()).map(profile => ({ ...profile }));
  }

  async getDefaultProfiles(): Promise<VMProfile[]> {
    const defaultProfileIds = ['ubuntu-dev', 'ubuntu-minimal', 'ubuntu-secure', 'windows-dev'];
    const defaultProfiles: VMProfile[] = [];

    for (const id of defaultProfileIds) {
      const profile = this.profiles.get(id);
      if (profile) {
        defaultProfiles.push({ ...profile });
      }
    }

    return defaultProfiles;
  }

  async createFromTemplate(
    templateName: string,
    customizations: Partial<VMProfile>
  ): Promise<string> {
    let templateProfile: VMProfile | undefined;

    // Find template by name or ID
    for (const profile of this.profiles.values()) {
      if (profile.name === templateName || profile.id === templateName) {
        templateProfile = profile;
        break;
      }
    }

    if (!templateProfile) {
      throw new Error(`Template not found: ${templateName}`);
    }

    // Create new profile from template with customizations
    const profileData = {
      ...templateProfile,
      ...customizations,
      name: customizations.name || `${templateProfile.name} (Copy)`,
      description: customizations.description || `Copy of ${templateProfile.description}`,
    };

    // Remove ID fields so createProfile generates new ones
    const { id, createdAt, updatedAt, ...profileWithoutIds } = profileData;

    return this.createProfile(profileWithoutIds);
  }

  async validateProfile(
    profile: Omit<VMProfile, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<string[]> {
    const errors: string[] = [];

    // Validate name
    if (!profile.name || profile.name.trim().length === 0) {
      errors.push('Profile name is required');
    }

    // Validate OS type
    const validOSTypes = [
      'Ubuntu_64',
      'Ubuntu32',
      'Windows10_64',
      'Windows10',
      'Windows11_64',
      'Windows7_64',
      'Windows7',
      'MacOS_64',
      'RedHat_64',
      'RedHat',
      'Debian_64',
      'Debian',
      'Fedora_64',
      'Fedora',
    ];

    if (!validOSTypes.includes(profile.ostype)) {
      errors.push(`Invalid OS type: ${profile.ostype}`);
    }

    // Validate resources
    if (profile.resources.cpu < 1 || profile.resources.cpu > 32) {
      errors.push('CPU count must be between 1 and 32');
    }

    if (profile.resources.memory < 512 || profile.resources.memory > 32768) {
      errors.push('Memory must be between 512MB and 32GB');
    }

    if (profile.resources.vram < 8 || profile.resources.vram > 512) {
      errors.push('Video RAM must be between 8MB and 512MB');
    }

    if (profile.resources.disk < 1024 || profile.resources.disk > 1024 * 1024) {
      errors.push('Disk size must be between 1GB and 1TB');
    }

    // Validate network
    const validNetworkTypes = ['none', 'nat', 'bridged', 'hostonly', 'intnet'];
    if (!validNetworkTypes.includes(profile.network.type)) {
      errors.push(`Invalid network type: ${profile.network.type}`);
    }

    // Validate NAT rules if present
    if (profile.network.natRules) {
      for (const rule of profile.network.natRules) {
        if (!rule.name || rule.name.trim().length === 0) {
          errors.push('NAT rule name is required');
        }

        if (!['tcp', 'udp'].includes(rule.protocol)) {
          errors.push(`Invalid protocol: ${rule.protocol}`);
        }

        if (rule.hostPort < 1 || rule.hostPort > 65535) {
          errors.push(`Invalid host port: ${rule.hostPort}`);
        }

        if (rule.guestPort < 1 || rule.guestPort > 65535) {
          errors.push(`Invalid guest port: ${rule.guestPort}`);
        }
      }
    }

    // Validate boot order
    const validBootDevices = ['floppy', 'dvd', 'disk', 'net', 'none'];
    for (const device of profile.boot.order) {
      if (!validBootDevices.includes(device)) {
        errors.push(`Invalid boot device: ${device}`);
      }
    }

    return errors;
  }

  async cloneProfile(sourceProfileId: string, newName: string): Promise<string> {
    const sourceProfile = await this.getProfile(sourceProfileId);

    return this.createProfile({
      ...sourceProfile,
      name: newName,
      description: `Clone of ${sourceProfile.name}`,
    });
  }

  async getProfilesByOSType(ostype: string): Promise<VMProfile[]> {
    return Array.from(this.profiles.values())
      .filter(profile => profile.ostype === ostype)
      .map(profile => ({ ...profile }));
  }

  async searchProfiles(query: string): Promise<VMProfile[]> {
    const lowerQuery = query.toLowerCase();

    return Array.from(this.profiles.values())
      .filter(
        profile =>
          profile.name.toLowerCase().includes(lowerQuery) ||
          (profile.description && profile.description.toLowerCase().includes(lowerQuery)) ||
          profile.ostype.toLowerCase().includes(lowerQuery)
      )
      .map(profile => ({ ...profile }));
  }
}
