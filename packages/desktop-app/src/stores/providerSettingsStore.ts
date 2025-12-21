import { create } from 'zustand';
import type { Provider } from '@aglit-ai/types';
import { fetchProviderSettings as fetchSettings } from '../utils/providerSettings';

interface ProviderSettingsState {
  chatProvider: Provider | null;
  chatModel: string | null;
  visionProvider: Provider | null;
  visionModel: string | null;
  isLoading: boolean;
  isInitialized: boolean;
  error: string | null;
  /** Fetch/refresh provider settings from the backend */
  refresh: () => Promise<void>;
}

export const useProviderSettingsStore = create<ProviderSettingsState>((set, get) => ({
  chatProvider: null,
  chatModel: null,
  visionProvider: null,
  visionModel: null,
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
