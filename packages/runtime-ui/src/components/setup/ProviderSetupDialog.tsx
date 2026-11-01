import { ModelSharingSettings } from './ModelSharingSettings';
import { typedApi } from '@/api/desktop-api';
import { Dialog } from '@/components/Dialog';
import { DocsButton } from '@/components/DocsButton';
import { GradientButton } from '@/components/GradientButton';
import MarkdownRenderer from '@/components/MarkdownRenderer';
import {
  InteractiveTerminal,
  type TerminalStreamStatus,
} from '@/components/terminal/InteractiveTerminal';
import modelsDoc from '@/content/models/models.md?raw';
import { useProviderAuthFlow } from '@/hooks/useProviderAuthFlow';
import { useToastStore } from '@/hooks/useToast';
import { useTypedTranslation } from '@/i18n';
import { useProviderSettingsStore as providerSettingsStore } from '@/stores/providerSettingsStore';
import { getAssetPath } from '@/utils/assets';
import { usePerformanceMonitor } from '@/utils/performanceMonitor';
import { getProviderUpgradeUrl, isProviderAuthenticated } from '@/utils/providerAuth';
import {
  DEFAULT_MODEL_SELECTION,
  getDefaultModelForProvider,
  modelSupportsVision,
  providerSupportsVision,
  resolveVisionModelRecommendation,
} from '@/utils/providerSettings';
import { ProviderSetupStatus } from '@/utils/setupChecks';
import { useWhyDidYouUpdate } from '@/utils/useWhyDidYouUpdate';

import { ReactNode, useCallback, useEffect, useMemo, useState } from 'react';

import {
  AGLIT_ROUTABLE_PROVIDERS,
  type AglitRouteTarget,
  type Provider,
  getProviderModels,
  providerDisplayLabel,
} from '@aglit-ai/types';
import { ArrowRight, Check, Globe, Loader2, ShieldAlert } from 'lucide-react';

import {
  CustomEndpointConfig,
  type CustomEndpointState,
  createCustomEndpointState,
} from './CustomEndpointConfig';
import { ProviderDeviceCodePanel } from './ProviderDeviceCodePanel';
import { useProviderSetup } from './useProviderSetup';

import { customChatProviderSettings, readEndpointModels } from './custom-endpoint-config';

type ProviderMode = 'builtin' | 'custom';

interface ProviderSetupDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

export function ProviderSetupDialog({ isOpen, onClose }: ProviderSetupDialogProps) {
  const { t } = useTypedTranslation();
  usePerformanceMonitor('ProviderSetupDialog');
  useWhyDidYouUpdate('ProviderSetupDialog', { isOpen });
  const {
    status: providerStatus,
    providerSelection,
    providerModelInput,
    visionProviderSelection,
    aglitRouteTargets,
    visionProviderModelInput,
    setProviderSelection,
    setProviderModelInput,
    setVisionProviderSelection,
    setAglitRouteTargets,
    setVisionProviderModelInput,
    setUserModifiedProvider,
    setUserModifiedModel,
    setUserModifiedVisionProvider,
    setUserModifiedVisionModel,
    isSaving,
    error: providerStepError,
    setError: setProviderStepError,
    refresh,
    save,
  } = useProviderSetup();
  const chatProvider = providerStatus?.providerSettings?.chatProvider ?? null;
  const [_isRefreshing, setIsRefreshing] = useState(false);
  const [isClearing, setIsClearing] = useState(false);
  const [showDocs, setShowDocs] = useState(false);
  const { addToast } = useToastStore();
  const [showProviderCli, setShowProviderCli] = useState(false);
  const handleProviderAuthenticated = useCallback(() => {
    void refresh();
  }, [refresh]);
  const {
    status: authStatus,
    error: authError,
    waitingHint: authWaitingHint,
    deviceCode: authDeviceCode,
    verificationUrl: authVerificationUrl,
    launch: launchAuth,
    reset: resetAuth,
  } = useProviderAuthFlow({
    enabled: isOpen,
    onAuthenticated: handleProviderAuthenticated,
  });

  // Custom endpoint mode state
  const [providerMode, setProviderMode] = useState<ProviderMode>('builtin');
  const [customChatConfig, setCustomChatConfig] = useState<CustomEndpointState>(
    createCustomEndpointState()
  );

  useEffect(() => {
    if (!isOpen) {
      setProviderStepError(null);
      resetAuth();
      setShowProviderCli(false);
      return;
    }

    // Reset custom mode when dialog opens
    setProviderMode('builtin');
    setCustomChatConfig(createCustomEndpointState());

    setIsRefreshing(true);
    refresh()
      .then(updated => {
        const settings = updated?.providerSettings;
        const endpoint = settings?.customEndpoints?.find(value => value.id === settings.chatEndpointId);
        if (!endpoint || !['aglit', 'custom'].includes(settings?.chatProvider ?? '') ||
            (settings?.chatProvider === 'aglit' && endpoint.id !== 'aglit-model-proxy')) return;
        setProviderMode('custom');
        setCustomChatConfig({ ...createCustomEndpointState(), endpointId: endpoint.id,
          endpointUrl: endpoint.endpointUrl, providerName: endpoint.name, headers: endpoint.headers?.map((header, index) => ({ ...header, id: String(index) })) ?? [],
          models: readEndpointModels({ models: endpoint.models }, 'chat'), selectedModelId: settings?.chatModel ?? '',
          managedProvider: settings?.chatProvider === 'aglit' ? 'aglit' : undefined,
          isConnected: false });
      })
      .catch(() => {
        /* handled */
      })
      .finally(() => setIsRefreshing(false));
  }, [isOpen, refresh, setProviderStepError]);

  const authProviderSettings = useMemo(
    () =>
      providerSelection === 'aglit'
        ? {
            ...(providerStatus?.providerSettings ?? {}),
            aglitRouteTargets,
          }
        : (providerStatus?.providerSettings ?? null),
    [aglitRouteTargets, providerSelection, providerStatus?.providerSettings]
  );
  const selectedProviderAuthenticated = providerSelection
    ? isProviderAuthenticated(providerSelection, providerStatus?.cliStatus, authProviderSettings)
    : Boolean(providerStatus?.providerAuthenticated);
  const providerComplete = Boolean(
    (providerMode === 'custom' && customChatConfig.isConnected) ||
    (providerSelection
      ? selectedProviderAuthenticated
      : providerStatus?.providerConfigured && providerStatus?.providerAuthenticated)
  );
  const visionConfigured = Boolean(providerStatus?.visionProviderConfigured);

  const handleProviderSelection = (provider: Provider) => {
    const providerChanged = providerSelection !== provider;
    if (providerChanged) {
      setProviderModelInput(DEFAULT_MODEL_SELECTION);
      // Mark model as modified so refresh() doesn't overwrite our cleared value
      setUserModifiedModel(true);
    }
    setUserModifiedProvider(true);
    setProviderSelection(provider);
    setShowProviderCli(false);
    resetAuth();
    setProviderStepError(null);

    if (
      providerSupportsVision(provider) &&
      !visionConfigured &&
      !visionProviderSelection &&
      !visionProviderModelInput.trim().length
    ) {
      const recommendedVisionModel = resolveVisionModelRecommendation(provider, providerModelInput);
      setVisionProviderSelection(provider);
      setVisionProviderModelInput(recommendedVisionModel ?? '');
      setUserModifiedVisionProvider(true);
      setUserModifiedVisionModel(true);
    }
  };

  const handleClearSelection = async () => {
    setIsClearing(true);
    try {
      if (import.meta.env.DEV) {
        console.info('[ProviderSetupDialog] Clearing chat + vision provider selection');
      }
      setProviderSelection(null);
      setProviderModelInput('');
      setVisionProviderSelection(null);
      setVisionProviderModelInput('');
      setUserModifiedProvider(false);
      setUserModifiedModel(false);
      setUserModifiedVisionProvider(false);
      setUserModifiedVisionModel(false);
      setProviderStepError(null);

      await typedApi.put('/system/user-settings', {
        providerSettings: {
          chatProvider: null,
          chatModel: null,
          visionProvider: null,
          visionModel: null,
        },
      });
      if (import.meta.env.DEV) {
        console.info('[ProviderSetupDialog] Cleared provider settings via /system/user-settings');
      }
      const updated = await refresh();
      if (typeof window !== 'undefined' && updated) {
        window.dispatchEvent(
          new CustomEvent<ProviderSetupStatus>('aglit-provider-setup-updated', {
            detail: updated,
          })
        );
      }
    } catch (error) {
      setProviderStepError('Failed to clear selection. Please try again.');
      console.warn('⚠️ [ProviderSetup] Clear selection failed:', error);
    } finally {
      setIsClearing(false);
    }
  };

  const handleProviderModelChange = (value: string) => {
    setProviderModelInput(value);
    setUserModifiedModel(true);
    setProviderStepError(null);

    if (
      providerSelection &&
      providerSupportsVision(providerSelection) &&
      modelSupportsVision(providerSelection, value) &&
      !visionConfigured &&
      !visionProviderSelection
    ) {
      const recommendedVisionModel = resolveVisionModelRecommendation(providerSelection, value);
      setVisionProviderSelection(providerSelection);
      setVisionProviderModelInput(recommendedVisionModel ?? value);
      setUserModifiedVisionProvider(true);
      setUserModifiedVisionModel(true);
    }
  };

  const launchProviderTerminal = useCallback(async () => {
    const targetProvider = providerSelection;
    if (!targetProvider) {
      throw new Error('Select a provider to open the CLI.');
    }
    if (targetProvider === 'aglit') {
      throw new Error(
        "Aglit uses Aglit's model first, then falls back to model providers on this computer. There is no separate Aglit CLI login."
      );
    }

    const response = await typedApi.post(
      '/system/setup/providers/{providerId}/login-terminal',
      {},
      { params: { providerId: targetProvider } }
    );

    if (!response?.success || !response.data) {
      throw new Error(response?.error || 'Unable to launch the CLI login. Try again in a moment.');
    }

    setProviderStepError(null);
    return {
      sessionId: response.data.sessionId ?? '',
      streamId: response.data.streamId ?? '',
      terminalSessionId: response.data.windowId ?? response.data.sessionId ?? '',
      agentId: null,
    };
  }, [providerSelection]);

  const handleProviderTerminalStatus = useCallback(
    (status: TerminalStreamStatus) => {
      if (status === 'ended') {
        setTimeout(() => void refresh(), 0);
      }
    },
    [refresh]
  );

  const providerLabel = useMemo(() => {
    if (providerSelection === 'aglit') return 'Aglit';
    if (providerSelection === 'claude') return 'Claude';
    if (providerSelection === 'codex') return 'OpenAI';
    if (providerSelection === 'grok') return 'Grok';
    if (providerSelection === 'qwen') return 'Qwen';
    if (providerSelection === 'copilot') return 'GitHub Copilot';
    if (providerSelection === 'ollama') return 'Ollama';
    return providerSelection ?? 'the selected provider';
  }, [providerSelection]);

  const providerUpgradeUrl = useMemo(
    () => getProviderUpgradeUrl(providerSelection),
    [providerSelection]
  );
  const aglitRouteTargetLabels = useMemo<Record<AglitRouteTarget, string>>(
    () => ({
      claude: 'Claude',
      codex: 'Codex',
      grok: 'Grok',
      copilot: 'Copilot',
      qwen: 'Qwen',
      ollama: 'Ollama',
    }),
    []
  );
  const isAglitRouteTargetConnected = useCallback(
    (target: AglitRouteTarget) =>
      isProviderAuthenticated(target, providerStatus?.cliStatus, authProviderSettings),
    [authProviderSettings, providerStatus]
  );
  const toggleAglitRouteTarget = useCallback(
    (target: AglitRouteTarget) => {
      const nextTargets = aglitRouteTargets.includes(target)
        ? aglitRouteTargets.filter(candidate => candidate !== target)
        : [...aglitRouteTargets, target];
      if (nextTargets.length === 0) {
        return;
      }
      setAglitRouteTargets(nextTargets);
      setProviderStepError(null);
    },
    [aglitRouteTargets, setAglitRouteTargets, setProviderStepError]
  );

  const handleProviderUpgrade = useCallback(() => {
    if (!providerUpgradeUrl) {
      return;
    }
    if (window.electronAPI?.openExternal) {
      void window.electronAPI.openExternal(providerUpgradeUrl);
    } else {
      window.open(providerUpgradeUrl, '_blank', 'noopener,noreferrer');
    }
  }, [providerUpgradeUrl]);

  const providerTerminalElement = providerSelection ? (
    <InteractiveTerminal
      key={`provider-${providerSelection}`}
      title={t('dialogs.providerSetup.terminalTitle')}
      autoLaunch={showProviderCli && isOpen && Boolean(providerSelection)}
      launchTerminal={launchProviderTerminal}
      metadata={{ privacyMode: 'private' }}
      inline
      instructions={
        <div className="space-y-2">
          <p>
            Follow the CLI prompts to authenticate{' '}
            <span className="font-semibold">{providerLabel}</span>. Once the CLI reports success,
            type <code className="rounded bg-slate-800/70 px-1 py-0.5">exit</code>.
          </p>
        </div>
      }
      restartLabel="Open CLI"
      onStatusChange={handleProviderTerminalStatus}
      onLaunchError={error => setProviderStepError(error.message)}
      footer={
        <div className="flex justify-end pt-2">
          <button
            type="button"
            onClick={() => setShowProviderCli(false)}
            className="rounded-md border border-slate-600/60 px-3 py-1 text-[11px] text-slate-200 transition hover:bg-slate-800/70"
          >
            Back to setup
          </button>
        </div>
      }
      showControls={false}
      showWrapper={false}
    />
  ) : null;

  const authStatusLabel = useMemo(() => {
    if (authStatus === 'launching') return 'Launching sign-in...';
    if (authError) return 'Sign-in failed';
    if (authStatus === 'waiting') return 'Waiting for OAuth completion...';
    if (authStatus === 'error') return 'Sign-in failed';
    if (selectedProviderAuthenticated) return 'Connected';
    return 'Sign-in required';
  }, [authError, authStatus, selectedProviderAuthenticated]);

  const authStatusTone = useMemo<'connected' | 'pending' | 'error'>(() => {
    if (authStatus === 'error' || authError) return 'error';
    if (authStatus === 'launching' || authStatus === 'waiting') return 'pending';
    return selectedProviderAuthenticated ? 'connected' : 'pending';
  }, [authError, authStatus, selectedProviderAuthenticated]);

  const providerAuthAction = useMemo(() => {
    if (selectedProviderAuthenticated) {
      return { mode: 'relogin' as const, label: 'Switch account' };
    }
    return { mode: 'login' as const, label: 'Log in' };
  }, [selectedProviderAuthenticated]);

  const aglitProviderPanel =
    providerSelection === 'aglit' ? (
      <div className="flex h-full w-full flex-col gap-3 overflow-y-auto rounded-lg border border-slate-700/60 bg-slate-950/60 p-4 text-xs text-slate-200">
        <div className="flex items-center justify-between">
          <span className="text-[11px] uppercase tracking-wide text-slate-400">Routing</span>
          <span
            className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
              selectedProviderAuthenticated
                ? 'border-emerald-400/50 bg-emerald-500/10 text-emerald-200'
                : 'border-amber-400/50 bg-amber-500/10 text-amber-200'
            }`}
          >
            {selectedProviderAuthenticated ? 'Ready' : 'Needs local fallback'}
          </span>
        </div>
        <p className="text-slate-300">
          Aglit uses Aglit's model first, then falls back to model providers on this computer.
          Existing Claude, Codex, and Copilot OAuth sessions are reused automatically. Qwen
          and Ollama are optional and stay off by default.
        </p>
        <div className="grid grid-cols-2 gap-2">
          {AGLIT_ROUTABLE_PROVIDERS.map(target => {
            const enabled = aglitRouteTargets.includes(target);
            const connected = isAglitRouteTargetConnected(target);
            return (
              <button
                key={target}
                type="button"
                onClick={() => toggleAglitRouteTarget(target)}
                className={`rounded-lg border px-3 py-2 text-left transition ${
                  enabled
                    ? 'border-sky-400/60 bg-sky-500/10'
                    : 'border-slate-700/70 bg-slate-900/70 hover:bg-slate-900'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-100">
                    {aglitRouteTargetLabels[target]}
                  </span>
                  <span
                    className={`text-[10px] ${connected ? 'text-emerald-300' : 'text-slate-400'}`}
                  >
                    {connected ? 'Connected' : target === 'ollama' ? 'Local' : 'Not logged in'}
                  </span>
                </div>
                <div className="mt-1 text-[11px] text-slate-400">
                  {enabled ? 'Enabled for routing' : 'Disabled'}
                </div>
              </button>
            );
          })}
        </div>
        <div className="rounded-md border border-slate-700/70 bg-slate-900/70 px-3 py-2 text-[11px] text-slate-300">
          Terminal or quota errors will automatically fail over to another enabled route target.
          Explicit user stops still terminate the session immediately.
        </div>
        <ModelSharingSettings />
      </div>
    ) : null;

  const providerAuthPanel = providerSelection ? (
    <div className="flex h-full w-full flex-col gap-3 rounded-lg border border-slate-700/60 bg-slate-950/60 p-4 text-xs text-slate-200">
      <div className="flex items-center justify-between">
        <span className="text-[11px] uppercase tracking-wide text-slate-400">Authentication</span>
        <span
          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
            authStatusTone === 'connected'
              ? 'border-emerald-400/50 bg-emerald-500/10 text-emerald-200'
              : authStatusTone === 'error'
                ? 'border-rose-400/50 bg-rose-500/10 text-rose-200'
                : 'border-amber-400/50 bg-amber-500/10 text-amber-200'
          }`}
        >
          {authStatusLabel}
        </span>
      </div>
      <p className="text-slate-300">We will open your browser to complete {providerLabel} OAuth.</p>
      {authError && (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-100/90">
          {authError}
        </div>
      )}
      {!authError && authWaitingHint && (
        <div className="rounded-md border border-slate-600/60 bg-slate-900/70 px-3 py-2 text-[11px] text-slate-200">
          {authWaitingHint}
        </div>
      )}
      <ProviderDeviceCodePanel
        provider={providerSelection}
        deviceCode={authDeviceCode}
        verificationUrl={authVerificationUrl}
      />
      <div className="mt-auto flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => {
            console.info('[ProviderSetupDialog] Auth action clicked', {
              provider: providerSelection,
              mode: providerAuthAction.mode,
            });
            void launchAuth(providerSelection, providerAuthAction.mode);
          }}
          className="rounded-md border border-slate-700/70 px-3 py-1.5 text-[11px] font-semibold text-slate-200 transition hover:bg-slate-800/70"
        >
          {providerAuthAction.label}
        </button>
        {providerUpgradeUrl && (
          <button
            type="button"
            onClick={handleProviderUpgrade}
            className="rounded-md border border-slate-700/70 px-3 py-1.5 text-[11px] font-semibold text-slate-200 transition hover:bg-slate-800/70"
          >
            Upgrade
          </button>
        )}
      </div>
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => setShowProviderCli(true)}
          className="text-[11px] font-semibold text-slate-300 underline underline-offset-2 transition hover:text-slate-100"
        >
          Advanced configuration
        </button>
      </div>
    </div>
  ) : null;

  const providerRightPanel = providerSelection ? (
    <div className="relative h-full w-full">
      <div className={showProviderCli ? 'hidden' : 'h-full'}>
        {providerSelection === 'aglit' ? aglitProviderPanel : providerAuthPanel}
      </div>
      <div className={showProviderCli ? 'h-full' : 'hidden'}>{providerTerminalElement}</div>
    </div>
  ) : null;

  const handleClose = () => {
    setProviderStepError(null);
    onClose();
  };

  const handleSave = async () => {
    // Handle custom endpoint mode
    if (providerMode === 'custom') {
      if (!customChatConfig.isConnected) {
        setProviderStepError('Please connect to the custom endpoint first');
        return;
      }
      try {
        const current = await typedApi.get('/system/user-settings');
        await typedApi.put('/system/user-settings', {
          providerSettings: customChatProviderSettings(customChatConfig, current.settings?.providerSettings?.customEndpoints ?? []),
        });
        addToast(
          `Custom endpoint configured: ${customChatConfig.providerName || customChatConfig.endpointUrl}`,
          'success'
        );
        providerSettingsStore.getState().refresh();
        onClose();
        return;
      } catch (error: any) {
        setProviderStepError(error.message || 'Failed to save custom endpoint');
        return;
      }
    }

    // Handle built-in provider mode
    const updated = await save();
    const updatedProvider = updated?.providerSettings?.chatProvider;
    const updatedModel = updated?.providerSettings?.chatModel;
    if (updatedProvider) {
      const modelLabel = updatedModel ? ` and model "${updatedModel}"` : '';
      addToast(`Provider set to ${providerLabel}${modelLabel}`, 'success');
    }
    // Refresh SSOT provider settings store
    providerSettingsStore.getState().refresh();
    if (typeof window !== 'undefined' && updated) {
      window.dispatchEvent(
        new CustomEvent<ProviderSetupStatus>('aglit-provider-setup-updated', {
          detail: updated,
        })
      );
    }
    onClose();
  };

  return (
    <div>
      <Dialog isOpen={isOpen} onClose={handleClose} maxWidth="4xl">
        <div className="flex flex-col h-[80vh] max-h-[80vh] gap-5">
          <div className="flex flex-col flex-grow rounded-lg border border-blue-400/20 bg-slate-950/60 p-4 min-h-0">
            <ProviderStep
              title={t('dialogs.providerSetup.chatProvider')}
              description={t('settings.customEndpointsDescription')}
              providerComplete={providerComplete}
              providerSelection={providerSelection}
              defaultProvider={chatProvider}
              selectedModel={providerModelInput}
              onSelectProvider={handleProviderSelection}
              onModelChange={handleProviderModelChange}
              terminal={providerRightPanel}
              errorMessage={providerStepError}
              onDocsClick={() => setShowDocs(true)}
              // Custom endpoint support
              mode={providerMode}
              onModeChange={setProviderMode}
              customConfig={customChatConfig}
              onCustomConfigChange={setCustomChatConfig}
              capability="chat"
            />
          </div>

          <div className="flex items-center justify-between text-xs text-blue-200/70">
            <span>
              {providerComplete
                ? 'Provider authentication complete.'
                : 'Select your provider and authenticate in your browser.'}
            </span>
            <div className="flex items-center gap-2">
              {import.meta.env.DEV && (
                <button
                  type="button"
                  onClick={handleClearSelection}
                  className="rounded-md border border-amber-300/60 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-100 transition hover:border-amber-200/80 hover:text-white disabled:opacity-60"
                  disabled={isClearing || isSaving}
                >
                  Clear selection (Local Dev Only)
                </button>
              )}
              <GradientButton
                onClick={() => void handleSave()}
                disabled={isSaving}
                className="px-6 py-2 text-sm"
                variant="primary-light"
              >
                {isSaving ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <span className="flex items-center gap-2">
                    Save
                    <ArrowRight className="h-4 w-4" />
                  </span>
                )}
              </GradientButton>
            </div>
          </div>
        </div>
      </Dialog>
      <Dialog isOpen={showDocs} onClose={() => setShowDocs(false)} maxWidth="4xl">
        <div className="px-4 py-4 sm:px-6 sm:py-6">
          <h2 className="text-xl font-semibold text-white">Model Provider SPI</h2>
          <p className="text-xs text-slate-400 mt-1">
            Provider settings, SPI contract, and MCP integration notes.
          </p>
        </div>
        <div className="px-4 pb-6 sm:px-6">
          <MarkdownRenderer content={modelsDoc} />
        </div>
      </Dialog>
    </div>
  );
}

export function VisionProviderSetupDialog({ isOpen, onClose }: ProviderSetupDialogProps) {
  const { t } = useTypedTranslation();
  usePerformanceMonitor('VisionProviderSetupDialog');
  useWhyDidYouUpdate('VisionProviderSetupDialog', { isOpen });
  const {
    status: providerStatus,
    visionProviderSelection,
    visionProviderModelInput,
    setVisionProviderSelection,
    setVisionProviderModelInput,
    setUserModifiedVisionProvider,
    setUserModifiedVisionModel,
    isSaving,
    error: providerStepError,
    setError: setProviderStepError,
    refresh,
    save,
  } = useProviderSetup();
  const chatProvider = providerStatus?.providerSettings?.chatProvider ?? null;
  const visionProvider = providerStatus?.providerSettings?.visionProvider ?? null;
  const [_isRefreshing, setIsRefreshing] = useState(false);
  const [isClearing, setIsClearing] = useState(false);
  const [showDocs, setShowDocs] = useState(false);
  const { addToast } = useToastStore();
  const [showVisionCli, setShowVisionCli] = useState(false);
  const handleVisionAuthenticated = useCallback(() => {
    void refresh();
  }, [refresh]);
  const {
    status: visionAuthStatus,
    error: visionAuthError,
    waitingHint: visionAuthWaitingHint,
    launch: launchVisionAuth,
    reset: resetVisionAuth,
  } = useProviderAuthFlow({
    enabled: isOpen,
    onAuthenticated: handleVisionAuthenticated,
  });

  // Custom endpoint mode state
  const [visionMode, setVisionMode] = useState<ProviderMode>('builtin');
  const [customVisionConfig, setCustomVisionConfig] = useState<CustomEndpointState>(
    createCustomEndpointState()
  );

  useEffect(() => {
    if (!isOpen) {
      setProviderStepError(null);
      resetVisionAuth();
      setShowVisionCli(false);
      return;
    }

    // Reset custom mode when dialog opens
    setVisionMode('builtin');
    setCustomVisionConfig(createCustomEndpointState());

    setIsRefreshing(true);
    refresh()
      .catch(() => {
        /* handled */
      })
      .finally(() => setIsRefreshing(false));
  }, [isOpen, refresh, setProviderStepError]);

  const authProviderSettings = providerStatus?.providerSettings ?? null;
  const selectedVisionAuthenticated = visionProviderSelection
    ? isProviderAuthenticated(
        visionProviderSelection,
        providerStatus?.cliStatus,
        authProviderSettings
      )
    : Boolean(providerStatus?.visionProviderAuthenticated);
  const providerComplete = Boolean(
    (visionMode === 'custom' && customVisionConfig.isConnected) ||
    (visionProviderSelection
      ? selectedVisionAuthenticated
      : providerStatus?.visionProviderConfigured && providerStatus?.visionProviderAuthenticated)
  );

  const handleVisionProviderSelection = (provider: Provider) => {
    setVisionProviderSelection(provider);
    setUserModifiedVisionProvider(true);
    setVisionProviderModelInput(
      resolveVisionModelRecommendation(provider, visionProviderModelInput) ?? ''
    );
    setUserModifiedVisionModel(true);
    setShowVisionCli(false);
    resetVisionAuth();
    setProviderStepError(null);
  };

  const handleVisionModelChange = (value: string) => {
    setVisionProviderModelInput(value);
    setUserModifiedVisionModel(true);
    setProviderStepError(null);
  };

  const handleClearSelection = async () => {
    setIsClearing(true);
    try {
      if (import.meta.env.DEV) {
        console.info('[VisionProviderSetupDialog] Clearing vision provider selection');
      }
      setVisionProviderSelection(null);
      setVisionProviderModelInput('');
      setUserModifiedVisionProvider(false);
      setUserModifiedVisionModel(false);
      setProviderStepError(null);

      await typedApi.put('/system/user-settings', {
        providerSettings: {
          chatProvider: null,
          chatModel: null,
          visionProvider: null,
          visionModel: null,
        },
      });
      if (import.meta.env.DEV) {
        console.info(
          '[VisionProviderSetupDialog] Cleared provider settings via /system/user-settings'
        );
      }
      const updated = await refresh();
      if (typeof window !== 'undefined' && updated) {
        window.dispatchEvent(
          new CustomEvent<ProviderSetupStatus>('aglit-provider-setup-updated', {
            detail: updated,
          })
        );
      }
    } catch (error) {
      setProviderStepError('Failed to clear selection. Please try again.');
      console.warn('⚠️ [VisionProviderSetup] Clear selection failed:', error);
    } finally {
      setIsClearing(false);
    }
  };

  const handleClose = () => {
    setProviderStepError(null);
    onClose();
  };

  const handleSave = async () => {
    // Handle custom endpoint mode
    if (visionMode === 'custom') {
      if (!customVisionConfig.isConnected) {
        setProviderStepError('Please connect to the custom endpoint first');
        return;
      }
      try {
        await typedApi.put('/system/user-settings', {
          providerSettings: {
            visionProvider: 'custom',
            visionEndpoint: customVisionConfig.endpointUrl,
            visionHeaders: customVisionConfig.headers.map(h => ({
              name: h.name,
              value: h.value,
            })),
            visionModel: customVisionConfig.selectedModelId,
          },
        });
        addToast(
          `Custom vision endpoint configured: ${customVisionConfig.providerName || customVisionConfig.endpointUrl}`,
          'success'
        );
        providerSettingsStore.getState().refresh();
        onClose();
        return;
      } catch (error: any) {
        setProviderStepError(error.message || 'Failed to save custom endpoint');
        return;
      }
    }

    // Handle built-in provider mode
    const updated = await save();
    const updatedVisionProvider = updated?.providerSettings?.visionProvider;
    const updatedVisionModel = updated?.providerSettings?.visionModel;
    if (updatedVisionProvider) {
      const label = providerDisplayLabel(updatedVisionProvider);
      const modelLabel = updatedVisionModel ? ` and model "${updatedVisionModel}"` : '';
      addToast(`Vision provider set to ${label}${modelLabel}`, 'success');
    }
    // Refresh SSOT provider settings store
    providerSettingsStore.getState().refresh();
    if (typeof window !== 'undefined' && updated) {
      window.dispatchEvent(
        new CustomEvent<ProviderSetupStatus>('aglit-provider-setup-updated', {
          detail: updated,
        })
      );
    }
    onClose();
  };

  const visionProviderTerminalElement = visionProviderSelection ? (
    <InteractiveTerminal
      key={`vision-provider-${visionProviderSelection}`}
      title={t('dialogs.providerSetup.visionTerminalTitle')}
      autoLaunch={showVisionCli && isOpen && Boolean(visionProviderSelection)}
      launchTerminal={async () => {
        const response = await typedApi.post(
          '/system/setup/providers/{providerId}/login-terminal',
          {},
          { params: { providerId: visionProviderSelection } }
        );

        if (!response?.success || !response.data) {
          throw new Error(
            response?.error || 'Unable to launch the CLI login. Try again in a moment.'
          );
        }

        setProviderStepError(null);
        return {
          sessionId: response.data.sessionId ?? '',
          streamId: response.data.streamId ?? '',
          terminalSessionId: response.data.windowId ?? response.data.sessionId ?? '',
          agentId: null,
        };
      }}
      metadata={{ privacyMode: 'private' }}
      inline
      instructions={
        <div className="space-y-2">
          <p>
            Follow the CLI prompts to authenticate{' '}
            <span className="font-semibold">{providerDisplayLabel(visionProviderSelection)}</span>.
            Once the CLI reports success, type{' '}
            <code className="rounded bg-slate-800/70 px-1 py-0.5">exit</code>.
          </p>
        </div>
      }
      restartLabel="Open CLI"
      onStatusChange={() => {
        setTimeout(() => void refresh(), 0);
      }}
      onLaunchError={error => setProviderStepError(error.message)}
      footer={
        <div className="flex justify-end pt-2">
          <button
            type="button"
            onClick={() => setShowVisionCli(false)}
            className="rounded-md border border-slate-600/60 px-3 py-1 text-[11px] text-slate-200 transition hover:bg-slate-800/70"
          >
            Back to setup
          </button>
        </div>
      }
      showControls={false}
      showWrapper={false}
    />
  ) : null;

  const visionProviderUpgradeUrl = useMemo(
    () => getProviderUpgradeUrl(visionProviderSelection),
    [visionProviderSelection]
  );

  const handleVisionProviderUpgrade = useCallback(() => {
    if (!visionProviderUpgradeUrl) {
      return;
    }
    if (window.electronAPI?.openExternal) {
      void window.electronAPI.openExternal(visionProviderUpgradeUrl);
    } else {
      window.open(visionProviderUpgradeUrl, '_blank', 'noopener,noreferrer');
    }
  }, [visionProviderUpgradeUrl]);

  const visionAuthStatusLabel = useMemo(() => {
    if (visionAuthStatus === 'launching') return 'Launching sign-in...';
    if (visionAuthError) return 'Sign-in failed';
    if (visionAuthStatus === 'waiting') return 'Waiting for OAuth completion...';
    if (visionAuthStatus === 'error') return 'Sign-in failed';
    if (selectedVisionAuthenticated) return 'Connected';
    return 'Sign-in required';
  }, [selectedVisionAuthenticated, visionAuthError, visionAuthStatus]);

  const visionAuthStatusTone = useMemo<'connected' | 'pending' | 'error'>(() => {
    if (visionAuthStatus === 'error' || visionAuthError) return 'error';
    if (visionAuthStatus === 'launching' || visionAuthStatus === 'waiting') return 'pending';
    return selectedVisionAuthenticated ? 'connected' : 'pending';
  }, [selectedVisionAuthenticated, visionAuthError, visionAuthStatus]);

  const visionAuthAction = useMemo(() => {
    if (selectedVisionAuthenticated) {
      return { mode: 'relogin' as const, label: 'Switch account' };
    }
    return { mode: 'login' as const, label: 'Log in' };
  }, [selectedVisionAuthenticated]);

  const visionAuthPanel = visionProviderSelection ? (
    <div className="flex h-full w-full flex-col gap-3 rounded-lg border border-slate-700/60 bg-slate-950/60 p-4 text-xs text-slate-200">
      <div className="flex items-center justify-between">
        <span className="text-[11px] uppercase tracking-wide text-slate-400">Authentication</span>
        <span
          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
            visionAuthStatusTone === 'connected'
              ? 'border-emerald-400/50 bg-emerald-500/10 text-emerald-200'
              : visionAuthStatusTone === 'error'
                ? 'border-rose-400/50 bg-rose-500/10 text-rose-200'
                : 'border-amber-400/50 bg-amber-500/10 text-amber-200'
          }`}
        >
          {visionAuthStatusLabel}
        </span>
      </div>
      <p className="text-slate-300">We will open your browser to complete vision provider OAuth.</p>
      {visionAuthError && (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-100/90">
          {visionAuthError}
        </div>
      )}
      {!visionAuthError && visionAuthWaitingHint && (
        <div className="rounded-md border border-slate-600/60 bg-slate-900/70 px-3 py-2 text-[11px] text-slate-200">
          {visionAuthWaitingHint}
        </div>
      )}
      <div className="mt-auto flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => void launchVisionAuth(visionProviderSelection, visionAuthAction.mode)}
          className="rounded-md border border-slate-700/70 px-3 py-1.5 text-[11px] font-semibold text-slate-200 transition hover:bg-slate-800/70"
        >
          {visionAuthAction.label}
        </button>
        {visionProviderUpgradeUrl && (
          <button
            type="button"
            onClick={handleVisionProviderUpgrade}
            className="rounded-md border border-slate-700/70 px-3 py-1.5 text-[11px] font-semibold text-slate-200 transition hover:bg-slate-800/70"
          >
            Upgrade
          </button>
        )}
      </div>
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => setShowVisionCli(true)}
          className="text-[11px] font-semibold text-slate-300 underline underline-offset-2 transition hover:text-slate-100"
        >
          Advanced configuration
        </button>
      </div>
    </div>
  ) : null;

  const visionRightPanel = visionProviderSelection ? (
    <div className="relative h-full w-full">
      <div className={showVisionCli ? 'hidden' : 'h-full'}>{visionAuthPanel}</div>
      <div className={showVisionCli ? 'h-full' : 'hidden'}>{visionProviderTerminalElement}</div>
    </div>
  ) : null;

  return (
    <div>
      <Dialog isOpen={isOpen} onClose={handleClose} maxWidth="4xl">
        <div className="flex flex-col h-[80vh] max-h-[80vh] gap-5">
          <div className="flex flex-col flex-grow rounded-lg border border-blue-400/20 bg-slate-950/60 p-4 min-h-0">
            <ProviderStep
              title={t('dialogs.providerSetup.visionProvider')}
              description={t('settings.customEndpointsDescription')}
              providerComplete={providerComplete}
              providerSelection={visionProviderSelection}
              defaultProvider={visionProvider ?? chatProvider ?? null}
              selectedModel={visionProviderModelInput}
              onSelectProvider={handleVisionProviderSelection}
              onModelChange={handleVisionModelChange}
              terminal={visionRightPanel}
              errorMessage={providerStepError}
              isVisionStep
              onDocsClick={() => setShowDocs(true)}
              // Custom endpoint support
              mode={visionMode}
              onModeChange={setVisionMode}
              customConfig={customVisionConfig}
              onCustomConfigChange={setCustomVisionConfig}
              capability="vision"
            />
          </div>

          <div className="flex items-center justify-between text-xs text-blue-200/70">
            <span>
              {providerComplete
                ? 'Vision provider authentication complete.'
                : 'Select your vision provider and authenticate in your browser.'}
            </span>
            <div className="flex items-center gap-2">
              {import.meta.env.DEV && (
                <button
                  type="button"
                  onClick={handleClearSelection}
                  className="rounded-md border border-amber-300/60 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-100 transition hover:border-amber-200/80 hover:text-white disabled:opacity-60"
                  disabled={isClearing || isSaving}
                >
                  Clear selection (Local Dev Only)
                </button>
              )}
              <GradientButton
                onClick={() => void handleSave()}
                disabled={isSaving}
                className="px-6 py-2 text-sm"
                variant="primary-light"
              >
                {isSaving ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <span className="flex items-center gap-2">
                    Save
                    <ArrowRight className="h-4 w-4" />
                  </span>
                )}
              </GradientButton>
            </div>
          </div>
        </div>
      </Dialog>
      <Dialog isOpen={showDocs} onClose={() => setShowDocs(false)} maxWidth="4xl">
        <div className="px-4 py-4 sm:px-6 sm:py-6">
          <h2 className="text-xl font-semibold text-white">Model Provider SPI</h2>
          <p className="text-xs text-slate-400 mt-1">
            Provider settings, SPI contract, and MCP integration notes.
          </p>
        </div>
        <div className="px-4 pb-6 sm:px-6">
          <MarkdownRenderer content={modelsDoc} />
        </div>
      </Dialog>
    </div>
  );
}

interface ProviderStepProps {
  title: string;
  description: string;
  providerComplete: boolean;
  providerSelection: Provider | null;
  defaultProvider: Provider | null;
  selectedModel: string;
  onSelectProvider: (provider: Provider) => void;
  onModelChange: (model: string) => void;
  terminal: ReactNode;
  errorMessage: string | null;
  isVisionStep?: boolean;
  onDocsClick?: () => void;
  // Custom endpoint support
  mode?: ProviderMode;
  onModeChange?: (mode: ProviderMode) => void;
  customConfig?: CustomEndpointState;
  onCustomConfigChange?: (config: CustomEndpointState) => void;
  capability?: 'chat' | 'vision';
}

function ProviderStep({
  title,
  description,
  providerComplete,
  providerSelection,
  defaultProvider,
  selectedModel,
  onSelectProvider,
  onModelChange,
  terminal,
  errorMessage,
  isVisionStep = false,
  onDocsClick,
  mode = 'builtin',
  onModeChange,
  customConfig,
  onCustomConfigChange,
  capability = 'chat',
}: ProviderStepProps) {
  const { t } = useTypedTranslation();
  const [currentPage, setCurrentPage] = useState(0);

  const getAvailableModels = (provider: Provider): string[] => {
    const models = getProviderModels(provider);
    return ['', ...models.map(m => m.id)];
  };

  const allProviderCards = useMemo(
    () =>
      [
        {
          id: 'aglit' as Provider,
          name: 'Aglit',
          description:
            "Uses Aglit's model first, then falls back to model providers on this computer.",
          image: getAssetPath('logo.png'),
          costTier: 'free' as const,
          supportsVision: true,
        },

        {
          id: 'codex' as Provider,
          name: 'GPT (OpenAI)',
          description: 'Free to use with quotas.',
          image: getAssetPath('chat-gpt.png'),
          costTier: 'free' as const,
          supportsVision: true,
        },
        {
          id: 'claude' as Provider,
          name: 'Claude (Anthropic)',
          description: 'Requires a subscription.',
          image: getAssetPath('anthropic.png'),
          costTier: 'paid' as const,
          supportsVision: true,
        },
        {
          id: 'grok' as Provider,
          name: 'Grok (xAI)',
          description: 'Uses the Grok Build CLI. Sign in with grok.com or XAI_API_KEY.',
          image: getAssetPath('grok.png'),
          costTier: 'paid' as const,
          supportsVision: true,
        },
        {
          id: 'qwen' as Provider,
          name: 'Qwen (Alibaba)',
          description: 'Free to use with quotas.',
          image: getAssetPath('qwen.png'),
          costTier: 'free' as const,
          supportsVision: true,
        },
        {
          id: 'copilot' as Provider,
          name: 'GitHub Copilot',
          description: 'Free to use with quotas.',
          image: getAssetPath('copilot.png'),
          costTier: 'free' as const,
          supportsVision: false,
        },
        {
          id: 'ollama' as Provider,
          name: 'Ollama (Local)',
          description: 'Run models locally. Free.',
          image: getAssetPath('ollama.png'),
          costTier: 'free' as const,
          supportsVision: true,
        },
      ] satisfies Array<{
        id: Provider;
        name: string;
        description: string;
        image: string;
        costTier: 'free' | 'paid';
        supportsVision: boolean;
      }>,
    []
  );

  const providersPerPage = 6;
  const visibleCards = useMemo(
    () => (isVisionStep ? allProviderCards.filter(card => card.supportsVision) : allProviderCards),
    [allProviderCards, isVisionStep]
  );
  const totalPages = Math.ceil(visibleCards.length / providersPerPage);
  const paginatedCards = visibleCards.slice(
    currentPage * providersPerPage,
    (currentPage + 1) * providersPerPage
  );

  const activeProvider = providerSelection ?? (providerComplete ? defaultProvider : null);

  useEffect(() => {
    if (activeProvider) {
      const activeIndex = allProviderCards.findIndex(card => card.id === activeProvider);
      if (activeIndex !== -1) {
        const providerPage = Math.floor(activeIndex / providersPerPage);
        if (providerPage !== currentPage) {
          setCurrentPage(providerPage);
        }
      }
    }
  }, [activeProvider, allProviderCards, currentPage, providersPerPage]);

  const availableModelsForActiveProvider = (() => {
    if (!activeProvider) return [''];
    const models = getAvailableModels(activeProvider);
    if (isVisionStep && activeProvider === 'qwen') {
      return ['', 'vision-model'];
    }
    if (isVisionStep && activeProvider === 'ollama') {
      return ['', 'llama3.2-vision:11b'];
    }
    return models;
  })();
  const modelSuggestions = availableModelsForActiveProvider.filter(
    model => model.trim().length > 0
  );
  const modelListId =
    activeProvider && modelSuggestions.length > 0
      ? `provider-model-options-${activeProvider}`
      : undefined;
  const defaultModelPlaceholder =
    getDefaultModelForProvider(activeProvider) || modelSuggestions[0] || 'recommended';

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <header className="flex items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-blue-100">{title}</h3>
          <p className="text-xs text-blue-200/70">{description}</p>
        </div>
        <div className="flex items-center gap-2">
          {onDocsClick ? (
            <DocsButton
              onClick={onDocsClick}
              variant="compact"
              label={t('settings.viewDocumentation')}
              title={t('dialogs.providerSetup.viewDocs')}
            />
          ) : null}
          {providerComplete ? (
            <span className="flex items-center gap-1 rounded-full border border-emerald-500/50 bg-emerald-500/10 px-3 py-1 text-xs text-emerald-200">
              <Check className="h-3 w-3" />
              {t('common.status.connected')}
            </span>
          ) : (
            <span className="flex items-center gap-1 rounded-full border border-amber-500/50 bg-amber-500/10 px-3 py-1 text-xs text-amber-200">
              <ShieldAlert className="h-3 w-3" />
              {t('common.status.pending')}
            </span>
          )}
        </div>
      </header>

      {/* Mode Toggle */}
      {onModeChange && (
        <div className="flex gap-2 mt-3 mb-2">
          <button
            type="button"
            onClick={() => onModeChange('builtin')}
            className={`flex-1 py-2 px-4 rounded-lg text-sm font-medium transition-all ${
              mode === 'builtin'
                ? 'bg-blue-500/20 border border-blue-500 text-blue-300'
                : 'bg-slate-800 border border-slate-700 text-slate-400 hover:border-slate-600'
            }`}
          >
            Built-in Providers
          </button>
          <button
            type="button"
            onClick={() => onModeChange('custom')}
            className={`flex-1 py-2 px-4 rounded-lg text-sm font-medium transition-all flex items-center justify-center gap-2 ${
              mode === 'custom'
                ? 'bg-purple-500/20 border border-purple-500 text-purple-300'
                : 'bg-slate-800 border border-slate-700 text-slate-400 hover:border-slate-600'
            }`}
          >
            <Globe className="h-4 w-4" />
            Custom Endpoint
          </button>
        </div>
      )}

      {/* Custom Endpoint Mode */}
      {mode === 'custom' && customConfig && onCustomConfigChange ? (
        <div className="flex-1 min-h-0 overflow-y-auto pt-4">
          <CustomEndpointConfig
            capability={capability}
            state={customConfig}
            onChange={onCustomConfigChange}
          />
        </div>
      ) : (
        /* Built-in Provider Mode */
        <div className="grid flex-1 min-h-0 grid-cols-[minmax(260px,1fr)_minmax(360px,2fr)] gap-6 pt-2">
          <div className="flex min-h-0 flex-col space-y-4">
            <div className="space-y-3 overflow-y-auto pr-1 flex-1 min-h-0">
              <div className="grid grid-cols-1 gap-2">
                {paginatedCards.map(card => {
                  const isSelected = activeProvider === card.id;
                  return (
                    <button
                      key={card.id}
                      type="button"
                      onClick={() => onSelectProvider(card.id)}
                      className={`flex items-center gap-3 rounded-lg border-2 p-3 text-left transition w-full relative ${
                        isSelected
                          ? 'border-cyan-400 bg-cyan-400/10 shadow-[0_0_15px_rgba(34,211,238,0.25)]'
                          : 'border-blue-400/30 bg-slate-900/40 hover:border-blue-300/60'
                      }`}
                    >
                      <img
                        src={card.image}
                        alt={card.name}
                        className="h-10 w-10 rounded-xl bg-white/90 object-contain p-1.5"
                      />
                      <div className="flex-1">
                        <div className="text-sm font-semibold text-blue-100">{card.name}</div>
                        <div className="text-xs text-blue-200/70">{card.description}</div>
                      </div>
                      {isSelected && (
                        <div className="absolute top-2 right-2 flex items-center justify-center w-5 h-5 rounded-full border border-cyan-400 bg-cyan-400/10 text-cyan-100">
                          <Check className="h-3 w-3" />
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
              {totalPages > 1 && (
                <div className="flex items-center justify-center gap-2 text-xs text-blue-200/70">
                  {Array.from({ length: totalPages }).map((_, index) => (
                    <button
                      key={`provider-page-${index}`}
                      type="button"
                      onClick={() => setCurrentPage(index)}
                      className={`h-2 w-6 rounded-full ${
                        currentPage === index ? 'bg-cyan-400' : 'bg-blue-500/30'
                      }`}
                      aria-label={t('dialogs.providerSetup.goToPage', { index: index + 1 })}
                    />
                  ))}
                </div>
              )}
              {activeProvider && (
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-blue-100 block">Model name</label>
                  <select
                    value={selectedModel}
                    onChange={e => onModelChange(e.target.value)}
                    className="w-full rounded-md border border-blue-400/30 bg-slate-800/60 px-2 py-1.5 text-xs text-blue-100 focus:border-cyan-400 focus:outline-none focus:ring-2 focus:ring-cyan-400/50"
                  >
                    <option
                      value={DEFAULT_MODEL_SELECTION}
                    >{`Use default (${defaultModelPlaceholder})`}</option>
                    {modelSuggestions.map(model => (
                      <option key={`${modelListId}-${model}`} value={model}>
                        {model}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-blue-200/60">
                    {isVisionStep
                      ? 'Select an image-capable model.'
                      : 'Leave blank to use the default model.'}
                  </p>
                </div>
              )}
            </div>

            {errorMessage && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100/90">
                {errorMessage}
              </div>
            )}
          </div>

          <div className="flex min-h-0 flex-col overflow-hidden">
            {providerSelection ? (
              <div className="flex flex-1 min-h-0">{terminal}</div>
            ) : (
              <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-blue-400/40 text-xs text-blue-300/70">
                Select a provider to continue.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
