import { typedApi } from '@/api/desktop-api';
import { getRemoteRuntime } from '@/config/remote-runtime';
import type { Provider, ProviderModelSettings } from '@aglit-ai/types';
import {
  getAglitRouteTargets,
  isProviderDefaultModelSelection,
  normalizeProviderInput,
  resolveProviderModelSelection,
  resolveProviderVisionModelSelection,
} from '@aglit-ai/types';
import {
  DEFAULT_MODEL_SELECTION,
  modelSupportsVision,
  providerSupportsVision,
} from './providerSettings';
import { isProviderAuthenticated } from './providerAuth';

export type SetupStepKey = 'provider' | 'vision-provider' | 'dependencies' | 'complete';

let lastProviderSeen: Provider | null = null;
let lastVisionProviderSeen: Provider | null = null;

interface ProviderCliStatus {
  claudeCodeLoggedIn: boolean;
  codexLoggedIn: boolean;
  geminiCodeLoggedIn: boolean;
  qwenLoggedIn: boolean;
  grokLoggedIn: boolean;
  copilotLoggedIn: boolean;
  codexEvidencePaths?: string[];
  claudeCodeEvidencePaths?: string[];
  geminiCodeEvidencePaths?: string[];
  qwenEvidencePaths?: string[];
  grokEvidencePaths?: string[];
  copilotEvidencePaths?: string[];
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
  const normalizedProviderSettings: ProviderModelSettings | null = providerSettings
    ? {
        chatProvider: normalizedProvider ?? undefined,
        chatModel: providerSettings.chatModel ?? DEFAULT_MODEL_SELECTION,
        visionProvider: normalizedVisionProvider ?? undefined,
        visionModel: providerSettings.visionModel ?? DEFAULT_MODEL_SELECTION,
        aglitRouteTargets: getAglitRouteTargets(providerSettings),
      }
    : null;
  const providerAuthenticated = isProviderAuthenticated(
    normalizedProvider,
    cliStatus,
    normalizedProviderSettings
  );
  const visionProviderAuthenticated = isProviderAuthenticated(
    normalizedVisionProvider,
    cliStatus,
    normalizedProviderSettings
  );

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
      if (
        lastVisionProviderSeen &&
        normalizedVision &&
        normalizedVision !== lastVisionProviderSeen
      ) {
        visionModel = null;
      }
      if (normalized) {
        lastProviderSeen = normalized;
      }
      if (normalizedVision) {
        lastVisionProviderSeen = normalizedVision;
      }
      if (normalized && model) {
        model = isProviderDefaultModelSelection(model)
          ? DEFAULT_MODEL_SELECTION
          : (resolveProviderModelSelection(normalized, model) ?? model);
      }

      const resolvedVisionProvider =
        normalizedVision ?? (providerSupportsVision(normalized) ? normalized : null);
      if (resolvedVisionProvider && visionModel) {
        visionModel = isProviderDefaultModelSelection(visionModel)
          ? DEFAULT_MODEL_SELECTION
          : (resolveProviderVisionModelSelection(resolvedVisionProvider, visionModel) ??
            visionModel);
      }
      let resolvedVisionModel = visionModel ?? DEFAULT_MODEL_SELECTION;
      if (
        resolvedVisionProvider &&
        resolvedVisionProvider !== normalized &&
        resolvedVisionModel &&
        resolvedVisionModel === (visionModel ?? model ?? null)
      ) {
        resolvedVisionModel = DEFAULT_MODEL_SELECTION;
      }
      if (resolvedVisionProvider && resolvedVisionModel) {
        const supported = modelSupportsVision(resolvedVisionProvider, resolvedVisionModel);
        if (!supported) {
          resolvedVisionModel = DEFAULT_MODEL_SELECTION;
        }
      }

      return {
        providerSettings: {
          chatProvider: normalized ?? undefined,
          chatModel: model ?? DEFAULT_MODEL_SELECTION,
          visionProvider: resolvedVisionProvider ?? undefined,
          visionModel: resolvedVisionModel ?? DEFAULT_MODEL_SELECTION,
          aglitRouteTargets: getAglitRouteTargets(
            (response.settings.providerSettings ?? null) as ProviderModelSettings | null
          ),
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
  const runtime = getRemoteRuntime();
  if (runtime.enabled && !runtime.authReady) {
    return {
      claudeCodeLoggedIn: false,
      codexLoggedIn: false,
      geminiCodeLoggedIn: false,
      qwenLoggedIn: false,
      grokLoggedIn: false,
      copilotLoggedIn: false,
      codexEvidencePaths: [],
      claudeCodeEvidencePaths: [],
      geminiCodeEvidencePaths: [],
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
      geminiCodeLoggedIn: Boolean(response?.geminiCodeLoggedIn),
      qwenLoggedIn: Boolean(response?.qwenLoggedIn),
      grokLoggedIn: Boolean(response?.grokLoggedIn),
      copilotLoggedIn: Boolean(response?.copilotLoggedIn),
      codexEvidencePaths: response?.codexEvidencePaths ?? [],
      claudeCodeEvidencePaths: response?.claudeCodeEvidencePaths ?? [],
      geminiCodeEvidencePaths: response?.geminiCodeEvidencePaths ?? [],
      qwenEvidencePaths: response?.qwenEvidencePaths ?? [],
      grokEvidencePaths: response?.grokEvidencePaths ?? [],
      copilotEvidencePaths: response?.copilotEvidencePaths ?? [],
    };
  } catch (error) {
    console.warn('[Setup] Failed to fetch CLI auth status:', error);
    return {
      claudeCodeLoggedIn: false,
      codexLoggedIn: false,
      geminiCodeLoggedIn: false,
      qwenLoggedIn: false,
      grokLoggedIn: false,
      copilotLoggedIn: false,
      codexEvidencePaths: [],
      claudeCodeEvidencePaths: [],
      geminiCodeEvidencePaths: [],
      qwenEvidencePaths: [],
      grokEvidencePaths: [],
      copilotEvidencePaths: [],
    };
  }
}

export async function fetchDependencySetupStatus(): Promise<DependencySetupStatus> {
  const runtime = getRemoteRuntime();
  if (runtime.enabled && !runtime.authReady) {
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
  try {
    const response = await typedApi.get('/system/setup/dependencies');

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
