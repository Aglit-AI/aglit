import { Dialog } from '@/components/Dialog';
import { GradientButton } from '@/components/GradientButton';
import {
  InteractiveTerminal,
  type TerminalStreamStatus,
} from '@/components/terminal/InteractiveTerminal';
import api from '@/hooks/api';
import {
  DependencyItemStatus,
  DependencySetupStatus,
  fetchDependencySetupStatus,
} from '@/utils/setupChecks';
import { useWhyDidYouUpdate } from '@/utils/useWhyDidYouUpdate';

import { ReactNode, useCallback, useEffect, useMemo, useState } from 'react';

import { Loader2 } from 'lucide-react';

interface DependencySetupDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onComplete?: () => void;
}

export function DependencySetupDialog({ isOpen, onClose, onComplete }: DependencySetupDialogProps) {
  useWhyDidYouUpdate('DependencySetupDialog', { isOpen });

  const [status, setStatus] = useState<DependencySetupStatus | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isFinishing, setIsFinishing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [terminalKey, setTerminalKey] = useState(0);

  const refreshDependencyStatus = useCallback(async () => {
    try {
      setErrorMessage(null);
      const next = await fetchDependencySetupStatus();
      setStatus(next);
      return next;
    } catch (error) {
      console.error('[Setup] Failed to refresh dependency status:', error);
      return status;
    }
  }, [status]);

  useEffect(() => {
    if (!isOpen) {
      setStatus(null);
      setErrorMessage(null);
      setTerminalKey(0);
      return;
    }

    setIsRefreshing(true);
    refreshDependencyStatus()
      .catch(() => {
        /* handled */
      })
      .finally(() => setIsRefreshing(false));
  }, [isOpen, refreshDependencyStatus]);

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

    setErrorMessage(null);
    void refreshDependencyStatus();

    return {
      sessionId: response.data.sessionId,
      streamId: response.data.streamId,
      terminalSessionId: response.data.terminalId ?? response.data.sessionId,
      agentId: null,
    };
  }, [refreshDependencyStatus]);

  const handleDependencyTerminalStatus = useCallback(
    (terminalStatus: TerminalStreamStatus) => {
      if (terminalStatus === 'ended') {
        setTimeout(() => void refreshDependencyStatus(), 0);
      }
    },
    [refreshDependencyStatus]
  );

  const handleFinish = async () => {
    setIsFinishing(true);
    setErrorMessage(null);
    try {
      const next = await refreshDependencyStatus();
      const allInstalled = Boolean(next?.summary?.allRequiredInstalled);
      if (allInstalled) {
        setErrorMessage(null);
        onComplete?.();
        onClose();
        return;
      }
      setErrorMessage('Complete the installer in the terminal before finishing.');
    } finally {
      setIsFinishing(false);
    }
  };

  const requiredDependencies = status?.dependencies.filter(dep => dep.required) ?? [];
  const optionalDependencies = status?.dependencies.filter(dep => !dep.required) ?? [];

  const dependencyCards = useMemo(() => {
    const toCard = (item: DependencyItemStatus) => ({
      ...item,
      badge: item.isInstalled ? 'Installed' : 'Missing',
    });
    return {
      required: requiredDependencies.map(toCard),
      optional: optionalDependencies.map(toCard),
    };
  }, [requiredDependencies, optionalDependencies]);

  const terminalElement = (
    <div className="flex flex-col gap-3">
      <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100/90">
        Complete the interactive terminal session below. Some installers may prompt for your
        password.
      </div>
      <InteractiveTerminal
        key={`dependency-terminal-${terminalKey}`}
        title="Dependency Installer"
        autoLaunch={isOpen}
        launchTerminal={launchDependencyTerminal}
        metadata={{ privacyMode: 'private' }}
        inline
        onStatusChange={handleDependencyTerminalStatus}
        onLaunchError={error => setErrorMessage(error.message)}
        showControls={false}
        showWrapper={false}
      />
    </div>
  );

  const summary = status?.summary;
  const requiredRemaining = (summary?.required ?? 0) - (summary?.requiredInstalled ?? 0);
  const allInstalled = Boolean(summary?.allRequiredInstalled);

  return (
    <Dialog isOpen={isOpen} onClose={onClose} maxWidth="4xl">
      <div className="flex flex-col h-[80vh] max-h-[80vh] gap-5">
        <div className="flex flex-col flex-grow rounded-lg border border-blue-400/20 bg-slate-950/60 p-4 min-h-0">
          <header className="flex items-center justify-between gap-3 shrink-0">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-blue-100">Install dependencies</h3>
              <p className="text-xs text-blue-200/70">
                These binaries power captures, browser automation, and trusted tunnels. Install them
                once and we&#39;ll keep using the same toolchain for every agent.
              </p>
            </div>
          </header>

          <div className="grid flex-1 min-h-0 grid-cols-[minmax(280px,1fr)_minmax(360px,2fr)] gap-6 py-4">
            <DependencyGrid
              required={dependencyCards.required}
              optional={dependencyCards.optional}
              isLoading={!status}
            />
            <div className="flex min-h-0 flex-col space-y-3 overflow-hidden">
              {terminalElement}
              {errorMessage && (
                <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100/90">
                  {errorMessage}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between text-xs text-blue-200/70">
          <span>
            {allInstalled
              ? 'All required dependencies are installed.'
              : `${requiredRemaining} required dependency${
                  requiredRemaining === 1 ? '' : 'ies'
                } remaining.`}
          </span>
          <GradientButton
            onClick={() => void handleFinish()}
            className="px-6 py-2 text-sm"
            variant="primary-light"
            disabled={isFinishing}
          >
            {isFinishing ? (
              <span className="flex items-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin" />
                Checking…
              </span>
            ) : (
              'Finish'
            )}
          </GradientButton>
        </div>
      </div>
    </Dialog>
  );
}

function DependencyGrid({
  required,
  optional,
  isLoading,
}: {
  required: DependencyItemStatus[];
  optional: DependencyItemStatus[];
  isLoading: boolean;
}) {
  if (isLoading) {
    return (
      <div className="flex flex-1 items-center justify-center rounded-lg border border-blue-400/20 bg-slate-900/50">
        <div className="flex items-center gap-2 text-xs text-blue-200/70">
          <Loader2 className="h-4 w-4 animate-spin text-blue-200/60" />
          Checking status…
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 overflow-y-auto pr-1">
      <DependencySection title="Required" items={required} highlightMissing />
      {optional.length > 0 && <DependencySection title="Recommended" items={optional} />}
    </div>
  );
}

function DependencySection({
  title,
  items,
  highlightMissing = false,
}: {
  title: string;
  items: DependencyItemStatus[];
  highlightMissing?: boolean;
}) {
  if (items.length === 0) {
    return null;
  }

  return (
    <div className="space-y-2">
      <div className="text-xs font-semibold uppercase tracking-wide text-blue-200/60">{title}</div>
      <div className="grid gap-2">
        {items.map(item => (
          <div
            key={item.id}
            className={`rounded-lg border p-3 text-xs transition ${
              item.isInstalled
                ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-100'
                : highlightMissing
                  ? 'border-amber-400/40 bg-amber-500/10 text-amber-100'
                  : 'border-blue-500/30 bg-slate-900/50 text-blue-100/80'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold">{item.name}</span>
              <span className="text-[11px] uppercase">
                {item.isInstalled ? 'Installed' : 'Missing'}
              </span>
            </div>
            <p className="mt-1 text-[11px] text-blue-100/70">{item.description}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
