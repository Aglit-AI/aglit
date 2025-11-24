import { Dialog } from '@/components/Dialog';
import { GradientButton } from '@/components/GradientButton';
import {
  InteractiveTerminal,
  type TerminalStreamStatus,
} from '@/components/terminal/InteractiveTerminal';
import api from '@/hooks/api';
import { useToastStore } from '@/hooks/useToast';
import { getAssetPath } from '@/utils/assets';
import { usePerformanceMonitor } from '@/utils/performanceMonitor';
import { ProviderSetupStatus } from '@/utils/setupChecks';
import { useWhyDidYouUpdate } from '@/utils/useWhyDidYouUpdate';

import { ReactNode, useCallback, useEffect, useMemo, useState } from 'react';

import { Provider } from '@aglit-ai/types';
import { ArrowRight, Check, Loader2, ShieldAlert } from 'lucide-react';

import { useProviderSetup } from './useProviderSetup';

interface ProviderSetupDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

export function ProviderSetupDialog({ isOpen, onClose }: ProviderSetupDialogProps) {
  usePerformanceMonitor('ProviderSetupDialog');
  useWhyDidYouUpdate('ProviderSetupDialog', { isOpen });
  const {
    status: providerStatus,
    providerSelection,
    providerModelInput,
    setProviderSelection,
    setProviderModelInput,
    setUserModifiedProvider,
    setUserModifiedModel,
    isSaving,
    error: providerStepError,
    setError: setProviderStepError,
    refresh,
    save,
  } = useProviderSetup();
  const [isRefreshing, setIsRefreshing] = useState(false);
  const { addToast } = useToastStore();

  useEffect(() => {
    if (!isOpen) {
      setProviderStepError(null);
      return;
    }

    setIsRefreshing(true);
    refresh()
      .catch(() => {
        /* handled */
      })
      .finally(() => setIsRefreshing(false));
  }, [isOpen, refresh, setProviderStepError]);

  const providerComplete = Boolean(
    providerStatus?.providerConfigured && providerStatus?.providerAuthenticated
  );

  const handleProviderSelection = (provider: Provider) => {
    const providerChanged = providerSelection !== provider;
    if (providerChanged) {
      setProviderModelInput('');
    }
    setUserModifiedProvider(true);
    setProviderSelection(provider);
    setProviderStepError(null);
  };

  const handleProviderModelChange = (value: string) => {
    setProviderModelInput(value);
    setUserModifiedModel(true);
    setProviderStepError(null);
  };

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

  const handleProviderTerminalStatus = useCallback(
    (status: TerminalStreamStatus) => {
      if (status === 'ended') {
        setTimeout(() => void refresh(), 0);
      }
    },
    [refresh]
  );

  const providerLabel = useMemo(() => {
    if (providerSelection === 'claude') return 'Claude';
    if (providerSelection === 'codex') return 'OpenAI';
    if (providerSelection === 'gemini') return 'Google';
    if (providerSelection === 'qwen') return 'Qwen';
    return providerSelection ?? 'the selected provider';
  }, [providerSelection]);

  const providerTerminalElement =
    providerSelection && providerStatus?.provider ? (
      <InteractiveTerminal
        key={`provider-${providerSelection}`}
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
        showControls={false}
        showWrapper={false}
      />
    ) : null;

  const handleClose = () => {
    setProviderStepError(null);
    onClose();
  };

  const handleSave = async () => {
    const updated = await save();
    if (updated?.provider) {
      const modelLabel = updated.model ? ` and model “${updated.model}”` : '';
      addToast(`Provider set to ${providerLabel}${modelLabel}`, 'success');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent<ProviderSetupStatus>('aglit-provider-setup-updated', {
            detail: updated,
          })
        );
      }
    }
    onClose();
  };

  return (
    <Dialog isOpen={isOpen} onClose={handleClose} maxWidth="4xl">
      <div className="flex flex-col h-[80vh] max-h-[80vh] gap-5">
        <div className="flex flex-col flex-grow rounded-lg border border-blue-400/20 bg-slate-950/60 p-4 min-h-0">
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

        <div className="flex items-center justify-between text-xs text-blue-200/70">
          <span>
            {providerComplete
              ? 'Provider authentication complete.'
              : 'Select your provider and authenticate via the CLI.'}
          </span>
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

  const [currentPage, setCurrentPage] = useState(0);

  const getAvailableModels = (provider: Provider): string[] => {
    switch (provider) {
      case 'claude':
        return [
          '',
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
          '',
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
          '',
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
        return ['', 'qwen-max', 'qwen-plus', 'qwen-turbo', 'qwen-7b', 'qwen-14b', 'qwen-72b'];
      default:
        return [''];
    }
  };

  type ProviderCostTier = 'free' | 'paid';
  const providerCostBadgeClasses: Record<ProviderCostTier, string> = {
    free: 'border-emerald-400/40 bg-emerald-400/10 text-emerald-200',
    paid: 'border-blue-400/40 bg-blue-400/10 text-blue-100',
  };
  const allProviderCards: Array<{
    id: Provider;
    name: string;
    description: string;
    image: string;
    costTier: ProviderCostTier;
  }> = [
    {
      id: 'claude',
      name: 'Claude (Anthropic)',
      description: 'Requires a subscription.',
      image: getAssetPath('anthropic.png'),
      costTier: 'paid',
    },
    {
      id: 'codex',
      name: 'GPT (OpenAI)',
      description: 'Requires a subscription.',
      image: getAssetPath('chat-gpt.png'),
      costTier: 'paid',
    },
    {
      id: 'gemini',
      name: 'Gemini (Google)',
      description: 'Free to use with quotas.',
      image: getAssetPath('google.png'),
      costTier: 'free',
    },
    {
      id: 'qwen',
      name: 'Qwen (Alibaba)',
      description: 'Free to use.',
      image: getAssetPath('qwen.png'),
      costTier: 'free',
    },
  ];

  const providersPerPage = 6;
  const totalPages = Math.ceil(allProviderCards.length / providersPerPage);
  const paginatedCards = allProviderCards.slice(
    currentPage * providersPerPage,
    (currentPage + 1) * providersPerPage
  );

  const activeProvider = providerSelection ?? status?.provider ?? null;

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
                      className="h-10 w-10 rounded-lg border border-white/20 bg-white/90 object-contain p-1"
                    />
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <div className="text-sm font-semibold text-blue-100">{card.name}</div>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide ${
                            providerCostBadgeClasses[card.costTier]
                          }`}
                        >
                          {card.costTier === 'free' ? 'Free' : 'Paid'}
                        </span>
                      </div>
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
                    aria-label={`Go to provider page ${index + 1}`}
                  />
                ))}
              </div>
            )}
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

        <div className="flex min-h-0 flex-col overflow-hidden">
          {providerSelection ? (
            <div className="flex flex-1 min-h-0">{terminal}</div>
          ) : (
            <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-blue-400/40 text-xs text-blue-300/70">
              Select a provider to launch the CLI authentication.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
