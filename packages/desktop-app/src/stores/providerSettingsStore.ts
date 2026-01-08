import { create } from 'zustand';
import { getDefaultAvatarScene } from '@aglit-ai/types';
import type { Provider, STTProvider, TTSProvider, RegisteredEndpoint } from '@aglit-ai/types';
import { fetchProviderSettings as fetchSettings } from '../utils/providerSettings';
import { crossWindowSync } from './crossWindowSync';
import { typedApi } from '../api/desktop-api';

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

  // Global agent mode setting (auto-approve tools for all agents)
  agentModeEnabled: boolean;

  // Proactive agent mode (periodic analysis without wakeword)
  proactiveAgentModeEnabled: boolean;

  // Wake word summon (listen globally for wake words to open voice window)
  wakeWordSummonEnabled: boolean;

  // Avatar overlay mode (floating desktop-wide avatar window)
  avatarOverlayEnabled: boolean;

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

  /** Update agent mode setting */
  setAgentModeEnabled: (enabled: boolean) => Promise<void>;

  /** Update proactive agent mode setting */
  setProactiveAgentModeEnabled: (enabled: boolean) => Promise<void>;

  /** Update wake word summon setting */
  setWakeWordSummonEnabled: (enabled: boolean) => Promise<void>;

  /** Update avatar overlay mode setting */
  setAvatarOverlayEnabled: (enabled: boolean) => Promise<void>;

  /** Update preferred UI mode setting */
  setPreferredUIMode: (mode: 'text' | 'voice') => Promise<void>;
}

export const useProviderSettingsStore = create<ProviderSettingsState>()(
  crossWindowSync<ProviderSettingsState>('provider-settings-store', {
    // Exclude functions and loading state
    exclude: [
      'refresh',
      'getEndpoint',
      'getEndpointsForCapability',
      'setAgentModeEnabled',
      'setProactiveAgentModeEnabled',
      'setWakeWordSummonEnabled',
      'setAvatarOverlayEnabled',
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
    ttsProvider: 'kokoro',
    ttsModel: 'kokoro-v1.0',
    ttsVoice: 'af_heart',
    ttsSpeed: 1.0,
    ttsEndpointId: null,
    voicePersonality: 'casual',

    // STT settings - defaults
    sttProvider: 'whisper',
    sttModel: 'base',
    sttEndpointId: null,

    // Avatar settings - defaults
    avatarModel: 'aglit',
    customAvatarPath: null,
    avatarScene: getDefaultAvatarScene().id,

    // Custom endpoints registry
    customEndpoints: [],

    // Global agent mode setting - default off
    agentModeEnabled: false,

    // Proactive agent mode - default off
    proactiveAgentModeEnabled: false,

    // Wake word summon - default off
    wakeWordSummonEnabled: false,

    // Avatar overlay mode - default off
    avatarOverlayEnabled: false,

    // Preferred UI mode - default to voice mode
    preferredUIMode: 'voice',

    isLoading: false,
    isInitialized: false,
    error: null,

    refresh: async () => {
      // Prevent concurrent fetches
      if (get().isLoading) return;

      set({ isLoading: true, error: null });
      try {
        const settings = await fetchSettings();
        set({
          chatProvider: settings.chatProvider,
          chatModel: settings.chatModel ?? null,
          chatEndpointId: (settings as any).chatEndpointId ?? null,
          visionProvider: settings.visionProvider,
          visionModel: settings.visionModel ?? null,
          visionEndpointId: (settings as any).visionEndpointId ?? null,
          // TTS settings
          ttsProvider: (settings as any).ttsProvider ?? 'kokoro',
          ttsModel: (settings as any).ttsModel ?? 'kokoro-v1.0',
          ttsVoice: (settings as any).ttsVoice ?? 'af_heart',
          ttsSpeed: (settings as any).ttsSpeed ?? 1.0,
          ttsEndpointId: (settings as any).ttsEndpointId ?? null,
          voicePersonality: (settings as any).voicePersonality ?? 'casual',
          // STT settings
          sttProvider: (settings as any).sttProvider ?? 'whisper',
          sttModel: (settings as any).sttModel ?? 'base',
          sttEndpointId: (settings as any).sttEndpointId ?? null,
          // Avatar settings
          avatarModel: (settings as any).avatarModel ?? 'aglit',
          customAvatarPath: (settings as any).customAvatarPath ?? null,
          avatarScene: (settings as any).avatarScene ?? getDefaultAvatarScene().id,
          // Custom endpoints
          customEndpoints: (settings as any).customEndpoints ?? [],
          // Agent mode setting
          agentModeEnabled: (settings as any).agentModeEnabled ?? false,
          // Proactive agent mode setting
          proactiveAgentModeEnabled: (settings as any).proactiveAgentModeEnabled ?? false,
          // Wake word summon setting
          wakeWordSummonEnabled: (settings as any).wakeWordSummonEnabled ?? false,
          // Avatar overlay mode setting
          avatarOverlayEnabled: (settings as any).avatarOverlayEnabled ?? false,
          // Preferred UI mode setting (migrate old values)
          preferredUIMode: (() => {
            const stored = (settings as any).preferredUIMode ?? (settings as any).preferredChatMode;
            if (stored === 'chat') return 'text';
            if (stored === 'speak') return 'voice';
            return stored ?? 'voice';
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

    setAgentModeEnabled: async (enabled: boolean) => {
      try {
        // Update local state immediately for responsiveness
        set({ agentModeEnabled: enabled });

        // Persist to backend
        const response = await typedApi.put('/system/user-settings', { agentModeEnabled: enabled });

        if (!response.success) {
          throw new Error('Failed to save agent mode setting');
        }

        // Dispatch event so other components can react
        window.dispatchEvent(new CustomEvent('aglit-agent-mode-updated', { detail: { enabled } }));
      } catch (err) {
        console.error('[ProviderSettingsStore] Failed to update agent mode setting:', err);
        // Revert on failure
        set({ agentModeEnabled: !enabled });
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

    setAvatarOverlayEnabled: async (enabled: boolean) => {
      try {
        // Update local state immediately for responsiveness
        set({ avatarOverlayEnabled: enabled });

        // Persist to backend
        const response = await typedApi.put('/system/user-settings', {
          avatarOverlayEnabled: enabled,
        });

        if (!response.success) {
          throw new Error('Failed to save avatar overlay mode setting');
        }

        // Dispatch event so other components can react (Electron main process will listen)
        window.dispatchEvent(
          new CustomEvent('aglit-avatar-overlay-updated', { detail: { enabled } })
        );
      } catch (err) {
        console.error('[ProviderSettingsStore] Failed to update avatar overlay mode setting:', err);
        // Revert on failure
        set({ avatarOverlayEnabled: !enabled });
      }
    },

    setPreferredUIMode: async (mode: 'text' | 'voice') => {
      const previousMode = get().preferredUIMode;
      try {
        // Update local state immediately for responsiveness
        set({ preferredUIMode: mode });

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
