import { typedApi } from '@/api/desktop-api';
import { getRemoteRuntime } from '@/config/remote-runtime';
import type { Provider, ProviderModelSettings } from '@aglit-ai/types';
import {
  isProviderDefaultModelSelection,
  normalizeProviderInput,
  resolveProviderModelSelection,
} from '@aglit-ai/types';
import { DEFAULT_MODEL_SELECTION } from './providerSettings';
import { isProviderAuthenticated } from './providerAuth';

export type SetupStepKey = 'provider' | 'dependencies' | 'complete';

let lastProviderSeen: Provider | null = null;

interface ProviderCliStatus {
  claudeCodeLoggedIn: boolean;
  codexLoggedIn: boolean;
  qwenLoggedIn: boolean;
  grokLoggedIn: boolean;
  copilotLoggedIn: boolean;
  codexEvidencePaths?: string[];
  claudeCodeEvidencePaths?: string[];
  qwenEvidencePaths?: string[];
  grokEvidencePaths?: string[];
  copilotEvidencePaths?: string[];
}

export interface ProviderSetupStatus {
  providerSettings: ProviderModelSettings | null;
  providerConfigured: boolean;
  providerAuthenticated: boolean;
  cliStatus: ProviderCliStatus;
}

export async function fetchProviderSetupStatus(): Promise<ProviderSetupStatus> {
  const [{ providerSettings }, cliStatus] = await Promise.all([
    fetchProviderSettingsSafe(),
    fetchCliStatusSafe(),
  ]);

  const normalizedProvider = normalizeProviderInput(providerSettings?.chatProvider) ?? null;
  const providerConfigured = normalizedProvider !== null;
  const normalizedProviderSettings: ProviderModelSettings | null = providerSettings
    ? {
        chatProvider: normalizedProvider ?? undefined,
        chatModel: providerSettings.chatModel ?? DEFAULT_MODEL_SELECTION,
      }
    : null;
  const providerAuthenticated = isProviderAuthenticated(
    normalizedProvider,
    cliStatus,
    normalizedProviderSettings
  );

  return {
    providerSettings,
    providerConfigured,
    providerAuthenticated,
    cliStatus,
  };
}

async function fetchProviderSettingsSafe(): Promise<{
  providerSettings: ProviderModelSettings | null;
}> {
  const runtime = getRemoteRuntime();
  if (runtime.enabled && !runtime.authReady) {
    return {
      providerSettings: null,
    };
  }
  try {
    const response = await typedApi.get('/system/user-settings');

    if (response?.success && response.settings) {
      const candidate = response.settings.providerSettings?.chatProvider ?? undefined;
      const normalized = normalizeProviderInput(candidate) ?? null;
      let model =
        typeof response.settings.providerSettings?.chatModel === 'string' &&
        response.settings.providerSettings.chatModel.trim().length > 0
          ? response.settings.providerSettings.chatModel.trim()
          : null;
      if (lastProviderSeen && normalized && normalized !== lastProviderSeen) {
        model = null;
      }
      if (normalized) {
        lastProviderSeen = normalized;
      }
      if (normalized && model) {
        model = isProviderDefaultModelSelection(model)
          ? DEFAULT_MODEL_SELECTION
          : (resolveProviderModelSelection(normalized, model) ?? model);
      }

      return {
        providerSettings: {
          chatProvider: normalized ?? undefined,
          chatModel: model ?? DEFAULT_MODEL_SELECTION,
        },
      };
    }
  } catch (error) {
    console.warn('[Setup] Failed to fetch provider settings:', error);
  }

  return {
    providerSettings: null,
  };
}

async function fetchCliStatusSafe(): Promise<ProviderCliStatus> {
  // A remote computer's API has no CLI sign-in route; asking only returns 404.
  if (getRemoteRuntime().enabled) {
    return {
      claudeCodeLoggedIn: false,
      codexLoggedIn: false,
      qwenLoggedIn: false,
      grokLoggedIn: false,
      copilotLoggedIn: false,
      codexEvidencePaths: [],
      claudeCodeEvidencePaths: [],
      qwenEvidencePaths: [],
      grokEvidencePaths: [],
      copilotEvidencePaths: [],
    };
  }
  try {
    const response = await typedApi.get('/system/cli-auth-status');

    return {
      claudeCodeLoggedIn: Boolean(response?.claudeCodeLoggedIn),
      codexLoggedIn: Boolean(response?.codexLoggedIn),
      qwenLoggedIn: Boolean(response?.qwenLoggedIn),
      grokLoggedIn: Boolean(response?.grokLoggedIn),
      copilotLoggedIn: Boolean(response?.copilotLoggedIn),
      codexEvidencePaths: response?.codexEvidencePaths ?? [],
      claudeCodeEvidencePaths: response?.claudeCodeEvidencePaths ?? [],
      qwenEvidencePaths: response?.qwenEvidencePaths ?? [],
      grokEvidencePaths: response?.grokEvidencePaths ?? [],
      copilotEvidencePaths: response?.copilotEvidencePaths ?? [],
    };
  } catch (error) {
    console.warn('[Setup] Failed to fetch CLI auth status:', error);
    return {
      claudeCodeLoggedIn: false,
      codexLoggedIn: false,
      qwenLoggedIn: false,
      grokLoggedIn: false,
      copilotLoggedIn: false,
      codexEvidencePaths: [],
      claudeCodeEvidencePaths: [],
      qwenEvidencePaths: [],
      grokEvidencePaths: [],
      copilotEvidencePaths: [],
    };
  }
}
