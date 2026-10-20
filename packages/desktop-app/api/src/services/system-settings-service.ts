import { delay, inject, singleton } from 'tsyringe';
import { FileStorageManager } from './core/file-storage-manager';
import {
  sanitizeAglitRouteTargets,
  Provider,
  ProviderModelSettings,
  RegisteredEndpoint,
  TTSProvider,
  STTProvider,
} from '@aglit-ai/types';

export interface WorkerExecutionPolicy {
  workerMode?: boolean;
}

export interface NativeExecutionAdmissionPort {
  admitLocalExecution(): Promise<void>;
  getLocalReadEpoch(): number | null;
  subscribe(listener: () => void): () => void;
}

export class NativeExecutionAdmissionError extends Error {
  readonly status = 410;
  readonly code = 'legacy_vm_execution_retired';
  constructor() { super('The retired VM execution selection cannot run here. Use the current native VM setup.'); }
}

export interface SystemSettings {
  providerSettings?: ProviderModelSettings;
  enableAnywhereAccess?: boolean;
  requireAnywhereAccessTwoFactor?: boolean;
  /**
   * Optional user-facing label for this computer in Anywhere Access flows.
   * Defaults to the local computer hostname when unset.
   */
  remoteAccessDeviceName?: string;
  /**
   * Stable per-install device identifier used for Anywhere Access registration.
   * Generated once and persisted to avoid per-session/per-agent drift.
   */
  remoteAccessDeviceId?: string;
  /**
   * When enabled, show advanced workspace navigation and builder surfaces.
   * Default: false
   */
  developerModeEnabled?: boolean;
  /**
   * When enabled, this computer is treated as a shared demo machine and remote
   * workspace links can show a monitoring disclaimer.
   * Default: false
   */
  isDemoComputer?: boolean;
  /**
   * When enabled in developer mode on macOS, hide the Dock icon and all Aglit
   * windows until the user presses Escape 10 times.
   * Default: false
   */
  demoModeEnabled?: boolean;
  smartHomeSettings?: {
    baseUrl?: string;
    accessToken?: string;
  };
  /**
   * Tool approval mode default for sessions.
   * - all: approvals required for all tools
   * - read_only: allow auto-execute for read-only tools
   * - intelligent: ask only for high-risk tool actions
   * - none: auto-approve all tools (agent mode)
   */
  toolApprovalMode?: 'all' | 'read_only' | 'intelligent' | 'none';
  /**
   * When enabled, the agent receives frontmost app/window context in prompts
   * so it can tailor suggestions to what the user is doing.
   * Default: true
   */
  proactiveAgentModeEnabled?: boolean;
  /**
   * When enabled, the agent proactively learns from UI interactions (screen
   * captures, activity analysis) to propose shortcuts and automations.
   * Default: false
   */
  proactiveUILearningEnabled?: boolean;
  /**
   * When enabled, wake words can summon agents into a new voice window.
   * Default: false
   */
  wakeWordSummonEnabled?: boolean;
  /**
   * Mode for wake word summon - 'voice' opens voice chat, 'text' opens text chat.
   * Default: 'voice'
   */
  wakeWordSummonMode?: 'voice' | 'text';
  /**
   * When enabled, interactive learning UI captures voice annotations.
   * Default: false
   */
  interactiveLearningEnabled?: boolean;
  /**
   * When enabled, interactive learning uses diarization for voice processing.
   * Default: false
   */
  interactiveLearningDiarizationEnabled?: boolean;
  /**
   * When enabled, agent learning service can generate proposals from completed sessions.
   * Default: false
   */
  agentLearningEnabled?: boolean;
  /**
   * When enabled, hidden/ephemeral chats appear in session history.
   * Default: false
   */
  showHiddenChats?: boolean;
  /**
   * When enabled, show the enterprise Chrome extension setup dialog.
   * Default: false
   */
  showEnterpriseExtensionSetup?: boolean;
  /**
   * When enabled, biometric authentication (Touch ID) is required for tool approvals.
   * Default: true
   */
  biometricToolApprovalEnabled?: boolean;
  /**
   * When enabled, reasoning/thinking text is spoken aloud via TTS.
   * Default: false
   */
  speakReasoningEnabled?: boolean;
  /**
   * When enabled, pending tool approvals can be approved/rejected by voice.
   * Default: false
   */
  voiceBasedApprovalsEnabled?: boolean;
  vmExecutionConfig?: WorkerExecutionPolicy | null;
  /** ISO timestamp of when the app was first installed (set once, never overwritten). */
  installedAt?: string;
  updatedAt?: string;
  mockSessionId?: string;
  agentLearningToolFixResponse?: string;
  agentLearningSessionResponse?: string;
  [key: string]: any;
}

/**
 * Service for managing system-level settings (user-agnostic)
 */
@singleton()
export class SystemSettingsService {
  private static readonly SETTINGS_DATABASE = 'system-settings';
  private static readonly SETTINGS_CACHE_TTL_MS = 5_000;
  private cachedSettings: SystemSettings | null = null;
  private cacheExpiresAt = 0;
  private settingsRead: Promise<SystemSettings> | null = null;
  private localChatEpoch = 0;
  private committedSettingsGeneration = 0;
  private localChatWrites = 0;
  private readonly localChatListeners = new Set<() => void>();
  private executionSettingsEpoch = 0;
  private executionAdmission?: NativeExecutionAdmissionPort;

  registerExecutionAdmission(admission: NativeExecutionAdmissionPort): void {
    if (this.executionAdmission && this.executionAdmission !== admission) throw new Error('Native execution admission is already registered');
    if (this.executionAdmission) return;
    this.executionAdmission = admission;
    admission.subscribe(() => this.invalidateLocalChatRouting(false));
    this.invalidateLocalChatRouting(false);
  }

  async admitLocalExecution(): Promise<void> {
    if (!this.executionAdmission) throw new NativeExecutionAdmissionError();
    await this.executionAdmission.admitLocalExecution();
  }

  getExecutionSettingsEpoch(): number | null {
    return this.cachedSettings && Date.now() < this.cacheExpiresAt && this.localChatWrites === 0
      ? this.executionSettingsEpoch : null;
  }

  /** Synchronous memory-only fence. Cloud accounts are not local OS-profile authority. */
  getLocalChatReadEpoch(): number | null {
    if (!this.cachedSettings || Date.now() >= this.cacheExpiresAt) {
      // Never perform I/O in the synchronous IPC getter. The existing coalesced
      // read refreshes separately; an expired authority cannot paint warm history.
      void this.getSettings().catch(() => {});
      return null;
    }
    return this.cachedSettings && this.localChatWrites === 0 && this.executionAdmission?.getLocalReadEpoch() != null
      ? this.localChatEpoch : null;
  }

  subscribeLocalChatRouting(listener: () => void): () => void {
    this.localChatListeners.add(listener);
    return () => { this.localChatListeners.delete(listener); };
  }

  private invalidateLocalChatRouting(settingsChanged = true): void {
    if (settingsChanged) this.executionSettingsEpoch++;
    this.localChatEpoch++;
    for (const listener of this.localChatListeners) {
      try { listener(); } catch { /* Presentation listeners cannot interrupt settings writes. */ }
    }
  }


  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {}

  /**
   * Get all system settings. Settings are read through a write-through cache so request middleware
   * does not repeatedly read and parse the same tiny file. Writes update the cache immediately;
   * out-of-process changes become visible after the bounded TTL.
   */
  async getSettings(): Promise<SystemSettings> {
    if (this.cachedSettings && Date.now() < this.cacheExpiresAt) {
      return { ...this.cachedSettings };
    }
    if (!this.settingsRead) {
      const readGeneration = this.committedSettingsGeneration;
      this.settingsRead = this.storageManager
        .get<SystemSettings>(SystemSettingsService.SETTINGS_DATABASE, 'settings')
        .then(settings => {
          const resolved = settings || {};
          // A read started before a write must not replace the committed cache.
          if (readGeneration !== this.committedSettingsGeneration && this.cachedSettings) return this.cachedSettings;
          if (this.cachedSettings && JSON.stringify([
            this.cachedSettings.runInVirtualMachine, this.cachedSettings.vmExecutionConfig,
            this.cachedSettings.remoteAccessDeviceId,
          ]) !== JSON.stringify([resolved.runInVirtualMachine, resolved.vmExecutionConfig, resolved.remoteAccessDeviceId]))
            this.invalidateLocalChatRouting();
          this.cachedSettings = resolved;
          this.cacheExpiresAt = Date.now() + SystemSettingsService.SETTINGS_CACHE_TTL_MS;
          return resolved;
        })
        .finally(() => {
          this.settingsRead = null;
        });
    }
    return { ...(await this.settingsRead) };
  }

  /**
   * Stamp `installedAt` if it hasn't been set yet.
   * Call once at app startup; subsequent calls are no-ops.
   */
  async ensureInstalledAt(): Promise<void> {
    const settings = await this.getSettings();
    if (!settings.installedAt) {
      const updatedSettings = {
        ...settings,
        installedAt: new Date().toISOString(),
      };
      await this.storageManager.put(
        SystemSettingsService.SETTINGS_DATABASE,
        'settings',
        updatedSettings
      );
      this.committedSettingsGeneration++;
      this.cachedSettings = updatedSettings;
      this.cacheExpiresAt = Date.now() + SystemSettingsService.SETTINGS_CACHE_TTL_MS;
    }
  }

  /**
   * Get a specific setting value
   */
  async getSetting<T = any>(key: keyof SystemSettings): Promise<T | undefined> {
    const settings = await this.getSettings();
    return settings?.[key] as T | undefined;
  }

  /**
   * Update one or more settings
   */
  async updateSettings(updates: Partial<SystemSettings>): Promise<SystemSettings> {
    if (Object.prototype.hasOwnProperty.call(updates, 'runInVirtualMachine')) throw new Error('VM preference is retired; use native VM setup');
    if (Object.prototype.hasOwnProperty.call(updates, 'selectedVmId')) throw new Error('Legacy VM selection is retired');
    // Fence before the first await; no receipt may be issued across a pending write.
    this.localChatWrites++;
    this.invalidateLocalChatRouting();
    try {
    // Read current settings fresh from disk
    const currentSettings = await this.getSettings();

    const sanitizedUpdates = this.sanitizeUpdates(updates);
    if (Object.prototype.hasOwnProperty.call(sanitizedUpdates, 'vmExecutionConfig')) {
      const existing = currentSettings.vmExecutionConfig;
      if (existing != null && (typeof existing !== 'object' || Array.isArray(existing)))
        throw new Error('Preserve unsupported saved VM configuration');
      // Current worker policy must not erase an assigned retired transport.
      sanitizedUpdates.vmExecutionConfig = { ...existing, ...sanitizedUpdates.vmExecutionConfig };
    }
    if (process.env.NODE_ENV !== 'production') {
      console.info('[SystemSettingsService] updateSettings (raw):', updates);
      console.info('[SystemSettingsService] updateSettings (sanitized):', sanitizedUpdates);
    }

    const providerSettings = {
      ...(currentSettings?.providerSettings ?? {}),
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

    const newSettings: SystemSettings = {
      ...currentSettings,
      ...sanitizedUpdates,
      providerSettings,
      installedAt: currentSettings.installedAt ?? new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await this.storageManager.put(SystemSettingsService.SETTINGS_DATABASE, 'settings', newSettings);
    this.committedSettingsGeneration++;
    this.cachedSettings = newSettings;
    this.cacheExpiresAt = Date.now() + SystemSettingsService.SETTINGS_CACHE_TTL_MS;

    return { ...newSettings };
    } finally {
      this.localChatWrites--;
      this.invalidateLocalChatRouting();
    }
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
    // Per-device managed config: the device launcher / supervisor sets
    // AGLIT_MANAGED_REQUIRE_TWO_FACTOR (sourced from that specific device's
    // config in the managed device registry / per-device settings) into the
    // env for the process tree of *that* device. This lets different managed
    // devices have independent 2FA requirements for their remote/E2E access.
    const perDevice = process.env.AGLIT_MANAGED_REQUIRE_TWO_FACTOR;
    if (perDevice != null) {
      const v = perDevice.trim().toLowerCase();
      if (v === '1' || v === 'true' || v === 'yes') return true;
      if (v === '0' || v === 'false' || v === 'no') return false;
    }

    const setting = await this.getSetting<boolean>('requireAnywhereAccessTwoFactor');
    if (setting !== undefined && setting !== null) {
      // Explicit user configuration (global setting, or per managed device
      // via its device config which can drive the env above or the persisted
      // setting) always wins.
      return setting !== false;
    }

    if (process.env.AGLIT_MANAGED_DEVICE === '1' || !!process.env.AGLIT_MANAGED_DEVICE_ID) {
      // Default for managed devices when nothing is explicitly configured for
      // this device: no 2FA (seamless remote desktop for managed fleets).
      return false;
    }

    // Non-managed default: require 2FA unless explicitly set to false.
    return true;
  }

  /**
   * Check if developer mode is enabled.
   * Default: false
   */
  async isDeveloperModeEnabled(): Promise<boolean> {
    const setting = await this.getSetting<boolean>('developerModeEnabled');
    return setting === true;
  }

  /**
   * Check if this computer is marked as a demo computer.
   * Default: false
   */
  async isDemoComputer(): Promise<boolean> {
    const setting = await this.getSetting<boolean>('isDemoComputer');
    return setting === true;
  }

  /**
   * Check if macOS demo mode is enabled.
   * Default: false
   */
  async isDemoModeEnabled(): Promise<boolean> {
    const setting = await this.getSetting<boolean>('demoModeEnabled');
    return setting === true;
  }

  /**
   * Get the default tool approval mode.
   * Default: 'intelligent' (ask only for high-risk tool actions).
   */
  async getToolApprovalMode(): Promise<'all' | 'read_only' | 'intelligent' | 'none'> {
    const setting = await this.getSetting<'all' | 'read_only' | 'intelligent' | 'none'>(
      'toolApprovalMode'
    );
    if (process.env.AGLIT_MANAGED_DEVICE === '1' && setting === 'all') {
      return 'intelligent';
    }
    if (setting === 'all') {
      return setting;
    }
    if (setting === 'read_only') {
      return setting;
    }
    if (setting === 'intelligent') {
      return setting;
    }
    if (setting === 'none') {
      return setting;
    }
    return 'intelligent';
  }

  /**
   * Check if proactive agent mode is enabled (frontmost app context in prompts).
   * Default: true
   */
  async isProactiveAgentModeEnabled(): Promise<boolean> {
    const setting = await this.getSetting<boolean>('proactiveAgentModeEnabled');
    return setting !== false;
  }

  /**
   * Check if proactive UI learning is enabled (screen analysis, activity learning).
   * Default: false
   */
  async isProactiveUILearningEnabled(): Promise<boolean> {
    const setting = await this.getSetting<boolean>('proactiveUILearningEnabled');
    return setting === true;
  }

  /**
   * Check if wake word summon is enabled (wake word opens a new voice window).
   * Default: false
   */
  async isWakeWordSummonEnabled(): Promise<boolean> {
    const setting = await this.getSetting<boolean>('wakeWordSummonEnabled');
    return setting === true;
  }

  /**
   * Check if interactive learning is enabled.
   * Default: false
   */
  async isInteractiveLearningEnabled(): Promise<boolean> {
    const setting = await this.getSetting<boolean>('interactiveLearningEnabled');
    return setting === true;
  }

  /**
   * Check if interactive learning diarization is enabled.
   * Default: false
   */
  async isInteractiveLearningDiarizationEnabled(): Promise<boolean> {
    const setting = await this.getSetting<boolean>('interactiveLearningDiarizationEnabled');
    return setting === true;
  }

  /**
   * Check if agent learning service is enabled.
   * Default: false
   */
  async isAgentLearningEnabled(): Promise<boolean> {
    const setting = await this.getSetting<boolean>('agentLearningEnabled');
    return setting === true;
  }

  /**
   * Check if hidden chats should be shown in history.
   * Default: false
   */
  async isShowHiddenChatsEnabled(): Promise<boolean> {
    const setting = await this.getSetting<boolean>('showHiddenChats');
    return setting === true;
  }

  /**
   * Check if enterprise extension setup dialog should be shown.
   * Default: false
   */
  async isShowEnterpriseExtensionSetupEnabled(): Promise<boolean> {
    const setting = await this.getSetting<boolean>('showEnterpriseExtensionSetup');
    return setting === true;
  }

  /**
   * Check if biometric authentication is required for tool approvals.
   * Default: false
   */
  async isBiometricToolApprovalEnabled(): Promise<boolean> {
    const setting = await this.getSetting<boolean>('biometricToolApprovalEnabled');
    return setting === true;
  }

  /**
   * Check if speak reasoning is enabled (TTS reads reasoning text aloud).
   * Default: false
   */
  async isSpeakReasoningEnabled(): Promise<boolean> {
    const setting = await this.getSetting<boolean>('speakReasoningEnabled');
    return setting === true;
  }

  /**
   * Check if voice-based approvals are enabled.
   * Default: false
   */
  async isVoiceBasedApprovalsEnabled(): Promise<boolean> {
    const setting = await this.getSetting<boolean>('voiceBasedApprovalsEnabled');
    return setting === true;
  }

  private sanitizeUpdates(updates: Partial<SystemSettings>): Partial<SystemSettings> {
    const result: Partial<SystemSettings> = { ...updates };

    if (updates.providerSettings && typeof updates.providerSettings === 'object') {
      const ps: ProviderModelSettings = {};

      // Chat provider settings
      if ('chatProvider' in updates.providerSettings) {
        const val = updates.providerSettings.chatProvider;
        ps.chatProvider = typeof val === 'string' ? (val as Provider) : undefined;
      }
      if ('chatModel' in updates.providerSettings) {
        const val = updates.providerSettings.chatModel;
        ps.chatModel = typeof val === 'string' ? val : undefined;
      }
      if ('aglitRoutedProvider' in updates.providerSettings) {
        const val = updates.providerSettings.aglitRoutedProvider;
        ps.aglitRoutedProvider = typeof val === 'string' ? (val as Provider) : undefined;
      }
      if ('aglitRoutedModel' in updates.providerSettings) {
        const val = updates.providerSettings.aglitRoutedModel;
        ps.aglitRoutedModel = typeof val === 'string' ? val : undefined;
      }
      if ('aglitRouteTargets' in updates.providerSettings) {
        const val = updates.providerSettings.aglitRouteTargets;
        ps.aglitRouteTargets = Array.isArray(val) ? sanitizeAglitRouteTargets(val) : undefined;
      }
      if ('chatEndpointId' in updates.providerSettings) {
        const val = updates.providerSettings.chatEndpointId;
        ps.chatEndpointId = typeof val === 'string' ? val : undefined;
      }

      // Vision provider settings
      if ('visionProvider' in updates.providerSettings) {
        const val = updates.providerSettings.visionProvider;
        ps.visionProvider = typeof val === 'string' ? (val as Provider) : undefined;
      }
      if ('visionModel' in updates.providerSettings) {
        const val = updates.providerSettings.visionModel;
        ps.visionModel = typeof val === 'string' ? val : undefined;
      }
      if ('visionEndpointId' in updates.providerSettings) {
        const val = updates.providerSettings.visionEndpointId;
        ps.visionEndpointId = typeof val === 'string' ? val : undefined;
      }

      // TTS provider settings
      if ('ttsProvider' in updates.providerSettings) {
        const val = updates.providerSettings.ttsProvider;
        const validTtsProviders: TTSProvider[] = ['cartesia', 'custom'];
        ps.ttsProvider =
          typeof val === 'string' && validTtsProviders.includes(val as TTSProvider)
            ? (val as TTSProvider)
            : undefined;
      }
      if ('ttsModel' in updates.providerSettings) {
        const val = updates.providerSettings.ttsModel;
        ps.ttsModel = typeof val === 'string' ? val : undefined;
      }
      if ('ttsVoice' in updates.providerSettings) {
        const val = updates.providerSettings.ttsVoice;
        ps.ttsVoice = typeof val === 'string' ? val : undefined;
      }
      if ('ttsEndpointId' in updates.providerSettings) {
        const val = updates.providerSettings.ttsEndpointId;
        ps.ttsEndpointId = typeof val === 'string' ? val : undefined;
      }
      if ('ttsSpeed' in updates.providerSettings) {
        const val = updates.providerSettings.ttsSpeed;
        // Validate speed is between 0.5 and 2.0
        if (typeof val === 'number' && Number.isFinite(val)) {
          ps.ttsSpeed = Math.max(0.5, Math.min(2.0, val));
        }
      }
      if ('voicePersonality' in updates.providerSettings) {
        const val = updates.providerSettings.voicePersonality;
        const validPersonalities = [
          'professional',
          'casual',
          'energetic',
          'calm',
          'empathetic',
        ] as const;
        ps.voicePersonality =
          typeof val === 'string' && validPersonalities.includes(val as any)
            ? (val as (typeof validPersonalities)[number])
            : undefined;
      }

      // STT provider settings
      if ('sttProvider' in updates.providerSettings) {
        const val = updates.providerSettings.sttProvider;
        const validSttProviders: STTProvider[] = ['cartesia', 'custom'];
        ps.sttProvider =
          typeof val === 'string' && validSttProviders.includes(val as STTProvider)
            ? (val as STTProvider)
            : undefined;
      }
      if ('sttModel' in updates.providerSettings) {
        const val = updates.providerSettings.sttModel;
        ps.sttModel = typeof val === 'string' ? val : undefined;
      }
      if ('sttEndpointId' in updates.providerSettings) {
        const val = updates.providerSettings.sttEndpointId;
        ps.sttEndpointId = typeof val === 'string' ? val : undefined;
      }

      // Custom endpoints
      if ('customEndpoints' in updates.providerSettings) {
        const endpoints = updates.providerSettings.customEndpoints;
        if (Array.isArray(endpoints)) {
          ps.customEndpoints = this.sanitizeCustomEndpoints(endpoints);
        }
      }

      result.providerSettings = ps;
    }

    if ('remoteAccessDeviceId' in updates) {
      const val = updates.remoteAccessDeviceId;
      result.remoteAccessDeviceId = typeof val === 'string' && val.trim() ? val.trim() : undefined;
    }

    if ('remoteAccessDeviceName' in updates) {
      const val = updates.remoteAccessDeviceName;
      result.remoteAccessDeviceName =
        typeof val === 'string' && val.trim() ? val.trim() : undefined;
    }

    if ('interactiveLearningEnabled' in updates) {
      const val = updates.interactiveLearningEnabled;
      result.interactiveLearningEnabled = typeof val === 'boolean' ? val : undefined;
    }

    if ('interactiveLearningDiarizationEnabled' in updates) {
      const val = updates.interactiveLearningDiarizationEnabled;
      result.interactiveLearningDiarizationEnabled = typeof val === 'boolean' ? val : undefined;
    }

    if ('agentLearningEnabled' in updates) {
      const val = updates.agentLearningEnabled;
      result.agentLearningEnabled = typeof val === 'boolean' ? val : undefined;
    }

    if ('wakeWordSummonEnabled' in updates) {
      const val = updates.wakeWordSummonEnabled;
      result.wakeWordSummonEnabled = typeof val === 'boolean' ? val : undefined;
    }

    if ('wakeWordSummonMode' in updates) {
      const val = updates.wakeWordSummonMode;
      result.wakeWordSummonMode = val === 'voice' || val === 'text' ? val : undefined;
    }

    if ('proactiveAgentModeEnabled' in updates) {
      const val = updates.proactiveAgentModeEnabled;
      result.proactiveAgentModeEnabled = typeof val === 'boolean' ? val : undefined;
    }

    if ('proactiveUILearningEnabled' in updates) {
      const val = updates.proactiveUILearningEnabled;
      result.proactiveUILearningEnabled = typeof val === 'boolean' ? val : undefined;
    }

    if ('biometricToolApprovalEnabled' in updates) {
      const val = updates.biometricToolApprovalEnabled;
      result.biometricToolApprovalEnabled = typeof val === 'boolean' ? val : undefined;
    }

    if ('speakReasoningEnabled' in updates) {
      const val = updates.speakReasoningEnabled;
      result.speakReasoningEnabled = typeof val === 'boolean' ? val : undefined;
    }

    if ('voiceBasedApprovalsEnabled' in updates) {
      const val = updates.voiceBasedApprovalsEnabled;
      result.voiceBasedApprovalsEnabled = typeof val === 'boolean' ? val : undefined;
    }

    if ('requireAnywhereAccessTwoFactor' in result) {
      if (typeof result.requireAnywhereAccessTwoFactor === 'boolean') {
        result.requireAnywhereAccessTwoFactor = result.requireAnywhereAccessTwoFactor !== false;
      } else {
        result.requireAnywhereAccessTwoFactor = undefined;
      }
    }

    if ('developerModeEnabled' in result) {
      if (typeof result.developerModeEnabled === 'boolean') {
        result.developerModeEnabled = result.developerModeEnabled === true;
      } else {
        result.developerModeEnabled = undefined;
      }
    }

    if ('remoteAccessDeviceId' in result) {
      if (typeof result.remoteAccessDeviceId === 'string' && result.remoteAccessDeviceId.trim()) {
        result.remoteAccessDeviceId = result.remoteAccessDeviceId.trim();
      } else {
        result.remoteAccessDeviceId = undefined;
      }
    }

    if ('remoteAccessDeviceName' in result) {
      if (
        typeof result.remoteAccessDeviceName === 'string' &&
        result.remoteAccessDeviceName.trim()
      ) {
        result.remoteAccessDeviceName = result.remoteAccessDeviceName.trim();
      } else {
        result.remoteAccessDeviceName = undefined;
      }
    }

    if ('isDemoComputer' in result) {
      if (typeof result.isDemoComputer === 'boolean') {
        result.isDemoComputer = result.isDemoComputer === true;
      } else {
        result.isDemoComputer = undefined;
      }
    }

    if ('demoModeEnabled' in result) {
      if (typeof result.demoModeEnabled === 'boolean') {
        result.demoModeEnabled = result.demoModeEnabled === true;
      } else {
        result.demoModeEnabled = undefined;
      }
    }

    if ('toolApprovalMode' in result) {
      if (
        result.toolApprovalMode === 'all' ||
        result.toolApprovalMode === 'read_only' ||
        result.toolApprovalMode === 'intelligent' ||
        result.toolApprovalMode === 'none'
      ) {
        // Valid value, keep it
      } else {
        result.toolApprovalMode = undefined;
      }
    }

    if ('proactiveAgentModeEnabled' in result) {
      if (typeof result.proactiveAgentModeEnabled === 'boolean') {
        result.proactiveAgentModeEnabled = result.proactiveAgentModeEnabled === true;
      } else {
        result.proactiveAgentModeEnabled = undefined;
      }
    }

    if ('proactiveUILearningEnabled' in result) {
      if (typeof result.proactiveUILearningEnabled === 'boolean') {
        result.proactiveUILearningEnabled = result.proactiveUILearningEnabled === true;
      } else {
        result.proactiveUILearningEnabled = undefined;
      }
    }

    if ('wakeWordSummonEnabled' in result) {
      if (typeof result.wakeWordSummonEnabled === 'boolean') {
        result.wakeWordSummonEnabled = result.wakeWordSummonEnabled === true;
      } else {
        result.wakeWordSummonEnabled = undefined;
      }
    }

    if ('interactiveLearningEnabled' in result) {
      if (typeof result.interactiveLearningEnabled === 'boolean') {
        result.interactiveLearningEnabled = result.interactiveLearningEnabled === true;
      } else {
        result.interactiveLearningEnabled = undefined;
      }
    }

    if ('interactiveLearningDiarizationEnabled' in result) {
      if (typeof result.interactiveLearningDiarizationEnabled === 'boolean') {
        result.interactiveLearningDiarizationEnabled =
          result.interactiveLearningDiarizationEnabled === true;
      } else {
        result.interactiveLearningDiarizationEnabled = undefined;
      }
    }

    if ('biometricToolApprovalEnabled' in result) {
      if (typeof result.biometricToolApprovalEnabled === 'boolean') {
        // Keep the value as-is (both true and false are valid)
      } else {
        result.biometricToolApprovalEnabled = undefined;
      }
    }

    if ('speakReasoningEnabled' in result) {
      if (typeof result.speakReasoningEnabled === 'boolean') {
        result.speakReasoningEnabled = result.speakReasoningEnabled === true;
      } else {
        result.speakReasoningEnabled = undefined;
      }
    }

    if ('voiceBasedApprovalsEnabled' in result) {
      if (typeof result.voiceBasedApprovalsEnabled === 'boolean') {
        result.voiceBasedApprovalsEnabled = result.voiceBasedApprovalsEnabled === true;
      } else {
        result.voiceBasedApprovalsEnabled = undefined;
      }
    }

    if ('preferredChatMode' in result) {
      if (result.preferredChatMode === 'chat' || result.preferredChatMode === 'speak') {
        // Valid value, keep it
      } else {
        result.preferredChatMode = undefined;
      }
    }

    if ('vmExecutionConfig' in result) {
      if (result.vmExecutionConfig && typeof result.vmExecutionConfig === 'object' && !Array.isArray(result.vmExecutionConfig)) {
        result.vmExecutionConfig = this.sanitizeWorkerExecutionPolicy(result.vmExecutionConfig);
      } else {
        throw new Error('Legacy VM configuration removal is retired');
      }
    }

    return result;
  }

  private sanitizeWorkerExecutionPolicy(config: WorkerExecutionPolicy): WorkerExecutionPolicy {
    if (Object.keys(config).some(key => key !== 'workerMode')) throw new Error('Legacy VM transport configuration is retired');
    if (config.workerMode !== undefined && typeof config.workerMode !== 'boolean') throw new Error('Invalid native worker policy');
    return typeof config.workerMode === 'boolean' ? { workerMode: config.workerMode } : {};
  }

  /**
   * Sanitize custom endpoints array for Model SPI
   */
  private sanitizeCustomEndpoints(endpoints: unknown[]): RegisteredEndpoint[] {
    const validCapabilities = ['chat', 'vision', 'tts', 'stt', 'embedding'] as const;
    type EndpointCapability = (typeof validCapabilities)[number];

    return endpoints
      .filter((ep): ep is Record<string, unknown> => ep !== null && typeof ep === 'object')
      .map((ep): RegisteredEndpoint | null => {
        // Required fields
        const id = typeof ep.id === 'string' && ep.id.trim() ? ep.id.trim() : null;
        const name = typeof ep.name === 'string' && ep.name.trim() ? ep.name.trim() : null;
        const endpointUrl =
          typeof ep.endpointUrl === 'string' && ep.endpointUrl.trim()
            ? ep.endpointUrl.trim()
            : null;

        if (!id || !name || !endpointUrl) {
          return null;
        }

        // Validate capabilities array
        const rawCapabilities = Array.isArray(ep.capabilities) ? ep.capabilities : [];
        const capabilities = rawCapabilities.filter(
          (c): c is EndpointCapability =>
            typeof c === 'string' && validCapabilities.includes(c as EndpointCapability)
        );

        if (capabilities.length === 0) {
          return null;
        }

        const sanitized: RegisteredEndpoint = {
          id,
          name,
          endpointUrl,
          capabilities,
        };

        // Optional: headers
        if (Array.isArray(ep.headers)) {
          sanitized.headers = ep.headers
            .filter((h): h is Record<string, unknown> => h !== null && typeof h === 'object')
            .map(h => ({
              name: typeof h.name === 'string' ? h.name : '',
              value: typeof h.value === 'string' ? h.value : '',
              isSecret: typeof h.isSecret === 'boolean' ? h.isSecret : false,
            }))
            .filter(h => h.name.trim() !== '');
        }

        // Optional: providerName
        if (typeof ep.providerName === 'string') {
          sanitized.providerName = ep.providerName;
        }

        // Optional: models cache
        if (ep.models && typeof ep.models === 'object') {
          const modelsRaw = ep.models as Record<string, unknown>;
          sanitized.models = {};
          for (const cap of ['chat', 'vision', 'tts', 'stt', 'embedding'] as const) {
            const capModels = modelsRaw[cap];
            if (Array.isArray(capModels)) {
              sanitized.models[cap] = (capModels as unknown[])
                .filter((m): m is Record<string, unknown> => m !== null && typeof m === 'object')
                .map((m: Record<string, unknown>) => ({
                  id: typeof m.id === 'string' ? m.id : '',
                  displayName: typeof m.displayName === 'string' ? m.displayName : undefined,
                  voices: Array.isArray(m.voices) ? m.voices : undefined,
                  languages: Array.isArray(m.languages) ? m.languages : undefined,
                }))
                .filter((m: { id: string }) => m.id.trim() !== '');
            }
          }
        }

        // Optional: timestamps
        if (typeof ep.createdAt === 'string') {
          sanitized.createdAt = ep.createdAt;
        }
        if (typeof ep.lastVerifiedAt === 'string') {
          sanitized.lastVerifiedAt = ep.lastVerifiedAt;
        }
        if (typeof ep.isHealthy === 'boolean') {
          sanitized.isHealthy = ep.isHealthy;
        }

        return sanitized;
      })
      .filter((ep): ep is RegisteredEndpoint => ep !== null);
  }
}
