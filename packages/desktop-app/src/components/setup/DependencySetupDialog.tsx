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

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { CheckCircle2, Download, Loader2, XCircle } from 'lucide-react';

// Enable debug mode with AGLIT_DEBUG_INSTALLER=1 environment variable
// In dev, you can also add ?debug_installer=1 to the URL
const isDebugMode = () => {
  if (typeof window !== 'undefined') {
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('debug_installer') === '1') return true;
  }
  return false;
};

interface BackgroundInstallStatus {
  installId: string;
  status: 'running' | 'completed' | 'failed';
  startedAt: string;
  completedAt?: string;
  dependencies: {
    id: string;
    name: string;
    status: 'pending' | 'installing' | 'installed' | 'failed' | 'skipped';
    error?: string;
  }[];
  currentDependency?: string;
  error?: string;
}

interface DependencySetupDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onComplete?: () => void;
}

export function DependencySetupDialog({ isOpen, onClose, onComplete }: DependencySetupDialogProps) {
  useWhyDidYouUpdate('DependencySetupDialog', { isOpen });

  const [status, setStatus] = useState<DependencySetupStatus | null>(null);
  const [isInstalling, setIsInstalling] = useState(false);
  const [installStatus, setInstallStatus] = useState<BackgroundInstallStatus | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [terminalKey, setTerminalKey] = useState(0);
  const [debugMode] = useState(isDebugMode);
  const pollIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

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

  // Poll for install status
  const pollInstallStatus = useCallback(
    async (installId: string) => {
      try {
        const response = await api.call<{
          success: boolean;
          data?: BackgroundInstallStatus;
          error?: string;
        }>({
          method: 'GET',
          path: `/system/setup/dependencies/install-status/${installId}`,
        });

        if (response?.success && response.data) {
          setInstallStatus(response.data);

          if (response.data.status === 'completed' || response.data.status === 'failed') {
            // Stop polling
            if (pollIntervalRef.current) {
              clearInterval(pollIntervalRef.current);
              pollIntervalRef.current = null;
            }
            setIsInstalling(false);
            // Refresh the dependency status
            void refreshDependencyStatus();
          }
        }
      } catch (error) {
        console.error('[Setup] Failed to poll install status:', error);
      }
    },
    [refreshDependencyStatus]
  );

  useEffect(() => {
    if (!isOpen) {
      setStatus(null);
      setErrorMessage(null);
      setTerminalKey(0);
      setInstallStatus(null);
      setIsInstalling(false);
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }
      return;
    }

    refreshDependencyStatus().catch(() => {
      /* handled */
    });
  }, [isOpen, refreshDependencyStatus]);

  // Cleanup polling on unmount
  useEffect(() => {
    return () => {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
      }
    };
  }, []);

  const handleInstall = async () => {
    setIsInstalling(true);
    setErrorMessage(null);
    setInstallStatus(null);

    try {
      const response = await api.call<{
        success: boolean;
        data?: {
          installId: string | null;
          message: string;
          alreadyInstalled?: boolean;
          dependencies?: { id: string; name: string }[];
        };
        error?: string;
      }>({
        method: 'POST',
        path: '/system/setup/dependencies/install-all',
      });

      if (!response?.success) {
        throw new Error(response?.error || 'Failed to start installation');
      }

      if (response.data?.alreadyInstalled) {
        setIsInstalling(false);
        void refreshDependencyStatus();
        return;
      }

      const installId = response.data?.installId;
      if (!installId) {
        throw new Error('No install ID returned');
      }

      // Start polling for status
      pollIntervalRef.current = setInterval(() => {
        void pollInstallStatus(installId);
      }, 1000);

      // Initial poll
      void pollInstallStatus(installId);
    } catch (error) {
      setIsInstalling(false);
      setErrorMessage(error instanceof Error ? error.message : 'Installation failed');
    }
  };

  // Debug mode: terminal-based installer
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

  const handleClose = () => {
    // Allow closing even during installation - it runs in background
    onClose();
  };

  const handleDone = async () => {
    const next = await refreshDependencyStatus();
    const allInstalled = Boolean(next?.summary?.allRequiredInstalled);
    if (allInstalled) {
      onComplete?.();
    }
    onClose();
  };

  const requiredDependencies = status?.dependencies.filter(dep => dep.required) ?? [];
  const optionalDependencies = status?.dependencies.filter(dep => !dep.required) ?? [];

  const dependencyCards = useMemo(() => {
    const toCard = (item: DependencyItemStatus) => {
      // Check if this item is being installed
      const installItem = installStatus?.dependencies.find(d => d.id === item.id);
      return {
        ...item,
        installStatus: installItem?.status,
        installError: installItem?.error,
      };
    };
    return {
      required: requiredDependencies.map(toCard),
      optional: optionalDependencies.map(toCard),
    };
  }, [requiredDependencies, optionalDependencies, installStatus]);

  const summary = status?.summary;
  const requiredRemaining = (summary?.required ?? 0) - (summary?.requiredInstalled ?? 0);
  const allInstalled = Boolean(summary?.allRequiredInstalled);

  // Debug mode renders the terminal UI
  if (debugMode) {
    return (
      <Dialog isOpen={isOpen} onClose={onClose} maxWidth="4xl">
        <div className="flex flex-col h-[80vh] max-h-[80vh] gap-5">
          <div className="flex flex-col flex-grow rounded-lg border border-blue-400/20 bg-slate-950/60 p-4 min-h-0">
            <header className="flex items-center justify-between gap-3 shrink-0">
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-blue-100">
                  Install dependencies <span className="text-amber-400">(Debug Mode)</span>
                </h3>
                <p className="text-xs text-blue-200/70">
                  Running in terminal mode for debugging. Remove ?debug_installer=1 from URL for
                  normal mode.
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
                <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100/90">
                  Complete the interactive terminal session below. Some installers may prompt for
                  your password.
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
                : `${requiredRemaining} required dependency${requiredRemaining === 1 ? '' : 'ies'} remaining.`}
            </span>
            <GradientButton
              onClick={() => void handleDone()}
              className="px-6 py-2 text-sm"
              variant="primary-light"
            >
              Done
            </GradientButton>
          </div>
        </div>
      </Dialog>
    );
  }

  // Normal mode: simple install button UI
  return (
    <Dialog isOpen={isOpen} onClose={handleClose} maxWidth="lg">
      <div className="flex flex-col gap-5 p-2">
        <header className="space-y-2">
          <h3 className="text-lg font-semibold text-blue-100">Install Dependencies</h3>
          <p className="text-sm text-blue-200/70">
            These tools power browser automation, screen capture, and speech features. Installation
            runs in the background and won't block you from using the app.
          </p>
        </header>

        <div className="max-h-[40vh] overflow-y-auto">
          <DependencyGrid
            required={dependencyCards.required}
            optional={dependencyCards.optional}
            isLoading={!status}
          />
        </div>

        {errorMessage && (
          <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-100/90">
            {errorMessage}
          </div>
        )}

        {installStatus && installStatus.status === 'running' && (
          <div className="rounded-md border border-blue-500/40 bg-blue-500/10 px-3 py-2 text-xs text-blue-100/90">
            <div className="flex items-center gap-2">
              <Loader2 className="h-3 w-3 animate-spin" />
              Installing... Some components may prompt for your password.
            </div>
          </div>
        )}

        <div className="flex items-center justify-between">
          <span className="text-xs text-blue-200/70">
            {allInstalled
              ? 'All required dependencies are installed.'
              : `${requiredRemaining} required dependency${requiredRemaining === 1 ? '' : 'ies'} missing`}
          </span>
          <div className="flex gap-3">
            <button
              onClick={handleClose}
              className="px-4 py-2 text-sm text-blue-200/70 hover:text-blue-100 transition-colors"
            >
              {allInstalled ? 'Close' : 'Skip for now'}
            </button>
            {!allInstalled && (
              <GradientButton
                onClick={() => void handleInstall()}
                className="px-6 py-2 text-sm"
                variant="primary-light"
                disabled={isInstalling}
              >
                {isInstalling ? (
                  <span className="flex items-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Installing...
                  </span>
                ) : (
                  <span className="flex items-center gap-2">
                    <Download className="h-4 w-4" />
                    Install
                  </span>
                )}
              </GradientButton>
            )}
            {allInstalled && (
              <GradientButton
                onClick={() => void handleDone()}
                className="px-6 py-2 text-sm"
                variant="primary-light"
              >
                Done
              </GradientButton>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
}

interface DependencyCardProps extends DependencyItemStatus {
  installStatus?: 'pending' | 'installing' | 'installed' | 'failed' | 'skipped';
  installError?: string;
}

function DependencyGrid({
  required,
  optional,
  isLoading,
}: {
  required: DependencyCardProps[];
  optional: DependencyCardProps[];
  isLoading: boolean;
}) {
  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-8">
        <div className="flex items-center gap-2 text-xs text-blue-200/70">
          <Loader2 className="h-4 w-4 animate-spin text-blue-200/60" />
          Checking status...
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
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
  items: DependencyCardProps[];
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
          <DependencyCard key={item.id} item={item} highlightMissing={highlightMissing} />
        ))}
      </div>
    </div>
  );
}

function DependencyCard({
  item,
  highlightMissing,
}: {
  item: DependencyCardProps;
  highlightMissing: boolean;
}) {
  const isInstalling = item.installStatus === 'installing';
  const justInstalled = item.installStatus === 'installed';
  const failed = item.installStatus === 'failed';

  let statusIcon = null;
  let statusText = '';
  let borderClass = '';
  let bgClass = '';
  let textClass = '';

  if (item.isInstalled || justInstalled) {
    statusIcon = <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />;
    statusText = 'Installed';
    borderClass = 'border-emerald-400/30';
    bgClass = 'bg-emerald-500/10';
    textClass = 'text-emerald-100';
  } else if (isInstalling) {
    statusIcon = <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-400" />;
    statusText = 'Installing...';
    borderClass = 'border-blue-400/40';
    bgClass = 'bg-blue-500/10';
    textClass = 'text-blue-100';
  } else if (failed) {
    statusIcon = <XCircle className="h-3.5 w-3.5 text-red-400" />;
    statusText = 'Failed';
    borderClass = 'border-red-400/40';
    bgClass = 'bg-red-500/10';
    textClass = 'text-red-100';
  } else if (highlightMissing) {
    borderClass = 'border-amber-400/40';
    bgClass = 'bg-amber-500/10';
    textClass = 'text-amber-100';
    statusText = 'Missing';
  } else {
    borderClass = 'border-blue-500/30';
    bgClass = 'bg-slate-900/50';
    textClass = 'text-blue-100/80';
    statusText = 'Missing';
  }

  return (
    <div
      className={`rounded-lg border p-3 text-xs transition ${borderClass} ${bgClass} ${textClass}`}
    >
      <div className="flex items-center justify-between">
        <span className="font-semibold">{item.name}</span>
        <span className="flex items-center gap-1.5 text-[11px] uppercase">
          {statusIcon}
          {statusText}
        </span>
      </div>
      <p className="mt-1 text-[11px] text-blue-100/70">{item.description}</p>
      {failed && item.installError && (
        <p className="mt-1 text-[11px] text-red-300/70">{item.installError}</p>
      )}
    </div>
  );
}
