import { inject, injectable } from 'tsyringe';
import { FileStorageManager } from './core/file-storage-manager';

export interface SystemSettings {
  enableAnywhereAccess?: boolean;
  updatedAt?: string;
  [key: string]: any;
}

/**
 * Service for managing system-level settings (user-agnostic)
 */
@injectable()
export class SystemSettingsService {
  private settings: SystemSettings | null = null;
  private initialized = false;

  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {}

  /**
   * Initialize and load settings from storage
   */
  private async initialize(): Promise<void> {
    if (this.initialized) {
      return;
    }

    this.settings = await this.storageManager.get<SystemSettings>('systemSettings', 'settings');
    if (!this.settings) {
      this.settings = {};
    }

    this.initialized = true;
  }

  /**
   * Get all system settings
   */
  async getSettings(): Promise<SystemSettings> {
    await this.initialize();
    return { ...this.settings };
  }

  /**
   * Get a specific setting value
   */
  async getSetting<T = any>(key: keyof SystemSettings): Promise<T | undefined> {
    await this.initialize();
    return this.settings?.[key] as T | undefined;
  }

  /**
   * Update one or more settings
   */
  async updateSettings(updates: Partial<SystemSettings>): Promise<SystemSettings> {
    await this.initialize();

    this.settings = {
      ...this.settings,
      ...updates,
      updatedAt: new Date().toISOString(),
    };

    await this.storageManager.put('systemSettings', 'settings', this.settings);

    return { ...this.settings };
  }

  /**
   * Check if anywhere access is enabled (system-level setting)
   */
  async isAnywhereAccessEnabled(): Promise<boolean> {
    const enabled = await this.getSetting<boolean>('enableAnywhereAccess');
    return enabled === true;
  }
}
