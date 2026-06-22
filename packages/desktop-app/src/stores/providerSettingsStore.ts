import { create } from 'zustand';
import { CARTESIA_VOICE_AGENT_VOICE_IDS, getDefaultAvatarScene } from '@aglit-ai/types';
import type { Provider, STTProvider, TTSProvider, RegisteredEndpoint } from '@aglit-ai/types';
import type { ToolApprovalMode } from '@aglit-ai/types';
import { fetchProviderSettings as fetchSettings } from '../utils/providerSettings';
import { crossWindowSync } from './crossWindowSync';
import { typedApi } from '../api/desktop-api';
import { runtimeAPI } from '../api/runtime-api';
import { getRemoteRuntime } from '../config/remote-runtime';
import { setTouchIdRequirementOptIn } from '../utils/touchId';

interface ProviderSettingsState {
  // LLM Provider settings
  chatProvider: Provider | null;
  chatModel: string | null;
  chatEndpointId: string | null;
  visionProvider: Provider | null;
  visionModel: string | null;
  visionEndpointId: string | null;

  // TTS (Text-to-Speech) settings
  ttsProvider: TTSProvider | null;
  ttsModel: string | null;
  ttsVoice: string | null;
  ttsSpeed: number | null;
  ttsEndpointId: string | null;
  voicePersonality: 'professional' | 'casual' | 'energetic' | 'calm' | 'empathetic' | null;

  // STT (Speech-to-Text) settings
  sttProvider: STTProvider | null;
  sttModel: string | null;
  sttEndpointId: string | null;

  // Avatar settings
  avatarModel: string | null;
  customAvatarPath: string | null;
  avatarScene: string | null;

  // Custom endpoints registry
  customEndpoints: RegisteredEndpoint[];

  // Default tool approval mode for new sessions
  toolApprovalMode: ToolApprovalMode;

  // Show advanced workspace navigation and builder surfaces
  developerModeEnabled: boolean;
  // Mark this machine as a shared demo computer
  isDemoComputer: boolean;
  // On macOS, hide the Dock icon and all Aglit windows until Escape is pressed 10 times
  demoModeEnabled: boolean;

  // Proactive agent mode (share frontmost app context)
  proactiveAgentModeEnabled: boolean;
  // Proactive UI learning (capture desktop actions for tool building)
  proactiveUILearningEnabled: boolean;

  // Wake word summon (listen globally for wake words to open voice window)
  wakeWordSummonEnabled: boolean;
  // Wake word summon mode (voice or text)
  wakeWordSummonMode: 'voice' | 'text';

  // Interactive learning (voice annotation window)
  interactiveLearningEnabled: boolean;
  interactiveLearningDiarizationEnabled: boolean;
  // Agent learning service (session-derived proposals)
  agentLearningEnabled: boolean;
  // Show hidden chats in history (developer)
  showHiddenChats: boolean;
  // Enterprise Chrome extension setup dialog
  showEnterpriseExtensionSetup: boolean;

  // Biometric authentication for tool approvals (default: false)
  biometricToolApprovalEnabled: boolean;

  // Speak reasoning aloud via TTS (default: false)
  speakReasoningEnabled: boolean;

  // Voice-based tool approvals in voice mode (default: false)
  voiceBasedApprovalsEnabled: boolean;

  // Preferred UI mode (text or voice) - persisted preference
  preferredUIMode: 'text' | 'voice';

  isLoading: boolean;
  isInitialized: boolean;
  error: string | null;

  /** Fetch/refresh provider settings from the backend */
  refresh: () => Promise<void>;

  /** Get a custom endpoint by ID */
  getEndpoint: (id: string) => RegisteredEndpoint | undefined;

  /** Get endpoints that support a specific capability */
  getEndpointsForCapability: (
    capability: 'chat' | 'vision' | 'tts' | 'stt' | 'embedding'
  ) => RegisteredEndpoint[];

  /** Update default tool approval mode */
  setToolApprovalMode: (mode: ToolApprovalMode) => Promise<void>;
  /** Update developer mode setting */
  setDeveloperModeEnabled: (enabled: boolean) => Promise<void>;
  /** Update demo computer setting */
  setIsDemoComputer: (enabled: boolean) => Promise<void>;
  /** Update demo mode setting */
  setDemoModeEnabled: (enabled: boolean) => Promise<void>;

  /** Update proactive agent mode setting */
  setProactiveAgentModeEnabled: (enabled: boolean) => Promise<void>;
  /** Update proactive UI learning setting */
  setProactiveUILearningEnabled: (enabled: boolean) => Promise<void>;

  /** Update wake word summon setting */
  setWakeWordSummonEnabled: (enabled: boolean) => Promise<void>;
  /** Update wake word summon mode */
  setWakeWordSummonMode: (mode: 'voice' | 'text') => Promise<void>;

  /** Update interactive learning setting */
  setInteractiveLearningEnabled: (enabled: boolean) => Promise<void>;
  /** Update interactive learning diarization setting */
  setInteractiveLearningDiarizationEnabled: (enabled: boolean) => Promise<void>;
  /** Update agent learning setting */
  setAgentLearningEnabled: (enabled: boolean) => Promise<void>;
  /** Update hidden chats visibility */
  setShowHiddenChats: (enabled: boolean) => Promise<void>;
  /** Update enterprise extension setup visibility */
  setShowEnterpriseExtensionSetup: (enabled: boolean) => Promise<void>;
  /** Update biometric tool approval setting */
  setBiometricToolApprovalEnabled: (enabled: boolean) => Promise<void>;
  /** Update speak reasoning setting */
  setSpeakReasoningEnabled: (enabled: boolean) => Promise<void>;

  /** Update voice-based approvals setting */
  setVoiceBasedApprovalsEnabled: (enabled: boolean) => Promise<void>;

  /** Update preferred UI mode setting */
  setPreferredUIMode: (mode: 'text' | 'voice') => Promise<void>;
}

const syncDesktopDemoMode = async (settings: {
  developerModeEnabled: boolean;
  demoModeEnabled: boolean;
}): Promise<{ success: boolean; error?: string }> => {
  if (typeof window === 'undefined' || typeof window.electronAPI?.invoke !== 'function') {
    return { success: true };
  }
  try {
    const result = await window.electronAPI.invoke('app:sync-demo-mode', settings);
    if (result && typeof result === 'object' && 'success' in result) {
      return result as { success: boolean; error?: string };
    }
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to sync demo mode',
    };
  }
};

export const useProviderSettingsStore = create<ProviderSettingsState>()(
  crossWindowSync<ProviderSettingsState>('provider-settings-store', {
    // Exclude functions and loading state
    exclude: [
      'refresh',
      'getEndpoint',
      'getEndpointsForCapability',
      'setToolApprovalMode',
      'setDeveloperModeEnabled',
      'setIsDemoComputer',
      'setDemoModeEnabled',
      'setProactiveAgentModeEnabled',
      'setProactiveUILearningEnabled',
      'setWakeWordSummonEnabled',
      'setInteractiveLearningEnabled',
      'setInteractiveLearningDiarizationEnabled',
      'setAgentLearningEnabled',
      'setShowHiddenChats',
      'setShowEnterpriseExtensionSetup',
      'setBiometricToolApprovalEnabled',
      'setSpeakReasoningEnabled',
      'setVoiceBasedApprovalsEnabled',
      'setPreferredUIMode',
      'isLoading',
      'error',
    ],
  })((set, get) => ({
    // LLM Provider settings
    chatProvider: null,
    chatModel: null,
    chatEndpointId: null,
    visionProvider: null,
    visionModel: null,
    visionEndpointId: null,

    // TTS settings - defaults
    ttsProvider: 'cartesia',
    ttsModel: 'sonic-3.5',
    ttsVoice: CARTESIA_VOICE_AGENT_VOICE_IDS.masculine,
    ttsSpeed: 1.0,
    ttsEndpointId: null,
    voicePersonality: 'casual',

    // STT settings - defaults
    sttProvider: 'cartesia',
    sttModel: 'ink-whisper',
    sttEndpointId: null,

    // Avatar settings - defaults
    avatarModel: 'aglit',
    customAvatarPath: null,
    avatarScene: getDefaultAvatarScene().id,

    // Custom endpoints registry
    customEndpoints: [],

    // Default tool approval mode
    toolApprovalMode: 'intelligent',
    developerModeEnabled: false,
    isDemoComputer: false,
    demoModeEnabled: false,

    // Proactive agent mode - default on
    proactiveAgentModeEnabled: true,
    // Proactive UI learning - default off
    proactiveUILearningEnabled: false,

    // Wake word summon - default off, mode default to voice
    wakeWordSummonEnabled: false,
    wakeWordSummonMode: 'voice',

    // Interactive learning - default off
    interactiveLearningEnabled: false,
    interactiveLearningDiarizationEnabled: false,
    agentLearningEnabled: false,
    showHiddenChats: false,
    showEnterpriseExtensionSetup: false,

    // Biometric tool approval - default off
    biometricToolApprovalEnabled: false,

    // Speak reasoning - default off
    speakReasoningEnabled: false,

    // Voice-based approvals - default off
    voiceBasedApprovalsEnabled: false,

    // Preferred UI mode - default to text mode
    preferredUIMode: 'text',

    isLoading: false,
    isInitialized: false,
    error: null,

    refresh: async () => {
      // Prevent concurrent fetches
      if (get().isLoading) return;

      set({ isLoading: true, error: null });
      try {
        const settings = await fetchSettings();
        const biometricToolApprovalEnabled =
          (settings as any).biometricToolApprovalEnabled === true;
        setTouchIdRequirementOptIn(biometricToolApprovalEnabled);
        set({
          chatProvider: settings.chatProvider,
          chatModel: settings.chatModel ?? null,
          chatEndpointId: (settings as any).chatEndpointId ?? null,
          visionProvider: settings.visionProvider,
          visionModel: settings.visionModel ?? null,
          visionEndpointId: (settings as any).visionEndpointId ?? null,
          // TTS settings
          ttsProvider: (settings as any).ttsProvider ?? 'cartesia',
          ttsModel: (settings as any).ttsModel ?? 'sonic-3.5',
          ttsVoice:
            (settings as any).ttsVoice ?? CARTESIA_VOICE_AGENT_VOICE_IDS.masculine,
          ttsSpeed: (settings as any).ttsSpeed ?? 1.0,
          ttsEndpointId: (settings as any).ttsEndpointId ?? null,
          voicePersonality: (settings as any).voicePersonality ?? 'casual',
          // STT settings
          sttProvider: (settings as any).sttProvider ?? 'cartesia',
          sttModel: (settings as any).sttModel ?? 'ink-whisper',
          sttEndpointId: (settings as any).sttEndpointId ?? null,
          // Avatar settings
          avatarModel: (settings as any).avatarModel ?? 'aglit',
          customAvatarPath: (settings as any).customAvatarPath ?? null,
          avatarScene: (settings as any).avatarScene ?? getDefaultAvatarScene().id,
          // Custom endpoints
          customEndpoints: (settings as any).customEndpoints ?? [],
          // Tool approval mode
          toolApprovalMode: (settings as any).toolApprovalMode ?? 'intelligent',
          developerModeEnabled: (settings as any).developerModeEnabled === true,
          isDemoComputer: (settings as any).isDemoComputer === true,
          demoModeEnabled: (settings as any).demoModeEnabled === true,
          // Proactive agent mode setting
          proactiveAgentModeEnabled: (settings as any).proactiveAgentModeEnabled ?? true,
          proactiveUILearningEnabled: (settings as any).proactiveUILearningEnabled ?? false,
          // Wake word summon setting
          wakeWordSummonEnabled: (settings as any).wakeWordSummonEnabled ?? false,
          wakeWordSummonMode: (settings as any).wakeWordSummonMode ?? 'voice',
          // Interactive learning setting
          interactiveLearningEnabled: (settings as any).interactiveLearningEnabled ?? false,
          interactiveLearningDiarizationEnabled:
            (settings as any).interactiveLearningDiarizationEnabled ?? false,
          agentLearningEnabled: (settings as any).agentLearningEnabled ?? false,
          showHiddenChats: (settings as any).showHiddenChats ?? false,
          showEnterpriseExtensionSetup: (settings as any).showEnterpriseExtensionSetup ?? false,
          biometricToolApprovalEnabled,
          speakReasoningEnabled: (settings as any).speakReasoningEnabled === true,
          voiceBasedApprovalsEnabled: (settings as any).voiceBasedApprovalsEnabled === true,
          // Preferred UI mode setting (migrate old values)
          preferredUIMode: (() => {
            const stored = (settings as any).preferredUIMode ?? (settings as any).preferredChatMode;
            if (stored === 'chat') return 'text';
            if (stored === 'speak') return 'voice';
            return stored === 'voice' ? 'voice' : 'text';
          })(),
          isLoading: false,
          isInitialized: true,
          error: null,
        });
      } catch (err) {
        console.error('[ProviderSettingsStore] Failed to fetch provider settings:', err);
        set({
          isLoading: false,
          error: err instanceof Error ? err.message : 'Failed to fetch provider settings',
        });
      }
    },

    getEndpoint: (id: string) => {
      return get().customEndpoints.find(ep => ep.id === id);
    },

    getEndpointsForCapability: capability => {
      return get().customEndpoints.filter(ep => ep.capabilities.includes(capability));
    },

    setToolApprovalMode: async (mode: ToolApprovalMode) => {
      const previous = get().toolApprovalMode;
      try {
        // Update local state immediately for responsiveness
        set({ toolApprovalMode: mode });

        // Persist to backend
        const response = await typedApi.put('/system/user-settings', { toolApprovalMode: mode });

        if (!response.success) {
          throw new Error('Failed to save tool approval mode');
        }
      } catch (err) {
        console.error('[ProviderSettingsStore] Failed to update tool approval mode:', err);
        // Revert on failure
        set({ toolApprovalMode: previous });
      }
    },

    setDeveloperModeEnabled: async (enabled: boolean) => {
      const previous = get().developerModeEnabled;
      try {
        set({ developerModeEnabled: enabled });
        const response = await typedApi.put('/system/user-settings', {
          developerModeEnabled: enabled,
        });
        if (!response.success) {
          throw new Error('Failed to save developer mode setting');
        }
        const syncResult = await syncDesktopDemoMode({
          developerModeEnabled: enabled,
          demoModeEnabled: get().demoModeEnabled,
        });
        if (!syncResult.success) {
          console.warn('[ProviderSettingsStore] Failed to sync demo mode state:', syncResult.error);
        }
      } catch (err) {
        console.error('[ProviderSettingsStore] Failed to update developer mode setting:', err);
        set({ developerModeEnabled: previous });
      }
    },

    setIsDemoComputer: async (enabled: boolean) => {
      const previous = get().isDemoComputer;
      try {
        set({ isDemoComputer: enabled });
        const response = await typedApi.put('/system/user-settings', {
          isDemoComputer: enabled,
        });
        if (!response.success) {
          throw new Error('Failed to save demo computer setting');
        }
      } catch (err) {
        console.error('[ProviderSettingsStore] Failed to update demo computer setting:', err);
        set({ isDemoComputer: previous });
      }
    },

    setDemoModeEnabled: async (enabled: boolean) => {
      const previous = get().demoModeEnabled;
      let persisted = false;
      try {
        set({ demoModeEnabled: enabled });
        const response = await typedApi.put('/system/user-settings', {
          demoModeEnabled: enabled,
        });
        if (!response.success) {
          throw new Error('Failed to save demo mode setting');
        }
        persisted = true;
        const syncResult = await syncDesktopDemoMode({
          developerModeEnabled: get().developerModeEnabled,
          demoModeEnabled: enabled,
        });
        if (!syncResult.success) {
          throw new Error(syncResult.error || 'Failed to apply demo mode');
        }
      } catch (err) {
        console.error('[ProviderSettingsStore] Failed to update demo mode setting:', err);
        set({ demoModeEnabled: previous });
        if (persisted) {
          try {
            await typedApi.put('/system/user-settings', {
              demoModeEnabled: previous,
            });
            await syncDesktopDemoMode({
              developerModeEnabled: get().developerModeEnabled,
              demoModeEnabled: previous,
            });
          } catch (rollbackError) {
            console.error(
              '[ProviderSettingsStore] Failed to roll back demo mode setting:',
              rollbackError
            );
          }
        }
      }
    },

    setProactiveAgentModeEnabled: async (enabled: boolean) => {
      try {
        // Update local state immediately for responsiveness
        set({ proactiveAgentModeEnabled: enabled });

        // Persist to backend
        const response = await typedApi.put('/system/user-settings', {
          proactiveAgentModeEnabled: enabled,
        });

        if (!response.success) {
          throw new Error('Failed to save proactive agent mode setting');
        }
      } catch (err) {
        console.error(
          '[ProviderSettingsStore] Failed to update proactive agent mode setting:',
          err
        );
        // Revert on failure
        set({ proactiveAgentModeEnabled: !enabled });
      }
    },

    setProactiveUILearningEnabled: async (enabled: boolean) => {
      try {
        set({ proactiveUILearningEnabled: enabled });
        const response = await typedApi.put('/system/user-settings', {
          proactiveUILearningEnabled: enabled,
        });
        if (!response.success) {
          throw new Error('Failed to save proactive UI learning setting');
        }
      } catch (err) {
        console.error(
          '[ProviderSettingsStore] Failed to update proactive UI learning setting:',
          err
        );
        set({ proactiveUILearningEnabled: !enabled });
      }
    },

    setWakeWordSummonEnabled: async (enabled: boolean) => {
      try {
        // Update local state immediately for responsiveness
        set({ wakeWordSummonEnabled: enabled });

        // Persist to backend
        const response = await typedApi.put('/system/user-settings', {
          wakeWordSummonEnabled: enabled,
        });

        if (!response.success) {
          throw new Error('Failed to save wake word summon setting');
        }
      } catch (err) {
        console.error('[ProviderSettingsStore] Failed to update wake word summon setting:', err);
        // Revert on failure
        set({ wakeWordSummonEnabled: !enabled });
      }
    },

    setWakeWordSummonMode: async (mode: 'voice' | 'text') => {
      const previousMode = get().wakeWordSummonMode;
      try {
        set({ wakeWordSummonMode: mode });
        const response = await typedApi.put('/system/user-settings', {
          wakeWordSummonMode: mode,
        });
        if (!response.success) {
          throw new Error('Failed to save wake word summon mode');
        }
      } catch (err) {
        console.error('[ProviderSettingsStore] Failed to update wake word summon mode:', err);
        set({ wakeWordSummonMode: previousMode });
      }
    },

    setInteractiveLearningEnabled: async (enabled: boolean) => {
      try {
        set({ interactiveLearningEnabled: enabled });
        const response = await typedApi.put('/system/user-settings', {
          interactiveLearningEnabled: enabled,
        });
        if (!response.success) {
          throw new Error('Failed to save interactive learning setting');
        }
      } catch (err) {
        console.error(
          '[ProviderSettingsStore] Failed to update interactive learning setting:',
          err
        );
        set({ interactiveLearningEnabled: !enabled });
      }
    },

    setInteractiveLearningDiarizationEnabled: async (enabled: boolean) => {
      try {
        set({ interactiveLearningDiarizationEnabled: enabled });
        const response = await typedApi.put('/system/user-settings', {
          interactiveLearningDiarizationEnabled: enabled,
        });
        if (!response.success) {
          throw new Error('Failed to save interactive learning diarization setting');
        }
      } catch (err) {
        console.error(
          '[ProviderSettingsStore] Failed to update interactive learning diarization setting:',
          err
        );
        set({ interactiveLearningDiarizationEnabled: !enabled });
      }
    },

    setAgentLearningEnabled: async (enabled: boolean) => {
      try {
        set({ agentLearningEnabled: enabled });
        const response = await typedApi.put('/system/user-settings', {
          agentLearningEnabled: enabled,
        });
        if (!response.success) {
          throw new Error('Failed to save agent learning setting');
        }
      } catch (err) {
        console.error('[ProviderSettingsStore] Failed to update agent learning setting:', err);
        set({ agentLearningEnabled: !enabled });
      }
    },

    setShowHiddenChats: async (enabled: boolean) => {
      try {
        set({ showHiddenChats: enabled });
        const response = await typedApi.put('/system/user-settings', {
          showHiddenChats: enabled,
        });
        if (!response.success) {
          throw new Error('Failed to save hidden chat visibility');
        }
      } catch (err) {
        console.error('[ProviderSettingsStore] Failed to update hidden chat visibility:', err);
        set({ showHiddenChats: !enabled });
      }
    },

    setShowEnterpriseExtensionSetup: async (enabled: boolean) => {
      try {
        set({ showEnterpriseExtensionSetup: enabled });
        const response = await typedApi.put('/system/user-settings', {
          showEnterpriseExtensionSetup: enabled,
        });
        if (!response.success) {
          throw new Error('Failed to save enterprise extension setup visibility');
        }
      } catch (err) {
        console.error(
          '[ProviderSettingsStore] Failed to update enterprise extension setup visibility:',
          err
        );
        set({ showEnterpriseExtensionSetup: !enabled });
      }
    },

    setBiometricToolApprovalEnabled: async (enabled: boolean) => {
      try {
        set({ biometricToolApprovalEnabled: enabled });
        setTouchIdRequirementOptIn(enabled);
        const response = await typedApi.put('/system/user-settings', {
          biometricToolApprovalEnabled: enabled,
        });
        if (!response.success) {
          throw new Error('Failed to save biometric tool approval setting');
        }
      } catch (err) {
        console.error(
          '[ProviderSettingsStore] Failed to update biometric tool approval setting:',
          err
        );
        set({ biometricToolApprovalEnabled: !enabled });
        setTouchIdRequirementOptIn(!enabled);
      }
    },

    setSpeakReasoningEnabled: async (enabled: boolean) => {
      try {
        set({ speakReasoningEnabled: enabled });
        const response = await typedApi.put('/system/user-settings', {
          speakReasoningEnabled: enabled,
        });
        if (!response.success) {
          throw new Error('Failed to save speak reasoning setting');
        }
      } catch (err) {
        console.error('[ProviderSettingsStore] Failed to update speak reasoning setting:', err);
        set({ speakReasoningEnabled: !enabled });
      }
    },

    setVoiceBasedApprovalsEnabled: async (enabled: boolean) => {
      try {
        set({ voiceBasedApprovalsEnabled: enabled });
        const response = await typedApi.put('/system/user-settings', {
          voiceBasedApprovalsEnabled: enabled,
        });
        if (!response.success) {
          throw new Error('Failed to save voice-based approvals setting');
        }
      } catch (err) {
        console.error('[ProviderSettingsStore] Failed to update voice-based approvals:', err);
        set({ voiceBasedApprovalsEnabled: !enabled });
      }
    },

    setPreferredUIMode: async (mode: 'text' | 'voice') => {
      const previousMode = get().preferredUIMode;
      const runtime = getRemoteRuntime();
      try {
        // Update local state immediately for responsiveness
        set({ preferredUIMode: mode });

        if (runtime.enabled && runtime.workspaceId) {
          return;
        }
        if (runtime.enabled && !runtime.authReady) {
          return;
        }
        if (runtime.enabled && !(await runtimeAPI.hasSecurityEncryptionKey().catch(() => false))) {
          return;
        }

        // Persist to backend
        const response = await typedApi.put('/system/user-settings', { preferredUIMode: mode });

        if (!response.success) {
          throw new Error('Failed to save preferred UI mode setting');
        }
      } catch (err) {
        console.error('[ProviderSettingsStore] Failed to update preferred UI mode setting:', err);
        // Revert on failure
        set({ preferredUIMode: previousMode });
      }
    },
  }))
);

// Listen for provider setup updates from UI dialogs
// This handles local changes made via ProviderSetupDialog
if (typeof window !== 'undefined') {
  window.addEventListener('aglit-provider-setup-updated', () => {
    useProviderSettingsStore.getState().refresh();
  });
}
