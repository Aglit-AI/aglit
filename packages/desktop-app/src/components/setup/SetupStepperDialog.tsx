import { Dialog } from '@/components/Dialog';
import { GradientButton } from '@/components/GradientButton';
import { Step, StepStatus, Stepper } from '@/components/Stepper';
import {
  InteractiveTerminal,
  type TerminalStreamStatus,
} from '@/components/terminal/InteractiveTerminal';
import api from '@/hooks/api';
import { getAssetPath } from '@/utils/assets';
import { usePerformanceMonitor } from '@/utils/performanceMonitor';
import {
  DependencyItemStatus,
  DependencySetupStatus,
  ProviderSetupStatus,
  SetupStepKey,
  fetchDependencySetupStatus,
  fetchProviderSetupStatus,
} from '@/utils/setupChecks';
import { useWhyDidYouUpdate } from '@/utils/useWhyDidYouUpdate';

import { ReactNode, useCallback, useEffect, useMemo, useState } from 'react';

import { Provider } from '@aglit-ai/types';
import { ArrowRight, Check, Loader2, RefreshCcw, ShieldAlert } from 'lucide-react';

const BASE_STEPS: Step[] = [
  { key: 'provider', label: 'AI Provider', description: 'Select & authenticate', clickable: true },
  { key: 'dependencies', label: 'Dependencies', description: 'Install tooling', clickable: true },
  { key: 'complete', label: 'Finish', description: 'Review & continue', clickable: true },
];

interface SetupStepperDialogProps {
  isOpen: boolean;
  onClose: () => void;
  initialStepKey?: SetupStepKey;
}

export function SetupStepperDialog({
  isOpen,
  onClose,
  initialStepKey = 'provider',
}: SetupStepperDialogProps) {
  usePerformanceMonitor('SetupStepperDialog');
  useWhyDidYouUpdate('SetupStepperDialog', { isOpen, onClose, initialStepKey });

  const [providerStatus, setProviderStatus] = useState<ProviderSetupStatus | null>(null);
  const [dependencyStatus, setDependencyStatus] = useState<DependencySetupStatus | null>(null);
  const [currentStep, setCurrentStep] = useState<SetupStepKey>(initialStepKey);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [providerSelection, setProviderSelection] = useState<Provider | null>(null);
  const [providerModelInput, setProviderModelInput] = useState<string>('');
  const [providerStepError, setProviderStepError] = useState<string | null>(null);
  const [dependencyStepError, setDependencyStepError] = useState<string | null>(null);

  const emitSetupStatusUpdate = useCallback(
    (
      payload: Partial<{
        providerStatus: ProviderSetupStatus | null;
        dependencyStatus: DependencySetupStatus | null;
      }>
    ) => {
      if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') {
        return;
      }

      const detail: Partial<{
        providerStatus: ProviderSetupStatus | null;
        dependencyStatus: DependencySetupStatus | null;
      }> = {};

      if (Object.prototype.hasOwnProperty.call(payload, 'providerStatus')) {
        detail.providerStatus = payload.providerStatus ?? null;
      }

      if (Object.prototype.hasOwnProperty.call(payload, 'dependencyStatus')) {
        detail.dependencyStatus = payload.dependencyStatus ?? null;
      }

      if (Object.keys(detail).length === 0) {
        return;
      }

      window.dispatchEvent(
        new CustomEvent('aglit:setup-status-updated', {
          detail,
        })
      );
    },
    []
  );

  const refreshAll = async () => {
    setIsRefreshing(true);
    try {
      const [provider, dependencies] = await Promise.all([
        fetchProviderSetupStatus(),
        fetchDependencySetupStatus(),
      ]);
      setProviderStatus(provider);
      setDependencyStatus(dependencies);
      if (!providerSelection && provider.providerConfigured && provider.provider) {
        setProviderSelection(provider.provider);
      }
      const nextModel =
        typeof provider.model === 'string' && provider.model.trim().length > 0
          ? provider.model.trim()
          : '';
      setProviderModelInput(nextModel);
      setProviderStepError(null);
      emitSetupStatusUpdate({ providerStatus: provider, dependencyStatus: dependencies });
    } catch (error) {
      console.error('[Setup] Failed to refresh setup state:', error);
    } finally {
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      // Defer the refresh to not immediately block
      const refreshTimer = setTimeout(() => {
        void refreshAll();
      }, 0);
      setCurrentStep(initialStepKey);

      return () => clearTimeout(refreshTimer);
    } else {
      setProviderStepError(null);
      setDependencyStepError(null);
    }
  }, [isOpen, initialStepKey]);

  useEffect(() => {
    setProviderStepError(null);
  }, [providerSelection]);

  const providerComplete = Boolean(
    providerStatus?.providerConfigured && providerStatus?.providerAuthenticated
  );
  const dependenciesComplete = Boolean(dependencyStatus?.summary?.allRequiredInstalled);

  const steps = useMemo<Step[]>(
    () =>
      BASE_STEPS.map(step => {
        if (step.key === 'dependencies') {
          return {
            ...step,
            clickable: providerComplete || currentStep !== 'provider',
          };
        }
        if (step.key === 'complete') {
          return {
            ...step,
            clickable: providerComplete && dependenciesComplete,
          };
        }
        return { ...step, clickable: true };
      }),
    [currentStep, dependenciesComplete, providerComplete]
  );

  const stepStatuses: Record<string, StepStatus> = {
    provider: currentStep === 'provider' ? 'current' : providerComplete ? 'completed' : 'upcoming',
    dependencies:
      currentStep === 'dependencies' ? 'current' : dependenciesComplete ? 'completed' : 'upcoming',
    complete:
      currentStep === 'complete'
        ? 'current'
        : providerComplete && dependenciesComplete
          ? 'completed'
          : 'upcoming',
  };

  const handleStepClick = (stepKey: string) => {
    const key = stepKey as SetupStepKey;
    if (key === currentStep) {
      return;
    }
    if (key === 'dependencies' && !providerComplete) {
      return;
    }
    if (key === 'complete' && !(providerComplete && dependenciesComplete)) {
      return;
    }
    setCurrentStep(key);
  };

  const handleProviderSelection = (provider: Provider) => {
    const providerChanged = providerSelection !== provider;

    if (providerChanged) {
      setProviderModelInput('');
    }

    setProviderSelection(provider);
    setProviderStepError(null);
    void (async () => {
      try {
        const trimmedModel = providerChanged ? '' : providerModelInput.trim();
        await api.call({
          method: 'PUT',
          path: '/system/user-settings',
          body: {
            llmProvider: provider,
            model: trimmedModel.length > 0 ? trimmedModel : null,
          },
        });

        await refreshProviderStatus();
      } catch (error) {
        console.error('[Setup] Failed to persist provider selection:', error);
        setProviderStepError('Failed to save provider selection. Please try again.');
      }
    })();
  };

  const handleProviderModelChange = (model: string) => {
    setProviderModelInput(model);
    setProviderStepError(null);
  };

  const refreshProviderStatus = useCallback(async () => {
    try {
      setProviderStepError(null);
      const next = await fetchProviderSetupStatus();
      setProviderStatus(next);
      const detected = next.provider ?? providerSelection;
      if (detected && detected !== providerSelection) {
        setProviderSelection(detected);
      }
      const nextModel =
        typeof next.model === 'string' && next.model.trim().length > 0 ? next.model.trim() : '';
      setProviderModelInput(nextModel);
      emitSetupStatusUpdate({ providerStatus: next });
      return next;
    } catch (error) {
      console.error('[Setup] Failed to refresh provider status:', error);
      return providerStatus;
    }
  }, [providerSelection, emitSetupStatusUpdate, providerStatus]);

  const refreshDependencyStatus = useCallback(async () => {
    try {
      setDependencyStepError(null);
      const next = await fetchDependencySetupStatus();
      setDependencyStatus(next);
      emitSetupStatusUpdate({ dependencyStatus: next });
      return next;
    } catch (error) {
      console.error('[Setup] Failed to refresh dependency status:', error);
      return dependencyStatus;
    }
  }, [dependencyStatus, emitSetupStatusUpdate]);

  const launchProviderTerminal = useCallback(async () => {
    const targetProvider = providerSelection;
    if (!targetProvider) {
      throw new Error('Select a provider to open the CLI.');
    }

    const response = await api.call<{
      success: boolean;
      data?: { sessionId: string; streamId: string; terminalId?: string };
      error?: string;
    }>({
      method: 'POST',
      path: '/system/setup/providers/:providerId/login-terminal',
      params: { providerId: targetProvider },
    });

    if (!response?.success || !response.data) {
      throw new Error(response?.error || 'Unable to launch the CLI login. Try again in a moment.');
    }

    setProviderStepError(null);
    return {
      sessionId: response.data.sessionId,
      streamId: response.data.streamId,
      terminalSessionId: response.data.terminalId ?? response.data.sessionId,
      agentId: null,
    };
  }, [providerSelection]);

  const launchDependencyTerminal = useCallback(async () => {
    const response = await api.call<{
      success: boolean;
      data?: { sessionId: string; streamId: string; terminalId?: string; scriptPath: string };
      error?: string;
    }>({
      method: 'POST',
      path: '/system/setup/dependencies/bootstrap',
    });

    if (!response?.success || !response.data) {
      throw new Error(response?.error || 'Failed to launch dependency installer.');
    }

    setDependencyStepError(null);
    void refreshDependencyStatus();

    return {
      sessionId: response.data.sessionId,
      streamId: response.data.streamId,
      terminalSessionId: response.data.terminalId ?? response.data.sessionId,
      agentId: null,
    };
  }, [refreshDependencyStatus]);

  const handleProviderTerminalStatus = useCallback(
    (status: TerminalStreamStatus) => {
      if (status === 'ended') {
        // Defer the refresh to not block the UI
        setTimeout(() => void refreshProviderStatus(), 0);
      }
    },
    [refreshProviderStatus]
  );

  const handleDependencyTerminalStatus = useCallback(
    (status: TerminalStreamStatus) => {
      if (status === 'ended') {
        // Defer the refresh to not block the UI
        setTimeout(() => void refreshDependencyStatus(), 0);
      }
    },
    [refreshDependencyStatus]
  );

  const handleClose = () => {
    setProviderStepError(null);
    onClose();
  };

  const handleContinue = async () => {
    if (currentStep === 'provider') {
      // Save provider selection first before checking completion status
      if (providerSelection) {
        try {
          const trimmedModel = providerModelInput.trim();
          await api.call({
            method: 'PUT',
            path: '/system/user-settings',
            body: {
              llmProvider: providerSelection,
              model: trimmedModel.length > 0 ? trimmedModel : null,
            },
          });
        } catch (error) {
          console.error('[Setup] Failed to persist provider selection:', error);
        }
      }

      // Now refresh and check if everything is configured
      const latestProvider = await refreshProviderStatus();
      const latestComplete = Boolean(
        latestProvider?.providerConfigured && latestProvider?.providerAuthenticated
      );

      if (!latestComplete) {
        setProviderStepError('Finish the provider CLI login before continuing.');
        return;
      }

      setProviderStepError(null);
      await refreshDependencyStatus();
      setCurrentStep('dependencies');
      return;
    }

    if (currentStep === 'dependencies') {
      const latestDependencies = await refreshDependencyStatus();
      const latestComplete = Boolean(latestDependencies?.summary?.allRequiredInstalled);

      if (!latestComplete) {
        setDependencyStepError('Complete the dependency installer before continuing.');
        return;
      }

      setCurrentStep('complete');
      return;
    }

    handleClose();
  };

  const primaryCtaLabel = currentStep === 'complete' ? 'Finish Setup' : 'Next';

  useEffect(() => {
    if (!providerSelection && providerStatus?.provider) {
      setProviderSelection(providerStatus.provider);
    }
  }, [providerSelection, providerStatus]);

  const disableContinue = isRefreshing;

  const providerLabel = useMemo(() => {
    if (providerSelection === 'claude') {
      return 'Claude';
    }
    if (providerSelection === 'codex') {
      return 'OpenAI';
    }
    if (providerSelection === 'gemini') {
      return 'Google';
    }
    if (providerSelection === 'qwen') {
      return 'Qwen';
    }
    return providerSelection ?? 'the selected provider';
  }, [providerSelection]);

  const providerTerminalElement =
    currentStep === 'provider' && providerSelection ? (
      <InteractiveTerminal
        key={`provider-${currentStep}-${providerSelection}`}
        title="Provider Login Terminal"
        autoLaunch={isOpen && Boolean(providerSelection)}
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
        showControls={false} // Hide the outer controls, header, and refresh button
        showWrapper={false} // Remove the outer card wrapper
      />
    ) : null;

  const dependencyTerminalElement = (
    <InteractiveTerminal
      key="dependency-installer"
      title="Dependency Installer Terminal"
      autoLaunch={currentStep === 'dependencies' && isOpen}
      launchTerminal={launchDependencyTerminal}
      metadata={{ privacyMode: 'private' }}
      inline
      onStatusChange={handleDependencyTerminalStatus}
      onLaunchError={error => setDependencyStepError(error.message)}
      showControls={false}
      showWrapper={false}
    />
  );

  return (
    <Dialog isOpen={isOpen} onClose={onClose} maxWidth="4xl">
      <div className="flex flex-col h-[80vh] max-h-[80vh] gap-5">
        <Stepper
          steps={steps}
          currentStepKey={currentStep}
          onStepClick={handleStepClick}
          stepStatuses={stepStatuses}
          className="w-full"
        />

        <div className="flex flex-col flex-grow rounded-lg border border-blue-400/20 bg-slate-950/60 p-4 min-h-0">
          {currentStep === 'provider' && (
            <div className="flex-grow min-h-0">
              <ProviderStep
                status={providerStatus}
                providerSelection={providerSelection}
                selectedModel={providerModelInput}
                onSelectProvider={handleProviderSelection}
                onModelChange={handleProviderModelChange}
                terminal={providerTerminalElement}
                errorMessage={providerStepError}
              />
            </div>
          )}

          {currentStep === 'dependencies' && (
            <div className="flex-grow min-h-0">
              <DependencyStep
                status={dependencyStatus}
                terminal={dependencyTerminalElement}
                onRefresh={refreshDependencyStatus}
                errorMessage={dependencyStepError}
              />
            </div>
          )}

          {currentStep === 'complete' && (
            <div className="flex-grow min-h-0">
              <CompletionStep
                providerComplete={providerComplete}
                dependenciesComplete={dependenciesComplete}
              />
            </div>
          )}
        </div>

        <div className="flex items-center justify-between text-xs text-blue-200/70 mt-4">
          <span>
            {disableContinue
              ? 'Complete the current step before continuing.'
              : 'We will verify the setup before advancing.'}
          </span>
          <GradientButton
            onClick={() => void handleContinue()}
            disabled={disableContinue || isRefreshing}
            className="px-6 py-2 text-sm"
            variant="primary-light"
          >
            {isRefreshing ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <span className="flex items-center gap-2">
                {primaryCtaLabel}
                {!disableContinue && <ArrowRight className="h-4 w-4" />}
              </span>
            )}
          </GradientButton>
        </div>
      </div>
    </Dialog>
  );
}

interface ProviderStepProps {
  status: ProviderSetupStatus | null;
  providerSelection: Provider | null;
  selectedModel: string;
  onSelectProvider: (provider: Provider) => void;
  onModelChange: (model: string) => void;
  terminal: ReactNode;
  errorMessage: string | null;
}

function ProviderStep({
  status,
  providerSelection,
  selectedModel,
  onSelectProvider,
  onModelChange,
  terminal,
  errorMessage,
}: ProviderStepProps) {
  const providerComplete = status?.providerConfigured && status.providerAuthenticated;

  // Track pagination state for the provider grid
  const [currentPage, setCurrentPage] = useState(0);

  // Get available models for a provider
  const getAvailableModels = (provider: Provider): string[] => {
    switch (provider) {
      case 'claude':
        return [
          '', // Default (empty means use CLI default)
          'claude-3-5-sonnet-latest',
          'claude-3-5-sonnet-20241022',
          'claude-3-5-sonnet-20240620',
          'claude-3-opus-latest',
          'claude-3-opus-20240229',
          'claude-3-sonnet-20240229',
          'claude-3-haiku-20240307',
        ];
      case 'codex':
        return [
          '', // Default (empty means use CLI default)
          'gpt-4o',
          'gpt-4o-2024-08-06',
          'gpt-4o-2024-05-13',
          'gpt-4-turbo',
          'gpt-4-turbo-2024-04-09',
          'gpt-4',
          'gpt-3.5-turbo',
        ];
      case 'gemini':
        return [
          '', // Default (empty means use CLI default)
          'gemini-2.0-flash-exp',
          'gemini-1.5-pro-exp-0827',
          'gemini-1.5-pro-002',
          'gemini-1.5-pro-exp-0801',
          'gemini-1.5-pro',
          'gemini-1.5-flash',
          'gemini-1.5-flash-8b',
          'gemini-1.0-pro',
        ];
      case 'qwen':
        return [
          '', // Default (empty means use CLI default)
          'qwen-max',
          'qwen-plus',
          'qwen-turbo',
          'qwen-7b',
          'qwen-14b',
          'qwen-72b',
        ];
      default:
        return ['']; // Default for any other provider
    }
  };

  const allProviderCards: Array<{
    id: Provider;
    name: string;
    description: string;
    image: string;
  }> = [
    {
      id: 'claude',
      name: 'Claude (Anthropic)',
      description: 'Requires a subscription.',
      image: getAssetPath('anthropic.png'),
    },
    {
      id: 'codex',
      name: 'GPT (OpenAI)',
      description: 'Requires a subscription.',
      image: getAssetPath('chat-gpt.png'),
    },
    {
      id: 'gemini',
      name: 'Gemini (Google)',
      description: 'Free to use with quotas.',
      image: getAssetPath('google.png'),
    },
    {
      id: 'qwen',
      name: 'Qwen (Alibaba)',
      description: 'Free to use.',
      image: getAssetPath('qwen.png'),
    },
  ];

  // Paginate providers - 6 per page for 3x2 grid
  const providersPerPage = 6;
  const totalPages = Math.ceil(allProviderCards.length / providersPerPage);
  const paginatedCards = allProviderCards.slice(
    currentPage * providersPerPage,
    (currentPage + 1) * providersPerPage
  );

  const activeProvider = providerSelection ?? status?.provider ?? null;

  // Reset the page if the active provider is not on the current page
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

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <header className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-blue-100">Choose your AI provider</h3>
          <p className="text-xs text-blue-200/70">
            Select the provider you have API access for and finish the CLI login once prompted.
          </p>
        </div>
        {providerComplete ? (
          <span className="flex items-center gap-1 rounded-full border border-emerald-500/50 bg-emerald-500/10 px-3 py-1 text-xs text-emerald-200">
            <Check className="h-3 w-3" />
            Connected
          </span>
        ) : (
          <span className="flex items-center gap-1 rounded-full border border-amber-500/50 bg-amber-500/10 px-3 py-1 text-xs text-amber-200">
            <ShieldAlert className="h-3 w-3" />
            Action required
          </span>
        )}
      </header>

      {/* Two-column layout stays side-by-side even at narrow widths */}
      <div className="grid flex-1 min-h-0 grid-cols-[minmax(260px,1fr)_minmax(360px,2fr)] gap-6 pt-2">
        {/* Left column: Provider selection and model */}
        <div className="flex min-h-0 flex-col space-y-4">
          <div className="space-y-3 overflow-y-auto pr-1 flex-1 min-h-0">
            <div className="grid grid-cols-1 gap-2">
              {allProviderCards.map(card => {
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
                      className="h-10 w-10 rounded-lg border border-white/20 bg-white/90 object-contain p-1"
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
            {activeProvider && (
              <div className="space-y-1">
                <label className="text-xs font-semibold text-blue-100 block">Model name</label>
                <input
                  type="text"
                  value={selectedModel}
                  onChange={e => onModelChange(e.target.value)}
                  placeholder={`e.g., ${getAvailableModels(activeProvider)[1] || 'default'}`}
                  className="w-full rounded-md border border-blue-400/30 bg-slate-800/60 px-2 py-1.5 text-xs text-blue-100 placeholder-blue-200/50 focus:border-cyan-400 focus:outline-none focus:ring-2 focus:ring-cyan-400/50"
                />
                <p className="text-xs text-blue-200/60">Leave blank to use the default model.</p>
              </div>
            )}
          </div>

          {errorMessage && (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100/90">
              {errorMessage}
            </div>
          )}
        </div>

        {/* Right column: Terminal */}
        <div className="flex min-h-0 flex-col overflow-hidden">
          {providerSelection && <div className="flex flex-1 min-h-0">{terminal}</div>}
        </div>
      </div>
    </div>
  );
}

interface DependencyStepProps {
  status: DependencySetupStatus | null;
  terminal: ReactNode;
  onRefresh: () => Promise<DependencySetupStatus | null>;
  errorMessage?: string | null;
}

function DependencyStep({ status, terminal, onRefresh, errorMessage }: DependencyStepProps) {
  const requiredDependencies = status?.dependencies.filter(dep => dep.required) ?? [];
  const optionalDependencies = status?.dependencies.filter(dep => !dep.required) ?? [];
  const allDependencies = status?.dependencies ?? [];

  return (
    <div className="flex h-full min-h-0 flex-col space-y-4">
      <header className="flex items-center justify-between gap-3 shrink-0">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-blue-100">Install dependencies</h3>
          <p className="text-xs text-blue-200/70">
            These binaries power captures, browser automation, and trusted tunnels. Install them
            once and we&apos;ll keep using the same toolchain for every agent.
          </p>
        </div>
        <DependencySummary summary={status?.summary} />
      </header>

      <div className="grid flex-1 min-h-0 grid-cols-[minmax(240px,1fr)_minmax(360px,2fr)] gap-6">
        <div className="flex min-h-0 flex-col space-y-3">
          <div className="space-y-3 rounded-lg border border-blue-400/20 bg-slate-900/50 max-h-[360px] overflow-y-auto pr-2 flex-1 min-h-0">
            <DependencyTable title="Required" items={requiredDependencies} highlightRequired />
            {optionalDependencies.length > 0 && (
              <DependencyTable title="Recommended" items={optionalDependencies} />
            )}
            {allDependencies.length === 0 && (
              <div className="flex items-center gap-2 px-4 py-3 text-xs text-blue-200/70">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-200/60" />
                <span>Checking status…</span>
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => void onRefresh()}
              className="flex items-center gap-2 rounded-md border border-blue-500/30 px-3 py-2 text-xs text-blue-200/70 transition hover:border-blue-300/60 hover:text-blue-100"
            >
              <RefreshCcw className="h-3.5 w-3.5" />
              Re-check
            </button>
            {errorMessage && (
              <span className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-1 text-xs text-amber-100/90">
                {errorMessage}
              </span>
            )}
          </div>
        </div>
        <div className="flex min-h-0 flex-col overflow-hidden">
          <div className="flex flex-1 min-h-0">{terminal}</div>
        </div>
      </div>
    </div>
  );
}

function DependencyTable({
  title,
  items,
  highlightRequired = false,
}: {
  title: string;
  items: DependencyItemStatus[];
  highlightRequired?: boolean;
}) {
  const hasItems = items.length > 0;

  if (!hasItems) {
    return null;
  }

  return (
    <div className="border-b border-blue-400/10 last:border-0">
      <div className="flex items-center justify-between px-4 py-2 text-xs uppercase tracking-wide text-blue-200/50">
        <span>{title}</span>
        <span>
          {items.filter(item => item.isInstalled).length} / {items.length} installed
        </span>
      </div>
      <div className="px-4 pb-3">
        <div className="grid gap-2">
          {items.map(item => (
            <div
              key={item.id}
              className={`flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-xs transition ${
                item.isInstalled
                  ? 'border-emerald-400/40 bg-emerald-500/10 text-emerald-100/90'
                  : highlightRequired
                    ? 'border-amber-400/30 bg-amber-500/10 text-amber-100/90'
                    : 'border-blue-500/30 bg-slate-900/40 text-blue-200/80'
              }`}
            >
              <div className="font-medium">{item.name}</div>
              <div className="whitespace-nowrap text-[11px]">
                {item.isInstalled ? 'Installed' : 'Missing'}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function DependencySummary({ summary }: { summary: DependencySetupStatus['summary'] | undefined }) {
  if (!summary) {
    return (
      <span className="rounded-full border border-blue-400/30 bg-slate-900/40 px-3 py-1 text-xs text-blue-100/70">
        Checking...
      </span>
    );
  }

  const requiredRemaining = summary.required - summary.requiredInstalled;
  const label = summary.allRequiredInstalled
    ? 'All required tools installed'
    : `${requiredRemaining} required missing`;

  return (
    <span
      className={`rounded-full px-3 py-1 text-xs ${
        summary.allRequiredInstalled
          ? 'border border-emerald-400/40 bg-emerald-500/10 text-emerald-100'
          : 'border border-amber-400/40 bg-amber-500/10 text-amber-100'
      }`}
    >
      {label}
    </span>
  );
}

function CompletionStep({
  providerComplete,
  dependenciesComplete,
}: {
  providerComplete: boolean;
  dependenciesComplete: boolean;
}) {
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-emerald-400/30 bg-emerald-500/10 p-4 text-sm text-emerald-100/90">
        <h3 className="mb-1 text-sm font-semibold text-emerald-100">You&apos;re all set!</h3>
        <p className="text-xs text-emerald-100/80">
          The desktop agent now has everything it needs. You can rerun these steps anytime from
          Settings → Dependencies.
        </p>
      </div>
      <ul className="space-y-2 text-xs text-blue-100/80">
        <li className="flex items-center gap-2">
          <Check className="h-4 w-4 text-emerald-300" />
          Provider setup {providerComplete ? 'completed' : 'pending'}
        </li>
        <li className="flex items-center gap-2">
          <Check className="h-4 w-4 text-emerald-300" />
          Dependencies {dependenciesComplete ? 'installed' : 'pending'}
        </li>
        <li className="flex items-center gap-2">
          <Check className="h-4 w-4 text-emerald-300" />
          You can now close this dialog and start a new session.
        </li>
      </ul>
    </div>
  );
}
