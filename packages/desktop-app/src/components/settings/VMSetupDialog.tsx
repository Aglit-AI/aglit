/**
 * VM Setup Dialog Component
 *
 * Multi-step dialog for configuring a virtual machine for Aglit execution.
 * Steps:
 * 1. SSH Configuration - Enter VM connection details
 * 2. SSH Verification - Test SSH connection and sudo access
 * 3. Installation - Install Aglit DMG and configure worker mode
 */
import { Dialog } from '@/components/Dialog';
import { Step, Stepper } from '@/components/Stepper';
import {
  InteractiveTerminal,
  type TerminalStreamStatus,
} from '@/components/terminal/InteractiveTerminal';
import api from '@/hooks/api';

import { useCallback, useEffect, useState } from 'react';

import { Info, Loader2 } from 'lucide-react';

interface VMSetupDialogProps {
  isOpen: boolean;
  onClose: () => void;
  vmId: string;
  vmName: string;
  onComplete: () => void;
  initialSshHost?: string;
  initialSshUser?: string;
  initialWorkerMode?: boolean;
  initialStep?: SetupStep;
  onVerifyContinue?: () => Promise<boolean | void> | boolean | void;
  verifyBusy?: boolean;
}

export type SetupStep = 'config' | 'verify' | 'install';

const SETUP_STEPS: Step[] = [
  { key: 'config', label: 'Configure', description: 'SSH connection details' },
  { key: 'verify', label: 'Verify', description: 'Test connection' },
  { key: 'install', label: 'Install', description: 'Setup Aglit' },
];

interface HealthCheckDetails {
  checkedAt: string;
  status: number;
  localPort?: number;
  remotePort?: number;
}

export function VMSetupDialog({
  isOpen,
  onClose,
  vmId,
  vmName,
  onComplete,
  initialSshHost = '',
  initialSshUser = '',
  initialWorkerMode = true,
  initialStep = 'config',
  onVerifyContinue,
  verifyBusy = false,
}: VMSetupDialogProps) {
  const [currentStep, setCurrentStep] = useState<SetupStep>('config');
  const [sshHost, setSshHost] = useState(initialSshHost);
  const [sshUser, setSshUser] = useState(initialSshUser);
  const [workerMode, setWorkerMode] = useState(initialWorkerMode);
  const [isInstalling, setIsInstalling] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const [installSuccessful, setInstallSuccessful] = useState(false);
  const [installDetails, setInstallDetails] = useState<any>(null);
  const [isSwitching, setIsSwitching] = useState(false);
  const [healthCheckStatus, setHealthCheckStatus] = useState<
    'idle' | 'checking' | 'passed' | 'failed'
  >('idle');
  const [healthCheckDetails, setHealthCheckDetails] = useState<HealthCheckDetails | null>(null);
  const [healthCheckError, setHealthCheckError] = useState<string | null>(null);
  const [verifyTerminalStatus, setVerifyTerminalStatus] = useState<TerminalStreamStatus | 'idle'>(
    'idle'
  );
  const [verifyStepError, setVerifyStepError] = useState<string | null>(null);

  const formatHealthCheckTimestamp = (iso: string) => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) {
      return iso;
    }
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  };

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setCurrentStep(initialStep);
    setVerifyTerminalStatus('idle');
    setVerifyStepError(null);
    setInstallSuccessful(false);
    setInstallDetails(null);
    setInstallError(null);
    setHealthCheckStatus('idle');
    setHealthCheckDetails(null);
    setHealthCheckError(null);
  }, [initialStep, isOpen]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setSshHost(initialSshHost);
    setSshUser(initialSshUser);
    setWorkerMode(initialWorkerMode);
  }, [initialSshHost, initialSshUser, initialWorkerMode, isOpen]);

  const handleClose = () => {
    if (isInstalling || isSwitching) {
      return;
    }
    setVerifyTerminalStatus('idle');
    setVerifyStepError(null);
    onClose();
  };

  const handleConfigContinue = () => {
    if (!sshHost.trim() || !sshUser.trim()) {
      alert('Please enter both SSH host and username.');
      return;
    }
    setVerifyTerminalStatus('idle');
    setVerifyStepError(null);
    setCurrentStep('verify');
  };

  const handleVerifyStatusChange = useCallback((status: TerminalStreamStatus) => {
    setVerifyTerminalStatus(status);
    if (status === 'ended') {
      setVerifyStepError(null);
    }
  }, []);

  const launchVerifyTerminal = useCallback(async () => {
    if (!sshHost.trim() || !sshUser.trim()) {
      const message = 'Enter the SSH host and username before verifying.';
      setVerifyStepError(message);
      throw new Error(message);
    }

    await api.call({
      method: 'PUT',
      path: '/system/vm-execution/config',
      body: {
        selectedVmId: vmId,
        sshHost: sshHost.trim(),
        sshUser: sshUser.trim(),
        workerMode,
      },
    });

    const response = await api.call<{
      success: boolean;
      data?: { sessionId: string; streamId: string; terminalId?: string };
      error?: string;
    }>({
      method: 'POST',
      path: '/system/vm-execution/verify-terminal',
      body: { vmId },
    });

    if (!response?.success || !response.data) {
      const message =
        response?.error || 'Unable to launch the SSH verification terminal. Try again.';
      setVerifyStepError(message);
      throw new Error(message);
    }

    setVerifyTerminalStatus('running');

    return {
      sessionId: response.data.sessionId,
      streamId: response.data.streamId,
      terminalSessionId: response.data.terminalId ?? response.data.sessionId,
      agentId: null,
    };
  }, [sshHost, sshUser, vmId, workerMode]);

  const handleVerifyContinue = useCallback(async () => {
    setVerifyStepError(null);
    if (onVerifyContinue) {
      try {
        const result = await onVerifyContinue();
        if (result === false) {
          return;
        }
      } catch (error: any) {
        console.error('[VMSetup] Verify continuation failed:', error);
        setVerifyStepError(
          error?.message || 'Unable to continue. Resolve the SSH issue above and try again.'
        );
        return;
      }
    }
    setCurrentStep('install');
  }, [onVerifyContinue]);

  const performHealthCheck = async (): Promise<HealthCheckDetails> => {
    setHealthCheckStatus('checking');
    setHealthCheckError(null);
    try {
      const response = await api.call<{
        success: boolean;
        data?: { status?: number; localPort?: number; remotePort?: number };
        error?: string;
      }>({
        method: 'GET',
        path: '/system/vm-execution/remote-health',
      });

      if (!response?.success) {
        throw new Error(
          response?.error ||
            'The VM desktop app did not respond to the health check. Finish the setup inside the VM and try again.'
        );
      }

      const details: HealthCheckDetails = {
        checkedAt: new Date().toISOString(),
        status: typeof response.data?.status === 'number' ? response.data.status : 200,
        localPort: response.data?.localPort,
        remotePort: response.data?.remotePort,
      };

      setHealthCheckDetails(details);
      setHealthCheckStatus('passed');
      return details;
    } catch (error: any) {
      console.error('VM health check failed:', error);
      setHealthCheckDetails(null);
      setHealthCheckStatus('failed');
      setHealthCheckError(
        error?.message ||
          'The VM app is not responding yet. Finish setup inside the VM window and run the health check again.'
      );
      throw error;
    }
  };

  const handleInstall = async () => {
    setIsInstalling(true);
    setInstallError(null);
    setInstallSuccessful(false);
    setInstallDetails(null);
    setHealthCheckStatus('idle');
    setHealthCheckDetails(null);
    setHealthCheckError(null);

    try {
      // Run the setup script
      const setupResponse = await api.call({
        method: 'POST',
        path: '/system/vm-execution/setup',
        body: { vmId },
      });

      if (!setupResponse?.success) {
        throw new Error(setupResponse?.error || 'VM setup failed');
      }

      setInstallSuccessful(true);
      setInstallDetails(setupResponse.data ?? null);
    } catch (error: any) {
      console.error('VM installation failed:', error);
      setInstallError(error?.message || 'Installation failed');
    } finally {
      setIsInstalling(false);
    }
  };

  const handleFinalizeSwitch = async () => {
    if (isSwitching) {
      return;
    }

    setInstallError(null);
    setHealthCheckError(null);

    try {
      await performHealthCheck();
    } catch {
      return;
    }

    setIsSwitching(true);
    try {
      await api.call({
        method: 'PUT',
        path: '/system/settings/run-in-virtual-machine',
        body: { runInVirtualMachine: true },
      });

      const switchMode =
        typeof window !== 'undefined'
          ? (window as any)?.electronAPI?.vmExecution?.switchMode
          : undefined;
      if (typeof switchMode === 'function') {
        const result = await switchMode({ mode: 'remote', vmId });
        if (result && result.success === false) {
          throw new Error(
            result.error || 'Failed to switch the desktop app into the remote VM mode.'
          );
        }
      } else {
        throw new Error(
          'Unable to reach the desktop runtime bridge. Restart the desktop app and retry the VM switch.'
        );
      }

      await Promise.resolve(onComplete());
      onClose();
    } catch (error: any) {
      console.error('Failed to finalize VM switch:', error);
      setInstallError(error?.message || 'Unable to switch to the VM environment.');
    } finally {
      setIsSwitching(false);
    }
  };

  const renderConfigStep = () => (
    <div className="space-y-4">
      <div className="rounded-lg border border-blue-400/40 bg-slate-900/60 p-3 text-[12px] text-blue-100/80">
        <p className="font-medium mb-2">Prepare {vmName} for Aglit</p>
        <ol className="space-y-1 list-decimal list-inside">
          <li>
            Enable SSH/Remote Login (macOS: System Settings → General → Sharing → Remote Login)
          </li>
          <li>Ensure the SSH user has sudo access</li>
          <li>Keep the VM unlocked during setup</li>
          <li>Populate the SSH host name and SSH username fields below</li>
        </ol>
      </div>

      <div className="space-y-3">
        <label className="space-y-1 text-[11px] text-blue-100/80">
          <span className="flex items-center gap-1">
            SSH Host / IP Address
            <span
              className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-blue-400/30 text-blue-100/70"
              title="The hostname or IP address of your VM (e.g., 192.168.64.2 or vm.local)"
            >
              <Info size={10} />
            </span>
          </span>
          <input
            type="text"
            value={sshHost}
            onChange={e => setSshHost(e.target.value)}
            className="w-full rounded-md border border-blue-400/30 bg-slate-900/50 px-3 py-2 text-sm text-blue-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
            placeholder="192.168.64.2 or vm-hostname.local"
            autoComplete="off"
            autoFocus
          />
        </label>

        <label className="space-y-1 text-[11px] text-blue-100/80">
          <span className="flex items-center gap-1">
            SSH Username
            <span
              className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-blue-400/30 text-blue-100/70"
              title="The username to connect with (must have sudo access)"
            >
              <Info size={10} />
            </span>
          </span>
          <input
            type="text"
            value={sshUser}
            onChange={e => setSshUser(e.target.value)}
            className="w-full rounded-md border border-blue-400/30 bg-slate-900/50 px-3 py-2 text-sm text-blue-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
            placeholder="aglit"
            autoComplete="off"
          />
        </label>

        <label className="flex items-center gap-2 text-[11px] text-blue-100/80">
          <input
            type="checkbox"
            className="rounded border-blue-400/30 bg-slate-900"
            checked={workerMode}
            onChange={e => setWorkerMode(e.target.checked)}
          />
          <span>Enable Worker Mode (expose remote access from this device)</span>
        </label>
      </div>

      <div className="flex justify-end gap-2 pt-4 border-t border-blue-400/20">
        <button
          type="button"
          onClick={handleClose}
          className="px-4 py-2 rounded-lg border border-slate-600/60 text-slate-300 hover:bg-slate-800/50 transition-colors text-sm"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={handleConfigContinue}
          className="px-4 py-2 rounded-lg bg-blue-500 text-white hover:bg-blue-600 transition-colors text-sm font-medium"
        >
          Continue
        </button>
      </div>
    </div>
  );

  const renderVerifyStep = () => {
    const verificationSummary =
      verifyTerminalStatus === 'ended'
        ? {
            tone: 'success',
            message: 'SSH session exited successfully. You can continue to installation.',
          }
        : verifyTerminalStatus === 'error'
          ? {
              tone: 'error',
              message:
                'The SSH session ended with an error. Review the output above or restart the check.',
            }
          : {
              tone: 'info',
              message:
                'Interact with the terminal below. Type `exit` when you are finished testing.',
            };

    return (
      <div className="space-y-4">
        <div
          className={`rounded-lg border px-3 py-3 text-xs ${
            verificationSummary.tone === 'success'
              ? 'border-emerald-400/40 bg-emerald-900/20 text-emerald-100/90'
              : verificationSummary.tone === 'error'
                ? 'border-red-400/40 bg-red-900/20 text-red-100/90'
                : 'border-blue-400/40 bg-slate-900/60 text-blue-100/80'
          }`}
        >
          <div className="flex items-center gap-2 text-sm">
            <span className="font-medium">
              {verificationSummary.tone === 'success'
                ? 'SSH check complete'
                : verificationSummary.tone === 'error'
                  ? 'SSH check encountered an issue'
                  : 'Interactive SSH verification'}
            </span>
          </div>
          <p className="mt-1 leading-relaxed">{verificationSummary.message}</p>
        </div>

        {verifyStepError && (
          <div className="rounded-lg border border-red-400/40 bg-red-900/25 p-3 text-xs text-red-100">
            {verifyStepError}
          </div>
        )}

        <InteractiveTerminal
          title="SSH Verification Terminal"
          autoLaunch={currentStep === 'verify'}
          launchTerminal={launchVerifyTerminal}
          metadata={{ privacyMode: 'private' }}
          inline
          instructions={
            <p>
              The SSH command runs automatically when the terminal opens. Type{' '}
              <code className="rounded bg-slate-800/70 px-1 py-0.5">exit</code> once you have
              confirmed access.
            </p>
          }
          restartLabel="Restart SSH Check"
          onStatusChange={handleVerifyStatusChange}
          onLaunchError={error => setVerifyStepError(error.message)}
          busy={verifyBusy}
        />

        <div className="flex justify-between gap-2 pt-4 border-t border-blue-400/20">
          <button
            type="button"
            onClick={() => setCurrentStep('config')}
            className="px-4 py-2 rounded-lg border border-slate-600/60 text-slate-300 hover:bg-slate-800/50 transition-colors text-sm"
            disabled={false}
          >
            Back
          </button>
          <button
            type="button"
            onClick={() => {
              void handleVerifyContinue();
            }}
            className="px-4 py-2 rounded-lg bg-blue-500 text-white hover:bg-blue-600 transition-colors text-sm font-medium"
          >
            {verifyBusy ? 'Connecting…' : 'Continue'}
          </button>
        </div>
      </div>
    );
  };

  const renderInstallStep = () => (
    <div className="space-y-4">
      <div className="rounded-lg border border-blue-400/40 bg-slate-900/60 p-4 text-sm text-blue-100/80">
        <p className="font-medium mb-2">Installation Steps</p>
        <ol className="space-y-1 list-decimal list-inside text-xs">
          <li>Copy Aglit DMG to VM via SSH</li>
          <li>Mount and install Aglit.app on the VM</li>
          <li>Configure worker mode and keep-alive scripts</li>
          <li>Launch Aglit in VM and verify connection</li>
        </ol>
      </div>

      {!isInstalling &&
        !installError &&
        (!installSuccessful ? (
          <div className="rounded-lg border border-green-400/40 bg-green-900/20 p-3 text-xs text-green-100/80">
            <p className="font-medium mb-1">Ready to install</p>
            <p>
              A terminal window will open during installation. You may be prompted to enter the VM
              password for sudo access.
            </p>
          </div>
        ) : (
          <div className="space-y-4 rounded-lg border border-blue-400/40 bg-blue-900/30 p-4 text-xs text-blue-100/90">
            <div>
              <p className="font-semibold text-sm text-blue-100">
                Installation complete - finish inside the VM 🎉
              </p>
              <p className="mt-1">
                Aglit AI launched inside the VM and responded to health probes. Before switching
                this desktop to the VM agent, finish the remaining steps inside the VM window:
              </p>
            </div>
            <ul className="list-disc list-inside space-y-1">
              <li>
                Open the VM display and confirm Aglit AI shows the sign-in screen or dashboard
              </li>
              <li>Complete provider selection / dependency prompts if they appear</li>
              <li>Verify you can interact with the VM app normally</li>
            </ul>
            <div className="space-y-2 rounded-md border border-amber-400/40 bg-amber-900/20 p-3 text-amber-100/90">
              <div>
                <p className="font-medium text-amber-100">Run a fresh VM health check</p>
                <p className="text-amber-200/80">
                  After completing the steps above, verify the VM desktop app responds before
                  switching.
                </p>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
                <button
                  type="button"
                  onClick={() => {
                    void performHealthCheck();
                  }}
                  disabled={healthCheckStatus === 'checking' || isSwitching}
                  className="inline-flex items-center justify-center gap-2 rounded-md bg-amber-500/90 px-3 py-2 text-xs font-medium text-slate-900 transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {healthCheckStatus === 'checking' ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Checking...
                    </>
                  ) : (
                    'Run Health Check'
                  )}
                </button>
                {healthCheckStatus === 'passed' && healthCheckDetails ? (
                  <span className="text-emerald-200/90">
                    Health check passed at{' '}
                    {formatHealthCheckTimestamp(healthCheckDetails.checkedAt)} (HTTP{' '}
                    {healthCheckDetails.status})
                  </span>
                ) : healthCheckStatus === 'failed' ? (
                  <span className="text-red-200/90">
                    Health check failed. Review the VM app and try again.
                  </span>
                ) : healthCheckStatus === 'checking' ? (
                  <span className="text-amber-200/80">Running health check...</span>
                ) : (
                  <span className="text-amber-200/80">Health check not run yet.</span>
                )}
              </div>
              {healthCheckError && <p className="text-xs text-red-200/90">{healthCheckError}</p>}
            </div>
            <p className="mt-1">
              When the health check passes, click{' '}
              <span className="font-medium">Verify &amp; Switch to VM</span> to route this desktop
              app through the VM. You can rerun installation to refresh the VM setup at any time.
            </p>
            {installDetails?.tunnel && (
              <p className="mt-2 text-blue-200/70">
                Tunnel forwarding:{' '}
                <code className="bg-blue-900/60 px-1 py-0.5 rounded">
                  localhost:{installDetails.tunnel.localPort}
                </code>{' '}
                →{' '}
                <code className="bg-blue-900/60 px-1 py-0.5 rounded">
                  127.0.0.1:{installDetails.tunnel.remotePort}
                </code>
              </p>
            )}
          </div>
        ))}

      {isInstalling && (
        <div className="rounded-lg border border-blue-400/40 bg-slate-900/60 p-4 flex items-center gap-3">
          <Loader2 className="h-5 w-5 text-blue-400 animate-spin" />
          <div className="text-sm text-blue-100">
            <p className="font-medium">Installing Aglit on {vmName}...</p>
            <p className="text-xs text-blue-100/60 mt-1">This may take a few minutes</p>
          </div>
        </div>
      )}

      {installError && (
        <div className="rounded-lg border border-red-400/40 bg-red-900/20 p-3 text-xs text-red-100">
          <p className="font-medium mb-1">Installation failed</p>
          <p>{installError}</p>
        </div>
      )}

      <div className="flex justify-between gap-2 pt-4 border-t border-blue-400/20">
        <button
          type="button"
          onClick={() => setCurrentStep('verify')}
          disabled={isInstalling || isSwitching}
          className="px-4 py-2 rounded-lg border border-slate-600/60 text-slate-300 hover:bg-slate-800/50 transition-colors text-sm disabled:opacity-50 disabled:cursor-not-allowed"
        >
          Back
        </button>
        {installSuccessful ? (
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setInstallSuccessful(false);
                setInstallDetails(null);
                setHealthCheckStatus('idle');
                setHealthCheckDetails(null);
                setHealthCheckError(null);
              }}
              disabled={isSwitching}
              className="px-4 py-2 rounded-lg border border-slate-600/60 text-slate-300 hover:bg-slate-800/50 transition-colors text-sm disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Re-run Setup
            </button>
            <button
              type="button"
              onClick={() => {
                void handleFinalizeSwitch();
              }}
              disabled={isSwitching || healthCheckStatus === 'checking'}
              className="px-4 py-2 rounded-lg bg-blue-500 text-white hover:bg-blue-600 transition-colors text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
            >
              {isSwitching ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Switching...
                </>
              ) : healthCheckStatus === 'checking' ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Verifying...
                </>
              ) : (
                'Verify & Switch to VM'
              )}
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={handleInstall}
            disabled={isInstalling}
            className="px-4 py-2 rounded-lg bg-blue-500 text-white hover:bg-blue-600 transition-colors text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
          >
            {isInstalling ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Installing...
              </>
            ) : (
              'Begin Installation'
            )}
          </button>
        )}
      </div>
    </div>
  );

  return (
    <Dialog
      isOpen={isOpen}
      onClose={handleClose}
      maxWidth="2xl"
      showCloseButton={!isInstalling && !isSwitching}
    >
      <div className="space-y-6">
        <Stepper
          steps={SETUP_STEPS}
          currentStepKey={currentStep}
          orientation="horizontal"
          size="md"
          showDescriptions={true}
        />

        {currentStep === 'config' && renderConfigStep()}
        {currentStep === 'verify' && renderVerifyStep()}
        {currentStep === 'install' && renderInstallStep()}
      </div>
    </Dialog>
  );
}
