import { inject, singleton } from 'tsyringe';
import { FileStorageManager } from './core/file-storage-manager';
import { Provider, ProviderModelSettings } from '@aglit-ai/types';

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
  providerSettings?: ProviderModelSettings;
  enableAnywhereAccess?: boolean;
  requireAnywhereAccessTwoFactor?: boolean;
  /**
   * When enabled, push notifications include full details (tool names, reasons, session content)
   * and action buttons (Approve/Reject).
   *
   * ⚠️ PRIVACY WARNING: Actionable notifications are NOT end-to-end encrypted.
   * Content passes through Apple (APNs) or Google (FCM) servers unencrypted,
   * meaning Apple/Google can read the notification content.
   *
   * Default: false (for maximum privacy - notifications only show generic messages like
   * "An agent needs your attention" without revealing what the agent is doing)
   */
  enableActionableNotifications?: boolean;
  /**
   * When enabled, all agent sessions will auto-approve tool executions without
   * requiring user confirmation. This is a global setting that affects all agents.
   *
   * Default: false (tools require explicit approval)
   */
  agentModeEnabled?: boolean;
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

    this.settings =
      (await this.storageManager.get<SystemSettings>('systemSettings', 'settings')) || {};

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
    if (process.env.NODE_ENV !== 'production') {
      console.info('[SystemSettingsService] updateSettings (raw):', updates);
      console.info('[SystemSettingsService] updateSettings (sanitized):', sanitizedUpdates);
    }

    const providerSettings = {
      ...(this.settings?.providerSettings ?? {}),
      ...(sanitizedUpdates.providerSettings ?? {}),
    };

    const providerChangeRequested = Object.prototype.hasOwnProperty.call(
      sanitizedUpdates.providerSettings ?? {},
      'chatProvider'
    );
    const visionProviderChangeRequested = Object.prototype.hasOwnProperty.call(
      sanitizedUpdates.providerSettings ?? {},
      'visionProvider'
    );

    if (
      providerChangeRequested &&
      !Object.prototype.hasOwnProperty.call(sanitizedUpdates.providerSettings ?? {}, 'chatModel')
    ) {
      providerSettings.chatModel = undefined;
    }
    if (
      visionProviderChangeRequested &&
      !Object.prototype.hasOwnProperty.call(sanitizedUpdates.providerSettings ?? {}, 'visionModel')
    ) {
      providerSettings.visionModel = undefined;
    }

    this.settings = {
      ...this.settings,
      ...sanitizedUpdates,
      providerSettings,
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

  /**
   * Check if actionable notifications are enabled (with full details and action buttons).
   * Default: false (for privacy - notifications only show generic messages)
   */
  async isActionableNotificationsEnabled(): Promise<boolean> {
    const setting = await this.getSetting<boolean>('enableActionableNotifications');
    return setting === true;
  }

  /**
   * Check if agent mode is enabled globally (auto-approve tools for all agents).
   * Default: false (tools require explicit approval)
   */
  async isAgentModeEnabled(): Promise<boolean> {
    const setting = await this.getSetting<boolean>('agentModeEnabled');
    return setting === true;
  }

  private sanitizeUpdates(updates: Partial<SystemSettings>): Partial<SystemSettings> {
    const result: Partial<SystemSettings> = { ...updates };

    if (updates.providerSettings && typeof updates.providerSettings === 'object') {
      const ps: ProviderModelSettings = {};
      if ('chatProvider' in updates.providerSettings) {
        const val = updates.providerSettings.chatProvider;
        ps.chatProvider = typeof val === 'string' ? (val as Provider) : undefined;
      }
      if ('chatModel' in updates.providerSettings) {
        const val = updates.providerSettings.chatModel;
        ps.chatModel = typeof val === 'string' ? val : undefined;
      }
      if ('visionProvider' in updates.providerSettings) {
        const val = updates.providerSettings.visionProvider;
        ps.visionProvider = typeof val === 'string' ? (val as Provider) : undefined;
      }
      if ('visionModel' in updates.providerSettings) {
        const val = updates.providerSettings.visionModel;
        ps.visionModel = typeof val === 'string' ? val : undefined;
      }
      result.providerSettings = ps;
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

    if ('enableActionableNotifications' in result) {
      if (typeof result.enableActionableNotifications === 'boolean') {
        result.enableActionableNotifications = result.enableActionableNotifications === true;
      } else {
        result.enableActionableNotifications = undefined;
      }
    }

    if ('agentModeEnabled' in result) {
      if (typeof result.agentModeEnabled === 'boolean') {
        result.agentModeEnabled = result.agentModeEnabled === true;
      } else {
        result.agentModeEnabled = undefined;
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
