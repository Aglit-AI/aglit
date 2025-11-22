import { inject, singleton } from 'tsyringe';
import { FileStorageManager } from './core/file-storage-manager';

export interface VmExecutionConfig {
  selectedVmId?: string | null;
  sshHost?: string;
  sshPort?: number;
  sshUser?: string;
  sshPrivateKeyPath?: string;
  remoteApiPort?: number;
  localForwardPort?: number;
  lastActivatedAt?: string;
  workerMode?: boolean;
}

export interface SystemSettings {
  enableAnywhereAccess?: boolean;
  requireAnywhereAccessTwoFactor?: boolean;
  provider?: string;
  model?: string;
  runInVirtualMachine?: boolean;
  vmExecutionConfig?: VmExecutionConfig | null;
  updatedAt?: string;
  mockSessionId?: string;
  [key: string]: any;
}

/**
 * Service for managing system-level settings (user-agnostic)
 */
@singleton()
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

    const providerChangeRequested = Object.prototype.hasOwnProperty.call(
      sanitizedUpdates,
      'provider'
    );
    const providerChanged =
      providerChangeRequested && sanitizedUpdates.provider !== this.settings?.provider;

    if (providerChanged && !Object.prototype.hasOwnProperty.call(sanitizedUpdates, 'model')) {
      sanitizedUpdates.model = undefined;
    }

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
    // Default to enabled unless explicitly set to false so existing installs
    // keep Anywhere Access without requiring a manual toggle.
    return enabled !== false;
  }

  /**
   * Determine whether anywhere access requires two-factor verification
   */
  async isAnywhereAccessTwoFactorRequired(): Promise<boolean> {
    const setting = await this.getSetting<boolean>('requireAnywhereAccessTwoFactor');
    return setting !== false;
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

    if ('runInVirtualMachine' in result) {
      if (typeof result.runInVirtualMachine === 'boolean') {
        result.runInVirtualMachine = result.runInVirtualMachine === true;
      } else {
        result.runInVirtualMachine = undefined;
      }
    }

    if ('requireAnywhereAccessTwoFactor' in result) {
      if (typeof result.requireAnywhereAccessTwoFactor === 'boolean') {
        result.requireAnywhereAccessTwoFactor = result.requireAnywhereAccessTwoFactor !== false;
      } else {
        result.requireAnywhereAccessTwoFactor = undefined;
      }
    }

    if ('vmExecutionConfig' in result) {
      if (result.vmExecutionConfig && typeof result.vmExecutionConfig === 'object') {
        result.vmExecutionConfig = this.sanitizeVmExecutionConfig(result.vmExecutionConfig);
      } else {
        result.vmExecutionConfig = undefined;
      }
    }

    return result;
  }

  private sanitizeVmExecutionConfig(config: VmExecutionConfig): VmExecutionConfig {
    const sanitized: VmExecutionConfig = {};

    if (config.selectedVmId === null) {
      sanitized.selectedVmId = null;
    } else if (typeof config.selectedVmId === 'string' && config.selectedVmId.trim()) {
      sanitized.selectedVmId = config.selectedVmId.trim();
    }

    if (config.sshHost === null) {
      sanitized.sshHost = undefined;
    } else if (typeof config.sshHost === 'string' && config.sshHost.trim()) {
      sanitized.sshHost = config.sshHost.trim();
    }

    if (config.sshUser === null) {
      sanitized.sshUser = undefined;
    } else if (typeof config.sshUser === 'string' && config.sshUser.trim()) {
      sanitized.sshUser = config.sshUser.trim();
    }

    if (config.sshPrivateKeyPath === null) {
      sanitized.sshPrivateKeyPath = undefined;
    } else if (typeof config.sshPrivateKeyPath === 'string' && config.sshPrivateKeyPath.trim()) {
      sanitized.sshPrivateKeyPath = config.sshPrivateKeyPath.trim();
    }

    if (config.sshPort === null) {
      sanitized.sshPort = undefined;
    } else if (typeof config.sshPort === 'number' && Number.isFinite(config.sshPort)) {
      sanitized.sshPort = Math.max(1, Math.floor(config.sshPort));
    }

    if (config.remoteApiPort === null) {
      sanitized.remoteApiPort = undefined;
    } else if (typeof config.remoteApiPort === 'number' && Number.isFinite(config.remoteApiPort)) {
      sanitized.remoteApiPort = Math.max(1, Math.floor(config.remoteApiPort));
    }

    if (config.localForwardPort === null) {
      sanitized.localForwardPort = undefined;
    } else if (
      typeof config.localForwardPort === 'number' &&
      Number.isFinite(config.localForwardPort)
    ) {
      sanitized.localForwardPort = Math.max(1, Math.floor(config.localForwardPort));
    }

    if (typeof config.lastActivatedAt === 'string' && config.lastActivatedAt.trim()) {
      sanitized.lastActivatedAt = config.lastActivatedAt;
    }

    if (typeof config.workerMode === 'boolean') {
      sanitized.workerMode = config.workerMode;
    }

    return sanitized;
  }
}
