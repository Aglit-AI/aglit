import { isMobileNativeRuntimeView, mobileNativeRuntimeEmployeeId, mobileNativeRuntimeDeviceId } from '../api/private-native-runtime';
import {
  PROVIDER_DEFAULT_MODEL_SELECTION,
  ProviderModelSettings,
  normalizeProviderInput,
  Provider,
  getVisionModels,
  getDefaultVisionModel,
  isProviderDefaultModelSelection,
  resolveProviderModelSelection,
  resolveProviderVisionModelSelection,
} from '@aglit-ai/types';
import { typedApi } from '../api/desktop-api';
import { runtimeAPI } from '../api/runtime-api';
import { getRemoteRuntime } from '../config/remote-runtime';

type ProviderSettings = ProviderModelSettings & {
  chatProvider: Provider;
  chatModel?: string;
  visionProvider: Provider;
  visionModel?: string;
  developerModeEnabled?: boolean;
  isDemoComputer?: boolean;
  demoModeEnabled?: boolean;
  toolApprovalMode?: 'all' | 'read_only' | 'intelligent' | 'none';
  wakeWordSummonEnabled?: boolean;
  interactiveLearningEnabled?: boolean;
  interactiveLearningDiarizationEnabled?: boolean;
  showHiddenChats?: boolean;
  showEnterpriseExtensionSetup?: boolean;
  biometricToolApprovalEnabled?: boolean;
  speakReasoningEnabled?: boolean;
  voiceBasedApprovalsEnabled?: boolean;
  preferredUIMode?: 'text' | 'voice';
};

const DEFAULT_PROVIDER: Provider = 'codex';
export const DEFAULT_MODEL_SELECTION = PROVIDER_DEFAULT_MODEL_SELECTION;

export function getDefaultModelForProvider(provider?: Provider | null): string | undefined {
  if (!provider) return undefined;
  return resolveProviderModelSelection(provider, DEFAULT_MODEL_SELECTION);
}

export function getResolvedDefaultModelForProvider(provider?: Provider | null): string | undefined {
  return getDefaultModelForProvider(provider);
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

export function getResolvedDefaultVisionModelForProvider(
  provider?: Provider | null
): string | undefined {
  return getDefaultVisionModelForProvider(provider);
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
  if (isProviderDefaultModelSelection(model)) {
    return Boolean(getDefaultVisionModel(provider));
  }
  const resolved = resolveProviderVisionModelSelection(provider, model);
  if (!resolved) return false;
  return visionModels.some(m => m.id.toLowerCase() === resolved.toLowerCase());
}

let lastProvider: Provider | null = null;
let lastVisionProvider: Provider | null = null;

const isBootstrappedDemoComputer = (): boolean =>
  typeof window !== 'undefined' &&
  (window as Window & { __AGLIT_DEMO_COMPUTER__?: boolean }).__AGLIT_DEMO_COMPUTER__ === true;

const buildDefaultProviderSettings = (): ProviderSettings => ({
  chatProvider: DEFAULT_PROVIDER,
  chatModel: DEFAULT_MODEL_SELECTION,
  visionProvider: DEFAULT_PROVIDER,
  visionModel: DEFAULT_MODEL_SELECTION,
  developerModeEnabled: false,
  isDemoComputer: isBootstrappedDemoComputer(),
  demoModeEnabled: false,
  toolApprovalMode: 'intelligent',
  wakeWordSummonEnabled: false,
  interactiveLearningEnabled: false,
  interactiveLearningDiarizationEnabled: false,
  showHiddenChats: false,
  showEnterpriseExtensionSetup: false,
  biometricToolApprovalEnabled: false,
  speakReasoningEnabled: false,
  voiceBasedApprovalsEnabled: false,
  preferredUIMode: 'text',
});

export async function fetchProviderSettings(): Promise<ProviderSettings> {
  if (isMobileNativeRuntimeView()) {
    const nativeEmployeeId = mobileNativeRuntimeEmployeeId();
    if (!nativeEmployeeId) throw new Error('Configured native agent unavailable');
    const agent = await runtimeAPI.getAgent(nativeEmployeeId);
    const provider = normalizeProviderInput(agent?.providerSettings?.chatProvider) ?? DEFAULT_PROVIDER;
    const mode = localStorage.getItem(`aglit.native.preferred-ui-mode:${mobileNativeRuntimeDeviceId()}`);
    return { ...buildDefaultProviderSettings(), chatProvider: provider, visionProvider: provider,
      chatModel: agent?.providerSettings?.chatModel ?? DEFAULT_MODEL_SELECTION,
      preferredUIMode: mode === 'voice' ? 'voice' : 'text' };
  }
  const runtime = getRemoteRuntime();
  if (runtime.enabled && !runtime.authReady) {
    return buildDefaultProviderSettings();
  }
  if (runtime.enabled && !(await runtimeAPI.hasSecurityEncryptionKey().catch(() => false))) {
    return buildDefaultProviderSettings();
  }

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

      const resolvedVisionProvider =
        visionProvider ?? (providerSupportsVision(normalized) ? normalized : normalized);
      if (normalized && model) {
        model = isProviderDefaultModelSelection(model)
          ? DEFAULT_MODEL_SELECTION
          : (resolveProviderModelSelection(normalized, model) ?? model);
      }
      if (resolvedVisionProvider && visionModel) {
        visionModel = isProviderDefaultModelSelection(visionModel)
          ? DEFAULT_MODEL_SELECTION
          : (resolveProviderVisionModelSelection(resolvedVisionProvider, visionModel) ??
            visionModel);
      }
      const resolvedChatModel = model ?? DEFAULT_MODEL_SELECTION;
      let resolvedVisionModel = visionModel ?? DEFAULT_MODEL_SELECTION;
      if (
        resolvedVisionProvider &&
        resolvedVisionProvider !== normalized &&
        resolvedVisionModel &&
        resolvedVisionModel === (visionModel ?? model ?? resolvedChatModel ?? null)
      ) {
        resolvedVisionModel = DEFAULT_MODEL_SELECTION;
      }
      if (resolvedVisionProvider && resolvedVisionModel) {
        const supported = modelSupportsVision(resolvedVisionProvider, resolvedVisionModel);
        if (!supported) {
          resolvedVisionModel = DEFAULT_MODEL_SELECTION;
        }
      }

      const toolApprovalMode =
        response.settings.toolApprovalMode === 'all' ||
        response.settings.toolApprovalMode === 'read_only' ||
        response.settings.toolApprovalMode === 'intelligent' ||
        response.settings.toolApprovalMode === 'none'
          ? response.settings.toolApprovalMode
          : 'intelligent';
      const developerModeEnabled = (response.settings as any).developerModeEnabled === true;
      const isDemoComputer =
        (response.settings as any).isDemoComputer === true || isBootstrappedDemoComputer();
      const demoModeEnabled = (response.settings as any).demoModeEnabled === true;
      const wakeWordSummonEnabled = response.settings.wakeWordSummonEnabled === true;
      const interactiveLearningEnabled = response.settings.interactiveLearningEnabled === true;
      const interactiveLearningDiarizationEnabled =
        response.settings.interactiveLearningDiarizationEnabled === true;
      const showHiddenChats = response.settings.showHiddenChats === true;
      const showEnterpriseExtensionSetup = response.settings.showEnterpriseExtensionSetup === true;
      const biometricToolApprovalEnabled = response.settings.biometricToolApprovalEnabled === true;
      const speakReasoningEnabled = response.settings.speakReasoningEnabled === true;
      const voiceBasedApprovalsEnabled = response.settings.voiceBasedApprovalsEnabled === true;
      const storedPreferredUIMode =
        (providerSettings?.preferredUIMode as unknown) ??
        (providerSettings?.preferredChatMode as unknown) ??
        (response.settings as any).preferredUIMode ??
        (response.settings as any).preferredChatMode;
      const preferredUIMode =
        storedPreferredUIMode === 'chat'
          ? 'text'
          : storedPreferredUIMode === 'speak'
            ? 'voice'
            : storedPreferredUIMode === 'voice'
              ? 'voice'
              : 'text';

      return {
        chatProvider: normalized,
        chatModel: resolvedChatModel ?? undefined,
        visionProvider: resolvedVisionProvider ?? normalized,
        visionModel: resolvedVisionModel ?? undefined,
        developerModeEnabled,
        isDemoComputer,
        demoModeEnabled,
        toolApprovalMode,
        wakeWordSummonEnabled,
        interactiveLearningEnabled,
        interactiveLearningDiarizationEnabled,
        showHiddenChats,
        showEnterpriseExtensionSetup,
        biometricToolApprovalEnabled,
        speakReasoningEnabled,
        voiceBasedApprovalsEnabled,
        preferredUIMode,
      };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error ?? '');
    const normalized = message.toLowerCase();
    const isExpectedMissingSettings =
      normalized.includes('not found') || normalized.includes('route_not_documented');
    if (!isExpectedMissingSettings) {
      console.error('⚠️ Failed to fetch provider settings:', error);
    }
  }

  return buildDefaultProviderSettings();
}
