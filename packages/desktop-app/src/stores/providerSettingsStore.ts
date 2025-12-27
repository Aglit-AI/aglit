import { create } from 'zustand';
import { getDefaultAvatarScene } from '@aglit-ai/types';
import type { Provider, STTProvider, TTSProvider } from '@aglit-ai/types';
import { fetchProviderSettings as fetchSettings } from '../utils/providerSettings';

interface ProviderSettingsState {
  // LLM Provider settings
  chatProvider: Provider | null;
  chatModel: string | null;
  visionProvider: Provider | null;
  visionModel: string | null;

  // TTS (Text-to-Speech) settings
  ttsProvider: TTSProvider | null;
  ttsModel: string | null;
  ttsVoice: string | null;

  // STT (Speech-to-Text) settings
  sttProvider: STTProvider | null;
  sttModel: string | null;

  // Avatar settings
  avatarModel: string | null;
  avatarScene: string | null;

  isLoading: boolean;
  isInitialized: boolean;
  error: string | null;
  /** Fetch/refresh provider settings from the backend */
  refresh: () => Promise<void>;
}

export const useProviderSettingsStore = create<ProviderSettingsState>((set, get) => ({
  // LLM Provider settings
  chatProvider: null,
  chatModel: null,
  visionProvider: null,
  visionModel: null,

  // TTS settings - defaults
  ttsProvider: 'kokoro',
  ttsModel: 'kokoro-v1.0',
  ttsVoice: 'af_heart',

  // STT settings - defaults
  sttProvider: 'whisper',
  sttModel: 'base',

  // Avatar settings - defaults
  avatarModel: 'aglit',
  avatarScene: getDefaultAvatarScene().id,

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
        visionProvider: settings.visionProvider,
        visionModel: settings.visionModel ?? null,
        // TTS settings
        ttsProvider: (settings as any).ttsProvider ?? 'kokoro',
        ttsModel: (settings as any).ttsModel ?? 'kokoro-v1.0',
        ttsVoice: (settings as any).ttsVoice ?? 'af_heart',
        // STT settings
        sttProvider: (settings as any).sttProvider ?? 'whisper',
        sttModel: (settings as any).sttModel ?? 'base',
        // Avatar settings
        avatarModel: (settings as any).avatarModel ?? 'aglit',
        avatarScene: (settings as any).avatarScene ?? getDefaultAvatarScene().id,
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
}));

// Listen for provider setup updates from UI dialogs
// This handles local changes made via ProviderSetupDialog
if (typeof window !== 'undefined') {
  window.addEventListener('aglit-provider-setup-updated', () => {
    useProviderSettingsStore.getState().refresh();
  });
}
