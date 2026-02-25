import {
  ProviderModelSettings,
  normalizeProviderInput,
  Provider,
  getDefaultModel,
  getVisionModels,
  getDefaultVisionModel,
} from '@aglit-ai/types';
import { typedApi } from '../api/desktop-api';

type ProviderSettings = ProviderModelSettings & {
  chatProvider: Provider;
  chatModel?: string;
  visionProvider: Provider;
  visionModel?: string;
  avatarScene?: string;
  toolApprovalMode?: 'all' | 'read_only' | 'none';
  proactiveAgentModeEnabled?: boolean;
  wakeWordSummonEnabled?: boolean;
  interactiveLearningEnabled?: boolean;
  interactiveLearningDiarizationEnabled?: boolean;
  agentLearningEnabled?: boolean;
  showHiddenChats?: boolean;
  showEnterpriseExtensionSetup?: boolean;
  biometricToolApprovalEnabled?: boolean;
  speakReasoningEnabled?: boolean;
  voiceBasedApprovalsEnabled?: boolean;
};

const DEFAULT_PROVIDER: Provider = 'gemini';

export function getDefaultModelForProvider(provider?: Provider | null): string | undefined {
  if (!provider) return undefined;
  const defaultModel = getDefaultModel(provider);
  return defaultModel?.id;
}

function getDefaultVisionModelForProviderFromTypes(provider?: Provider | null): string | null {
  if (!provider) return null;
  const defaultVisionModel = getDefaultVisionModel(provider);
  return defaultVisionModel?.id ?? null;
}

export function providerSupportsVision(provider?: Provider | null): boolean {
  if (!provider) return false;
  const visionModels = getVisionModels(provider);
  return visionModels.length > 0;
}

export function getDefaultVisionModelForProvider(provider?: Provider | null): string | undefined {
  if (!provider) return undefined;
  const visionModel = getDefaultVisionModelForProviderFromTypes(provider);
  return visionModel ?? undefined;
}

export function resolveVisionModelRecommendation(
  provider: Provider | null | undefined,
  model: string | null | undefined
): string | undefined {
  if (!providerSupportsVision(provider)) {
    return undefined;
  }
  const trimmed = model?.trim();
  if (trimmed && modelSupportsVision(provider, trimmed)) {
    return trimmed;
  }
  return getDefaultVisionModelForProvider(provider);
}

export function modelSupportsVision(provider: Provider | null | undefined, model?: string | null) {
  if (!provider) return false;
  const visionModels = getVisionModels(provider);
  if (visionModels.length === 0) return false;
  if (!model) return false;
  return visionModels.some(m => m.id === model.trim());
}

let lastProvider: Provider | null = null;
let lastVisionProvider: Provider | null = null;

export async function fetchProviderSettings(): Promise<ProviderSettings> {
  try {
    const response = await typedApi.get('/system/user-settings');

    if (response?.success && response.settings) {
      const providerSettings = response.settings.providerSettings as
        | Record<string, unknown>
        | undefined;
      const candidateProvider =
        (typeof providerSettings?.chatProvider === 'string'
          ? (providerSettings.chatProvider as string)
          : (response.settings as any).chatProvider) ?? null;
      const normalized = normalizeProviderInput(candidateProvider) ?? DEFAULT_PROVIDER;
      let model =
        typeof providerSettings?.chatModel === 'string' &&
        providerSettings.chatModel.trim().length > 0
          ? providerSettings.chatModel.trim()
          : typeof response.settings.chatModel === 'string' &&
              response.settings.chatModel.trim().length > 0
            ? response.settings.chatModel.trim()
            : null;
      const avatarModel =
        typeof providerSettings?.avatarModel === 'string' &&
        providerSettings.avatarModel.trim().length > 0
          ? providerSettings.avatarModel.trim()
          : null;
      const avatarScene =
        typeof providerSettings?.avatarScene === 'string' &&
        providerSettings.avatarScene.trim().length > 0
          ? providerSettings.avatarScene.trim()
          : null;
      const visionProviderCandidate =
        typeof providerSettings?.visionProvider === 'string'
          ? (providerSettings.visionProvider as string)
          : (response.settings as any).visionProvider;
      const visionProvider = normalizeProviderInput(visionProviderCandidate) ?? null;
      let visionModel =
        typeof providerSettings?.visionModel === 'string' &&
        providerSettings.visionModel.trim().length > 0
          ? providerSettings.visionModel.trim()
          : typeof response.settings.visionModel === 'string' &&
              response.settings.visionModel.trim().length > 0
            ? response.settings.visionModel.trim()
            : null;

      if (lastProvider && normalized !== lastProvider) {
        model = null;
      }
      if (lastVisionProvider && visionProvider && visionProvider !== lastVisionProvider) {
        visionModel = null;
      }

      lastProvider = normalized;
      if (visionProvider) {
        lastVisionProvider = visionProvider;
      }

      const resolvedModel = model ?? getDefaultModelForProvider(normalized);
      const resolvedVisionProvider =
        visionProvider ?? (providerSupportsVision(normalized) ? normalized : normalized);
      let resolvedVisionModel =
        visionModel ?? getDefaultVisionModelForProvider(resolvedVisionProvider);
      if (
        resolvedVisionProvider &&
        resolvedVisionProvider !== normalized &&
        resolvedVisionModel &&
        resolvedVisionModel === (visionModel ?? model ?? resolvedModel ?? null)
      ) {
        resolvedVisionModel = getDefaultVisionModelForProvider(resolvedVisionProvider);
      }
      if (resolvedVisionProvider && resolvedVisionModel) {
        const supported = modelSupportsVision(resolvedVisionProvider, resolvedVisionModel);
        if (!supported) {
          resolvedVisionModel = getDefaultVisionModelForProvider(resolvedVisionProvider);
        }
      }

      const toolApprovalMode =
        response.settings.toolApprovalMode === 'read_only' ||
        response.settings.toolApprovalMode === 'none'
          ? response.settings.toolApprovalMode
          : 'all';
      const proactiveAgentModeEnabled = response.settings.proactiveAgentModeEnabled === true;
      const wakeWordSummonEnabled = response.settings.wakeWordSummonEnabled === true;
      const interactiveLearningEnabled = response.settings.interactiveLearningEnabled === true;
      const interactiveLearningDiarizationEnabled =
        response.settings.interactiveLearningDiarizationEnabled === true;
      const agentLearningEnabled = (response.settings as any).agentLearningEnabled === true;
      const showHiddenChats = response.settings.showHiddenChats === true;
      const showEnterpriseExtensionSetup = response.settings.showEnterpriseExtensionSetup === true;
      const biometricToolApprovalEnabled = response.settings.biometricToolApprovalEnabled !== false;
      const speakReasoningEnabled = response.settings.speakReasoningEnabled === true;
      const voiceBasedApprovalsEnabled = response.settings.voiceBasedApprovalsEnabled === true;

      return {
        chatProvider: normalized,
        chatModel: resolvedModel ?? undefined,
        visionProvider: resolvedVisionProvider ?? normalized,
        visionModel: resolvedVisionModel ?? undefined,
        avatarModel: avatarModel ?? undefined,
        avatarScene: avatarScene ?? undefined,
        toolApprovalMode,
        proactiveAgentModeEnabled,
        wakeWordSummonEnabled,
        interactiveLearningEnabled,
        interactiveLearningDiarizationEnabled,
        agentLearningEnabled,
        showHiddenChats,
        showEnterpriseExtensionSetup,
        biometricToolApprovalEnabled,
        speakReasoningEnabled,
        voiceBasedApprovalsEnabled,
      };
    }
  } catch (error) {
    console.error('⚠️ Failed to fetch provider settings:', error);
  }

  return {
    chatProvider: DEFAULT_PROVIDER,
    chatModel: getDefaultModelForProvider(DEFAULT_PROVIDER) ?? undefined,
    visionProvider: DEFAULT_PROVIDER,
    visionModel: getDefaultVisionModelForProvider(DEFAULT_PROVIDER) ?? undefined,
    toolApprovalMode: 'all',
    proactiveAgentModeEnabled: false,
    wakeWordSummonEnabled: false,
    interactiveLearningEnabled: false,
    interactiveLearningDiarizationEnabled: false,
    agentLearningEnabled: false,
    showHiddenChats: false,
    showEnterpriseExtensionSetup: false,
    biometricToolApprovalEnabled: true,
    speakReasoningEnabled: false,
    voiceBasedApprovalsEnabled: false,
  };
}
