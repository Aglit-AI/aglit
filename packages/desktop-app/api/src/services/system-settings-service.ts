import { inject, injectable } from 'tsyringe';
import { FileStorageManager } from './core/file-storage-manager';

export interface SystemSettings {
  enableAnywhereAccess?: boolean;
  provider?: string;
  model?: string;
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

    const sanitizedUpdates = this.sanitizeUpdates(updates);

    this.settings = {
      ...this.settings,
      ...sanitizedUpdates,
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

  private sanitizeUpdates(updates: Partial<SystemSettings>): Partial<SystemSettings> {
    const result: Partial<SystemSettings> = { ...updates };

    if ('provider' in result) {
      if (typeof result.provider === 'string') {
        const trimmed = result.provider.trim();
        result.provider = trimmed.length > 0 ? trimmed : undefined;
      } else {
        result.provider = undefined;
      }
    }

    if ('model' in result) {
      if (typeof result.model === 'string') {
        const trimmed = result.model.trim();
        result.model = trimmed.length > 0 ? trimmed : undefined;
      } else {
        result.model = undefined;
      }
    }

    return result;
  }
}
