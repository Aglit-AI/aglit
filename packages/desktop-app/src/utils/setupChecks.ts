import api from '@/api/api-client';
import type { Provider, ProviderModelSettings } from '@aglit-ai/types';
import { normalizeProviderInput } from '@aglit-ai/types';
import {
  getDefaultModelForProvider,
  getDefaultVisionModelForProvider,
  modelSupportsVision,
  providerSupportsVision,
} from './providerSettings';

export type SetupStepKey = 'provider' | 'vision-provider' | 'dependencies' | 'complete';

let lastProviderSeen: Provider | null = null;
let lastVisionProviderSeen: Provider | null = null;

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
  providerSettings: ProviderModelSettings | null;
  providerConfigured: boolean;
  providerAuthenticated: boolean;
  visionProviderConfigured: boolean;
  visionProviderAuthenticated: boolean;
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
  const [{ providerSettings }, cliStatus] = await Promise.all([
    fetchProviderSettingsSafe(),
    fetchCliStatusSafe(),
  ]);

  const normalizedProvider = normalizeProviderInput(providerSettings?.chatProvider) ?? null;
  const normalizedVisionProvider =
    normalizeProviderInput(providerSettings?.visionProvider ?? undefined) ?? null;
  const providerConfigured = normalizedProvider !== null;
  const visionProviderConfigured = Boolean(
    providerSettings?.visionProvider ?? providerSettings?.visionModel
  );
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

  let visionProviderAuthenticated = false;
  if (normalizedVisionProvider === 'claude') {
    visionProviderAuthenticated = cliStatus.claudeCodeLoggedIn;
  } else if (normalizedVisionProvider === 'codex') {
    visionProviderAuthenticated = cliStatus.codexLoggedIn;
  } else if (normalizedVisionProvider === 'gemini') {
    visionProviderAuthenticated = cliStatus.geminiCodeLoggedIn;
  } else if (normalizedVisionProvider === 'qwen') {
    visionProviderAuthenticated = cliStatus.qwenLoggedIn;
  }

  return {
    providerSettings,
    providerConfigured,
    providerAuthenticated,
    visionProviderConfigured,
    visionProviderAuthenticated,
    cliStatus,
  };
}

async function fetchProviderSettingsSafe(): Promise<{
  providerSettings: ProviderModelSettings | null;
}> {
  try {
    const response = await api.call<{
      success: boolean;
      settings?: {
        providerSettings?: ProviderModelSettings;
      };
    }>({
      method: 'GET',
      path: '/system/user-settings',
    });

    if (response?.success && response.settings) {
      const candidate = response.settings.providerSettings?.chatProvider ?? undefined;
      const normalized = normalizeProviderInput(candidate) ?? null;
      const normalizedVision = normalizeProviderInput(
        response.settings.providerSettings?.visionProvider ?? null
      );
      let model =
        typeof response.settings.providerSettings?.chatModel === 'string' &&
        response.settings.providerSettings.chatModel.trim().length > 0
          ? response.settings.providerSettings.chatModel.trim()
          : null;
      let visionModel =
        typeof response.settings.providerSettings?.visionModel === 'string' &&
        response.settings.providerSettings.visionModel.trim().length > 0
          ? response.settings.providerSettings.visionModel.trim()
          : null;
      if (lastProviderSeen && normalized && normalized !== lastProviderSeen) {
        model = null;
      }
      if (lastVisionProviderSeen && normalizedVision && normalizedVision !== lastVisionProviderSeen) {
        visionModel = null;
      }
      if (normalized) {
        lastProviderSeen = normalized;
      }
      if (normalizedVision) {
        lastVisionProviderSeen = normalizedVision;
      }

      const resolvedVisionProvider =
        normalizedVision ?? (providerSupportsVision(normalized) ? normalized : null);
      let resolvedVisionModel =
        visionModel ?? getDefaultVisionModelForProvider(normalizedVision ?? normalized ?? undefined);
      if (
        resolvedVisionProvider &&
        resolvedVisionProvider !== normalized &&
        resolvedVisionModel &&
        resolvedVisionModel === (visionModel ?? model ?? null)
      ) {
        resolvedVisionModel = getDefaultVisionModelForProvider(resolvedVisionProvider);
      }
      if (resolvedVisionProvider && resolvedVisionModel) {
        const supported = modelSupportsVision(resolvedVisionProvider, resolvedVisionModel);
        if (!supported) {
          resolvedVisionModel = getDefaultVisionModelForProvider(resolvedVisionProvider);
        }
      }

      return {
        providerSettings: {
          chatProvider: normalized ?? undefined,
          chatModel: model ?? getDefaultModelForProvider(normalized) ?? undefined,
          visionProvider: resolvedVisionProvider ?? undefined,
          visionModel: resolvedVisionModel ?? undefined,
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

  const visionIncomplete =
    providerStatus.visionProviderConfigured &&
    !providerStatus.visionProviderAuthenticated &&
    providerSupportsVision(providerStatus.providerSettings?.visionProvider);
  const visionMissing =
    providerSupportsVision(providerStatus.providerSettings?.chatProvider ?? null) &&
    !providerStatus.visionProviderConfigured;
  if (visionIncomplete || visionMissing) {
    return 'vision-provider';
  }

  const dependenciesIncomplete =
    !dependencyStatus || !dependencyStatus.summary.allRequiredInstalled;
  if (dependenciesIncomplete) {
    return 'dependencies';
  }

  return 'complete';
}
