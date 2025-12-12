import api from '@/hooks/api';
import type { Provider } from '@aglit-ai/types';
import { normalizeProviderInput } from '@aglit-ai/types';
import { getDefaultModelForProvider } from './providerSettings';

export type SetupStepKey = 'provider' | 'dependencies' | 'complete';

let lastProviderSeen: Provider | null = null;

interface ProviderCliStatus {
  claudeCodeLoggedIn: boolean;
  codexLoggedIn: boolean;
  geminiCodeLoggedIn: boolean;
  qwenLoggedIn: boolean;
  codexEvidencePaths?: string[];
  claudeCodeEvidencePaths?: string[];
  geminiCodeEvidencePaths?: string[];
  qwenEvidencePaths?: string[];
}

export interface ProviderSetupStatus {
  provider: Provider | null;
  model: string | null;
  providerConfigured: boolean;
  providerAuthenticated: boolean;
  cliStatus: ProviderCliStatus;
}

export interface DependencyItemStatus {
  id: string;
  name: string;
  description: string;
  required: boolean;
  isInstalled: boolean;
  installerAvailable: boolean;
}

export interface DependencySetupStatus {
  dependencies: DependencyItemStatus[];
  summary: {
    total: number;
    installed: number;
    required: number;
    requiredInstalled: number;
    allRequiredInstalled: boolean;
  };
}

export async function fetchProviderSetupStatus(): Promise<ProviderSetupStatus> {
  const [{ provider, model }, cliStatus] = await Promise.all([
    fetchProviderSettingsSafe(),
    fetchCliStatusSafe(),
  ]);

  const normalizedProvider = normalizeProviderInput(provider) ?? null;
  const providerConfigured = normalizedProvider !== null;
  let providerAuthenticated = false;
  if (normalizedProvider === 'claude') {
    providerAuthenticated = cliStatus.claudeCodeLoggedIn;
  } else if (normalizedProvider === 'codex') {
    providerAuthenticated = cliStatus.codexLoggedIn;
  } else if (normalizedProvider === 'gemini') {
    providerAuthenticated = cliStatus.geminiCodeLoggedIn;
  } else if (normalizedProvider === 'qwen') {
    providerAuthenticated = cliStatus.qwenLoggedIn;
  }

  return {
    provider: normalizedProvider,
    model,
    providerConfigured,
    providerAuthenticated,
    cliStatus,
  };
}

async function fetchProviderSettingsSafe(): Promise<{
  provider: Provider | null;
  model: string | null;
}> {
  try {
    const response = await api.call<{
      success: boolean;
      settings?: {
        provider?: string | null;
        llmProvider?: string | null;
        model?: string | null;
      };
    }>({
      method: 'GET',
      path: '/system/user-settings',
    });

    if (response?.success && response.settings) {
      const candidate = response.settings.provider ?? response.settings.llmProvider ?? undefined;
      const normalized = normalizeProviderInput(candidate) ?? null;
      let model =
        typeof response.settings.model === 'string' && response.settings.model.trim().length > 0
          ? response.settings.model.trim()
          : null;
      if (lastProviderSeen && normalized && normalized !== lastProviderSeen) {
        model = null;
      }
      if (normalized) {
        lastProviderSeen = normalized;
      }
      return { provider: normalized, model: model ?? getDefaultModelForProvider(normalized) };
    }
  } catch (error) {
    console.warn('[Setup] Failed to fetch provider settings:', error);
  }

  return { provider: null, model: null };
}

async function fetchCliStatusSafe(): Promise<ProviderCliStatus> {
  try {
    const response = await api.call<{
      success: boolean;
      claudeCodeLoggedIn: boolean;
      codexLoggedIn: boolean;
      geminiCodeLoggedIn: boolean;
      qwenLoggedIn: boolean;
      codexEvidencePaths?: string[];
      claudeCodeEvidencePaths?: string[];
      geminiCodeEvidencePaths?: string[];
      qwenEvidencePaths?: string[];
    }>({
      method: 'GET',
      path: '/system/cli-auth-status',
    });

    return {
      claudeCodeLoggedIn: Boolean(response?.claudeCodeLoggedIn),
      codexLoggedIn: Boolean(response?.codexLoggedIn),
      geminiCodeLoggedIn: Boolean(response?.geminiCodeLoggedIn),
      qwenLoggedIn: Boolean(response?.qwenLoggedIn),
      codexEvidencePaths: response?.codexEvidencePaths ?? [],
      claudeCodeEvidencePaths: response?.claudeCodeEvidencePaths ?? [],
      geminiCodeEvidencePaths: response?.geminiCodeEvidencePaths ?? [],
      qwenEvidencePaths: response?.qwenEvidencePaths ?? [],
    };
  } catch (error) {
    console.warn('[Setup] Failed to fetch CLI auth status:', error);
    return {
      claudeCodeLoggedIn: false,
      codexLoggedIn: false,
      geminiCodeLoggedIn: false,
      qwenLoggedIn: false,
      codexEvidencePaths: [],
      claudeCodeEvidencePaths: [],
      geminiCodeEvidencePaths: [],
      qwenEvidencePaths: [],
    };
  }
}

export async function fetchDependencySetupStatus(): Promise<DependencySetupStatus> {
  try {
    const response = await api.call<{
      success: boolean;
      data?: {
        dependencies: DependencyItemStatus[];
        summary: DependencySetupStatus['summary'];
      };
    }>({
      method: 'GET',
      path: '/system/setup/dependencies',
    });

    if (response?.success && response.data) {
      return {
        dependencies: response.data.dependencies ?? [],
        summary: response.data.summary ?? {
          total: 0,
          installed: 0,
          required: 0,
          requiredInstalled: 0,
          allRequiredInstalled: false,
        },
      };
    }
  } catch (error) {
    console.warn('[Setup] Failed to fetch dependency status:', error);
  }

  return {
    dependencies: [],
    summary: {
      total: 0,
      installed: 0,
      required: 0,
      requiredInstalled: 0,
      allRequiredInstalled: false,
    },
  };
}

export function determineInitialSetupStep(
  providerStatus: ProviderSetupStatus | null,
  dependencyStatus: DependencySetupStatus | null
): SetupStepKey {
  const providerIncomplete =
    !providerStatus || !providerStatus.providerConfigured || !providerStatus.providerAuthenticated;
  if (providerIncomplete) {
    return 'provider';
  }

  const dependenciesIncomplete =
    !dependencyStatus || !dependencyStatus.summary.allRequiredInstalled;
  if (dependenciesIncomplete) {
    return 'dependencies';
  }

  return 'complete';
}
