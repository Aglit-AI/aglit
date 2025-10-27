import { useEffect, useState } from 'react';

import { Dialog } from '@/components/Dialog';
import { GradientButton } from '@/components/GradientButton';
import { Step, Stepper, StepStatus } from '@/components/Stepper';
import { TerminalStreamView } from '@/components/session-viewer/live-stream/TerminalStreamView';
import { useTerminalStream } from '@/components/session-viewer/live-stream/useTerminalStream';
import api from '@/hooks/api';
import { CanonicalProvider } from '@/utils/provider';
import {
  DependencyItemStatus,
  DependencySetupStatus,
  ProviderSetupStatus,
  SetupStepKey,
  determineInitialSetupStep,
  fetchDependencySetupStatus,
  fetchProviderSetupStatus,
} from '@/utils/setupChecks';

import {
  ArrowRight,
  Check,
  Loader2,
  RefreshCcw,
  ShieldAlert,
  Terminal,
  UserCog,
} from 'lucide-react';

const STEPS: Step[] = [
  { key: 'provider', label: 'AI Provider', description: 'Select & authenticate' },
  { key: 'dependencies', label: 'Dependencies', description: 'Install tooling' },
  { key: 'complete', label: 'Finish', description: 'Review & continue' },
];

interface SetupStepperDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

export function SetupStepperDialog({ isOpen, onClose }: SetupStepperDialogProps) {
  const [providerStatus, setProviderStatus] = useState<ProviderSetupStatus | null>(null);
  const [dependencyStatus, setDependencyStatus] = useState<DependencySetupStatus | null>(null);
  const [currentStep, setCurrentStep] = useState<SetupStepKey>('provider');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [providerTerminal, setProviderTerminal] = useState<TerminalSessionRef | null>(null);
  const [dependencyTerminal, setDependencyTerminal] = useState<TerminalSessionRef | null>(null);
  const [providerSelection, setProviderSelection] = useState<CanonicalProvider | null>(null);
  const [isSavingProvider, setIsSavingProvider] = useState(false);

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
      const nextStep = determineInitialSetupStep(provider, dependencies);
      setCurrentStep(nextStep);
    } catch (error) {
      console.error('[Setup] Failed to refresh setup state:', error);
    } finally {
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      void refreshAll();
    } else {
      setProviderTerminal(null);
      setDependencyTerminal(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const nextStep = determineInitialSetupStep(providerStatus, dependencyStatus);
    if (nextStep !== currentStep) {
      setCurrentStep(nextStep);
    }
  }, [providerStatus, dependencyStatus, currentStep, isOpen]);

  const providerComplete =
    providerStatus?.providerConfigured && providerStatus.providerAuthenticated;
  const dependenciesComplete = Boolean(dependencyStatus?.summary?.allRequiredInstalled);

  const stepStatuses: Record<string, StepStatus> = {
    provider: providerComplete ? 'completed' : currentStep === 'provider' ? 'current' : 'upcoming',
    dependencies: dependenciesComplete
      ? 'completed'
      : currentStep === 'dependencies'
      ? 'current'
      : providerComplete
      ? 'upcoming'
      : 'upcoming',
    complete: providerComplete && dependenciesComplete ? 'current' : 'upcoming',
  };

  const handleProviderSelection = (provider: CanonicalProvider) => {
    setProviderSelection(provider);
  };

  const handleSaveProvider = async () => {
    if (!providerSelection) {
      return;
    }
    setIsSavingProvider(true);
    try {
      await api.call({
        method: 'PUT',
        path: '/system/user-settings',
        body: { llmProvider: providerSelection },
      });
      await refreshProviderStatus();
    } catch (error) {
      console.error('[Setup] Failed to save provider selection:', error);
    } finally {
      setIsSavingProvider(false);
    }
  };

  const refreshProviderStatus = async () => {
    try {
      const next = await fetchProviderSetupStatus();
      setProviderStatus(next);
      const detected = next.provider ?? providerSelection;
      if (detected && detected !== providerSelection) {
        setProviderSelection(detected);
      }
      return next;
    } catch (error) {
      console.error('[Setup] Failed to refresh provider status:', error);
      return providerStatus;
    }
  };

  const refreshDependencyStatus = async () => {
    try {
      const next = await fetchDependencySetupStatus();
      setDependencyStatus(next);
      return next;
    } catch (error) {
      console.error('[Setup] Failed to refresh dependency status:', error);
      return dependencyStatus;
    }
  };

  const handleLaunchProviderTerminal = async () => {
    if (!providerSelection) {
      return;
    }
    try {
      const response = await api.call<{
        success: boolean;
        data?: { sessionId: string; streamId: string; command: string };
      }>({
        method: 'POST',
        path: '/setup/providers/:providerId/login-terminal',
        params: { providerId: providerSelection },
      });

      if (response?.success && response.data) {
        setProviderTerminal({
          sessionId: response.data.sessionId,
          streamId: response.data.streamId,
        });
      }
    } catch (error) {
      console.error('[Setup] Failed to start provider login terminal:', error);
    }
  };

  const handleRunDependencyScript = async () => {
    try {
      const response = await api.call<{
        success: boolean;
        data?: { sessionId: string; streamId: string; scriptPath: string };
      }>({
        method: 'POST',
        path: '/setup/dependencies/bootstrap',
      });

      if (response?.success && response.data) {
        setDependencyTerminal({
          sessionId: response.data.sessionId,
          streamId: response.data.streamId,
        });
      }
    } catch (error) {
      console.error('[Setup] Failed to start dependency bootstrap:', error);
    }
  };

  const handleClose = () => {
    if (providerComplete && dependenciesComplete) {
      onClose();
    }
  };

  const nextStep = currentStep === 'provider' ? 'dependencies' : 'complete';

  const handleContinue = async () => {
    if (currentStep === 'provider') {
      await refreshProviderStatus();
      const latest = await refreshDependencyStatus();
      if (latest?.summary.allRequiredInstalled) {
        setCurrentStep('complete');
      } else {
        setCurrentStep('dependencies');
      }
    } else if (currentStep === 'dependencies') {
      await refreshDependencyStatus();
      setCurrentStep('complete');
    } else {
      handleClose();
    }
  };

  const primaryCtaLabel =
    currentStep === 'complete'
      ? 'Finish Setup'
      : currentStep === 'dependencies'
      ? 'Continue'
      : providerComplete
      ? 'Continue'
      : 'Check Status';

  useEffect(() => {
    if (!providerSelection && providerStatus?.provider) {
      setProviderSelection(providerStatus.provider);
    }
  }, [providerSelection, providerStatus]);

  const disableContinue =
    (currentStep === 'provider' && !providerComplete) ||
    (currentStep === 'dependencies' && !dependenciesComplete);

  return (
    <Dialog
      isOpen={isOpen}
      onClose={() => {
        if (providerComplete && dependenciesComplete) {
          onClose();
        }
      }}
      maxWidth="5xl"
      title="Finish setting up Aglit AI"
    >
      <div className="flex flex-col gap-6">
        <div className="flex items-center justify-between">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold text-blue-100">Welcome!</h2>
            <p className="text-sm text-blue-100/70">
              Let&apos;s complete a few quick steps so the desktop agent can run smoothly on this
              computer.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void refreshAll()}
            className="flex items-center gap-2 rounded-md border border-blue-500/40 bg-slate-900/40 px-3 py-1.5 text-xs text-blue-100/80 transition hover:border-blue-400/80"
          >
            <RefreshCcw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>

        <Stepper
          steps={STEPS}
          currentStepKey={currentStep}
          stepStatuses={stepStatuses}
          className="w-full"
        />

        <div className="rounded-lg border border-blue-400/20 bg-slate-950/60 p-4">
          {currentStep === 'provider' && (
            <ProviderStep
              status={providerStatus}
              providerSelection={providerSelection}
              onSelectProvider={handleProviderSelection}
              onSaveProvider={handleSaveProvider}
              saving={isSavingProvider}
              sessionRef={providerTerminal}
              onLaunchTerminal={handleLaunchProviderTerminal}
              onRefresh={refreshProviderStatus}
            />
          )}

          {currentStep === 'dependencies' && (
            <DependencyStep
              status={dependencyStatus}
              sessionRef={dependencyTerminal}
              onRunInstaller={handleRunDependencyScript}
              onRefresh={refreshDependencyStatus}
            />
          )}

          {currentStep === 'complete' && (
            <CompletionStep
              providerComplete={providerComplete}
              dependenciesComplete={dependenciesComplete}
            />
          )}
        </div>

        <div className="flex items-center justify-between">
          <div className="text-xs text-blue-200/60">
          {disableContinue
            ? 'Complete the current step to continue.'
            : 'You can revisit these steps later from Settings → Dependencies.'}
          </div>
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

interface TerminalSessionRef {
  sessionId: string;
  streamId: string;
}

interface ProviderStepProps {
  status: ProviderSetupStatus | null;
  providerSelection: CanonicalProvider | null;
  onSelectProvider: (provider: CanonicalProvider) => void;
  onSaveProvider: () => void;
  saving: boolean;
  sessionRef: TerminalSessionRef | null;
  onLaunchTerminal: () => Promise<void>;
  onRefresh: () => Promise<ProviderSetupStatus | null>;
}

function ProviderStep({
  status,
  providerSelection,
  onSelectProvider,
  onSaveProvider,
  saving,
  sessionRef,
  onLaunchTerminal,
  onRefresh,
}: ProviderStepProps) {
  const providerComplete = status?.providerConfigured && status.providerAuthenticated;

  const providerCards: Array<{
    id: CanonicalProvider;
    name: string;
    description: string;
    image: string;
  }> = [
    {
      id: 'claude',
      name: 'Claude (Anthropic)',
      description: 'Fast and capable assistant with tool support.',
      image: 'anthropic.png',
    },
    {
      id: 'codex',
      name: 'GPT (OpenAI)',
      description: 'Versatile reasoning and coding assistant.',
      image: 'chat-gpt.png',
    },
  ];

  const activeProvider = providerSelection ?? status?.provider ?? null;

  return (
    <div className="space-y-4">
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

      <div className="grid gap-3 md:grid-cols-2">
        {providerCards.map(card => {
          const isSelected = activeProvider === card.id;
          return (
            <button
              key={card.id}
              type="button"
              onClick={() => onSelectProvider(card.id)}
              className={`flex h-full flex-col gap-3 rounded-lg border-2 p-4 text-left transition ${
                isSelected
                  ? 'border-cyan-400 bg-cyan-400/10 shadow-[0_0_15px_rgba(34,211,238,0.25)]'
                  : 'border-blue-400/30 bg-slate-900/40 hover:border-blue-300/60'
              }`}
            >
              <div className="flex items-center gap-3">
                <img
                  src={`/${card.image}`}
                  alt={card.name}
                  className="h-10 w-10 rounded-lg border border-white/20 bg-white/90 object-contain p-1"
                />
                <div>
                  <div className="text-sm font-semibold text-blue-100">{card.name}</div>
                  <div className="text-xs text-blue-200/70">{card.description}</div>
                </div>
              </div>
              {isSelected && (
                <div className="flex items-center gap-2 rounded-md border border-cyan-400/40 bg-cyan-400/10 px-3 py-1 text-xs text-cyan-100">
                  <Check className="h-3 w-3" />
                  Selected
                </div>
              )}
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-blue-500/30 bg-slate-900/50 p-3 text-xs text-blue-100/80">
        <div className="flex items-center gap-2">
          <UserCog className="h-4 w-4 text-blue-200/80" />
          <span>
            CLI login status:{' '}
            <strong className="text-blue-100">
              {status?.provider
                ? status.provider === 'claude'
                  ? status.cliStatus.claudeCodeLoggedIn
                    ? 'Claude Code linked'
                    : 'Claude Code login required'
                  : status.cliStatus.codexLoggedIn
                  ? 'OpenAI CLI linked'
                  : 'OpenAI CLI login required'
                : 'Provider not selected'}
            </strong>
          </span>
        </div>
        <button
          type="button"
          onClick={() => void onRefresh()}
          className="flex items-center gap-2 rounded-md border border-blue-500/30 px-2 py-1 text-[11px] text-blue-200/70 transition hover:border-blue-400/60 hover:text-blue-100"
        >
          <RefreshCcw className="h-3 w-3" />
          Refresh status
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <GradientButton
          onClick={onSaveProvider}
          disabled={!providerSelection || saving}
          variant="primary"
          className="px-4 py-2 text-xs"
        >
          {saving ? (
            <span className="flex items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Saving...
            </span>
          ) : (
            'Save provider'
          )}
        </GradientButton>
        <button
          type="button"
          onClick={() => void onLaunchTerminal()}
          disabled={!providerSelection}
          className="flex items-center gap-2 rounded-md border border-purple-400/40 bg-purple-500/10 px-3 py-2 text-xs text-purple-100 transition hover:border-purple-300"
        >
          <Terminal className="h-3.5 w-3.5" />
          {providerSelection ? `Open ${providerSelection === 'claude' ? 'Claude' : 'OpenAI'} login terminal` : 'Select provider first'}
        </button>
      </div>

      {sessionRef ? (
        <InteractiveTerminalCard title="Provider Login Terminal" sessionRef={sessionRef} />
      ) : (
        <p className="rounded-md border border-blue-500/20 bg-slate-900/40 p-3 text-xs text-blue-200/70">
          The terminal output will appear here once you start the login helper.
        </p>
      )}
    </div>
  );
}

interface DependencyStepProps {
  status: DependencySetupStatus | null;
  sessionRef: TerminalSessionRef | null;
  onRunInstaller: () => Promise<void>;
  onRefresh: () => Promise<DependencySetupStatus | null>;
}

function DependencyStep({ status, sessionRef, onRunInstaller, onRefresh }: DependencyStepProps) {
  const requiredDependencies = status?.dependencies.filter(dep => dep.required) ?? [];
  const optionalDependencies = status?.dependencies.filter(dep => !dep.required) ?? [];
  const allDependencies = status?.dependencies ?? [];

  return (
    <div className="space-y-4">
      <header className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-blue-100">Install supporting tools</h3>
          <p className="text-xs text-blue-200/70">
            These tools enable streaming, browser control, and network tunneling. We install what&apos;s missing.
          </p>
        </div>
        <DependencySummary summary={status?.summary} />
      </header>

      <div className="rounded-lg border border-blue-400/20 bg-slate-900/50">
        <DependencyTable
          title="Required"
          items={requiredDependencies}
          highlightRequired
        />
        {optionalDependencies.length > 0 && (
          <DependencyTable title="Recommended" items={optionalDependencies} />
        )}
        {allDependencies.length === 0 && (
          <div className="px-4 py-3 text-xs text-blue-200/70">No dependency data available.</div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <GradientButton
          onClick={onRunInstaller}
          variant="primary"
          className="px-4 py-2 text-xs"
        >
          Run installer
        </GradientButton>
        <button
          type="button"
          onClick={() => void onRefresh()}
          className="flex items-center gap-2 rounded-md border border-blue-500/30 px-3 py-2 text-xs text-blue-200/70 transition hover:border-blue-300/60 hover:text-blue-100"
        >
          <RefreshCcw className="h-3.5 w-3.5" />
          Re-check
        </button>
      </div>

      {sessionRef ? (
        <InteractiveTerminalCard title="Dependency Installer Terminal" sessionRef={sessionRef} />
      ) : (
        <p className="rounded-md border border-blue-500/20 bg-slate-900/40 p-3 text-xs text-blue-200/70">
          Run the installer to see real-time progress here. You can keep this terminal open to rerun commands manually.
        </p>
      )}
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
  if (items.length === 0) {
    return null;
  }

  return (
    <div className="border-b border-blue-400/10 last:border-0">
      <div className="flex items-center justify-between px-4 py-2 text-xs uppercase tracking-wide text-blue-200/50">
        <span>{title}</span>
        <span>{items.filter(item => item.isInstalled).length} / {items.length} installed</span>
      </div>
      <div className="space-y-2 px-4 pb-3">
        {items.map(item => (
          <div
            key={item.id}
            className={`flex items-start justify-between gap-3 rounded-md border px-3 py-2 text-xs transition ${
              item.isInstalled
                ? 'border-emerald-400/40 bg-emerald-500/10 text-emerald-100/90'
                : highlightRequired
                ? 'border-amber-400/30 bg-amber-500/10 text-amber-100/90'
                : 'border-blue-500/30 bg-slate-900/40 text-blue-200/80'
            }`}
          >
            <div>
              <div className="font-medium">{item.name}</div>
              <div className="text-[11px] text-blue-100/70">{item.description}</div>
            </div>
            <div className="whitespace-nowrap text-[11px]">
              {item.isInstalled ? 'Installed' : 'Missing'}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function DependencySummary({
  summary,
}: {
  summary: DependencySetupStatus['summary'] | undefined;
}) {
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

function InteractiveTerminalCard({
  title,
  sessionRef,
}: {
  title: string;
  sessionRef: TerminalSessionRef;
}) {
  const { content, sendInput, resize } = useTerminalStream({
    sessionId: sessionRef.sessionId,
    streamId: sessionRef.streamId,
    terminalSessionId: sessionRef.sessionId,
    title,
  });

  return (
    <div className="rounded-lg border border-blue-500/30 bg-slate-950/60">
      <div className="border-b border-blue-500/20 px-3 py-2 text-xs font-medium text-blue-100/80">
        {title}
      </div>
      <div className="h-60">
        <TerminalStreamView
          content={content}
          interactive
          onInput={sendInput}
          onResize={resize}
          showHeader={false}
          className="h-full w-full"
        />
      </div>
    </div>
  );
}
