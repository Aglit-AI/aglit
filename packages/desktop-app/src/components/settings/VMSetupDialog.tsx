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
import { TerminalStreamView } from '@/components/session-viewer/live-stream/TerminalStreamView';
import { useTerminalStream } from '@/components/session-viewer/live-stream/useTerminalStream';
import api from '@/hooks/api';

import { useCallback, useEffect, useState } from 'react';

import { Info, Loader2, Terminal } from 'lucide-react';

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
type TerminalStreamStatus = 'running' | 'ended' | 'completed' | 'error';

interface TerminalSessionRef {
  sessionId: string;
  streamId: string;
}

const SETUP_STEPS: Step[] = [
  { key: 'config', label: 'Configure', description: 'SSH connection details' },
  { key: 'verify', label: 'Verify', description: 'Test connection' },
  { key: 'install', label: 'Install', description: 'Setup Aglit' },
];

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
  const [verifyTerminal, setVerifyTerminal] = useState<TerminalSessionRef | null>(null);
  const [isVerifyTerminalLaunching, setIsVerifyTerminalLaunching] = useState(false);
  const [verifyTerminalStatus, setVerifyTerminalStatus] = useState<TerminalStreamStatus | null>(
    null
  );
  const [verifyStepError, setVerifyStepError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setCurrentStep(initialStep);
    setVerifyTerminal(null);
    setVerifyTerminalStatus(null);
    setVerifyStepError(null);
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
    if (isInstalling) {
      return;
    }
    setVerifyTerminal(null);
    setVerifyTerminalStatus(null);
    setVerifyStepError(null);
    onClose();
  };

  const handleConfigContinue = () => {
    if (!sshHost.trim() || !sshUser.trim()) {
      alert('Please enter both SSH host and username.');
      return;
    }
    setVerifyTerminal(null);
    setVerifyTerminalStatus(null);
    setVerifyStepError(null);
    setCurrentStep('verify');
  };

  const launchVerifyTerminal = useCallback(async () => {
    if (!sshHost.trim() || !sshUser.trim()) {
      setVerifyStepError('Enter the SSH host and username before verifying.');
      return;
    }

    setIsVerifyTerminalLaunching(true);
    setVerifyTerminal(null);
    setVerifyTerminalStatus(null);
    setVerifyStepError(null);

    try {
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
        data?: { sessionId: string; streamId: string };
        error?: string;
      }>({
        method: 'POST',
        path: '/system/vm-execution/verify-terminal',
        body: { vmId },
      });

      if (response?.success && response.data) {
        setVerifyTerminal({
          sessionId: response.data.sessionId,
          streamId: response.data.streamId,
        });
        setVerifyTerminalStatus('running');
      } else {
        setVerifyTerminalStatus('error');
        setVerifyStepError(
          response?.error || 'Unable to launch the SSH verification terminal. Try again.'
        );
      }
    } catch (error: any) {
      console.error('[VMSetup] Failed to start SSH verification terminal:', error);
      setVerifyTerminalStatus('error');
      setVerifyStepError(
        error?.message || 'Failed to open verification terminal. Check your SSH settings.'
      );
    } finally {
      setIsVerifyTerminalLaunching(false);
    }
  }, [sshHost, sshUser, vmId, workerMode]);

  useEffect(() => {
    if (!isOpen || currentStep !== 'verify') {
      return;
    }
    if (verifyTerminal || isVerifyTerminalLaunching) {
      return;
    }
    void launchVerifyTerminal();
  }, [currentStep, isOpen, isVerifyTerminalLaunching, launchVerifyTerminal, verifyTerminal]);

  const verifyTerminalStream = useTerminalStream({
    sessionId: verifyTerminal?.sessionId ?? '',
    streamId: verifyTerminal?.streamId ?? '',
    title: 'SSH Verification Terminal',
    enabled: Boolean(verifyTerminal),
  });

  const {
    content: verifyTerminalContent,
    status: latestVerifyStatus,
    sendInput: sendVerifyTerminalInput,
    resize: resizeVerifyTerminal,
  } = verifyTerminalStream;

  useEffect(() => {
    if (!verifyTerminal) {
      return;
    }
    setVerifyTerminalStatus(latestVerifyStatus);
    if (latestVerifyStatus === 'completed' || latestVerifyStatus === 'ended') {
      setVerifyStepError(null);
    } else if (latestVerifyStatus === 'error') {
      setVerifyStepError(
        'The SSH session ended unexpectedly. Review the output above or restart the verification.'
      );
    }
  }, [latestVerifyStatus, verifyTerminal]);

  const canContinueFromVerify = verifyTerminalStatus === 'completed' || verifyTerminalStatus === 'ended';

  const handleVerifyContinue = useCallback(async () => {
    if (!canContinueFromVerify) {
      setVerifyStepError('Close the SSH session (type `exit`) before continuing to installation.');
      return;
    }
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
  }, [canContinueFromVerify, onVerifyContinue]);

  const handleInstall = async () => {
    setIsInstalling(true);
    setInstallError(null);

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

      // Activate VM execution
      const activationResponse = await api.call({
        method: 'POST',
        path: '/system/vm-execution/activate',
        body: { vmId },
      });

      if (!activationResponse?.success) {
        throw new Error(activationResponse?.error || 'Failed to activate VM execution');
      }

      // Update global setting
      await api.call({
        method: 'PUT',
        path: '/system/settings/run-in-virtual-machine',
        body: { runInVirtualMachine: true },
      });

      // Success! Call completion callback
      onComplete();
      onClose();
    } catch (error: any) {
      console.error('VM installation failed:', error);
      setInstallError(error?.message || 'Installation failed');
    } finally {
      setIsInstalling(false);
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
      verifyTerminalStatus === 'completed' || verifyTerminalStatus === 'ended'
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
              message: 'Interact with the terminal below. Type `exit` when you are finished testing.',
            };

    return (
      <div className="space-y-4">
        <div className="rounded-lg border border-blue-400/40 bg-slate-900/60 p-4 text-sm text-blue-100/80">
          <p className="font-medium mb-2">Connection Details</p>
          <div className="space-y-1 text-xs">
            <div className="flex justify-between">
              <span className="text-blue-100/50">SSH Host:</span>
              <span className="font-mono">{sshHost || '—'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-blue-100/50">SSH User:</span>
              <span className="font-mono">{sshUser || '—'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-blue-100/50">Worker Mode:</span>
              <span>{workerMode ? 'Enabled' : 'Disabled'}</span>
            </div>
          </div>
        </div>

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
            <Terminal className="h-4 w-4" />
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

        <div className="flex justify-between items-center gap-3">
          <div className="text-[11px] text-blue-100/70">
            The terminal auto-runs <code className="rounded bg-slate-800/70 px-1 py-0.5">ssh</code>{' '}
            with the saved credentials. Run additional commands if needed, then type{' '}
            <code className="rounded bg-slate-800/70 px-1 py-0.5">exit</code> to close.
          </div>
          <button
            type="button"
            onClick={launchVerifyTerminal}
            disabled={isVerifyTerminalLaunching}
            className="inline-flex items-center gap-2 rounded-lg border border-blue-400/40 bg-slate-900/60 px-3 py-2 text-xs font-medium text-blue-100 transition-colors hover:bg-slate-900/80 disabled:opacity-60"
          >
            <Terminal className="h-3.5 w-3.5" />
            {isVerifyTerminalLaunching ? 'Launching…' : 'Restart SSH Check'}
          </button>
        </div>

        {isVerifyTerminalLaunching && !verifyTerminal && (
          <div className="flex items-center gap-2 rounded-lg border border-blue-400/40 bg-slate-900/60 p-3 text-sm text-blue-100">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Starting SSH verification terminal…</span>
          </div>
        )}

        {verifyTerminal && (
          <div className="rounded-2xl border border-blue-400/30 bg-slate-950/70">
            <TerminalStreamView
              content={verifyTerminalContent}
              interactive
              showHeader
              title="SSH Verification Terminal"
              onInput={sendVerifyTerminalInput}
              onResize={resizeVerifyTerminal}
            />
          </div>
        )}

        <div className="flex justify-between gap-2 pt-4 border-t border-blue-400/20">
          <button
            type="button"
            onClick={() => setCurrentStep('config')}
            className="px-4 py-2 rounded-lg border border-slate-600/60 text-slate-300 hover:bg-slate-800/50 transition-colors text-sm"
            disabled={isVerifyTerminalLaunching}
          >
            Back
          </button>
            <button
              type="button"
              onClick={() => {
                void handleVerifyContinue();
              }}
              className="px-4 py-2 rounded-lg bg-blue-500 text-white hover:bg-blue-600 transition-colors text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
              disabled={isVerifyTerminalLaunching || !canContinueFromVerify || verifyBusy}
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

      {!isInstalling && !installError && (
        <div className="rounded-lg border border-green-400/40 bg-green-900/20 p-3 text-xs text-green-100/80">
          <p className="font-medium mb-1">Ready to install</p>
          <p>
            A terminal window will open during installation. You may be prompted to enter the VM
            password for sudo access.
          </p>
        </div>
      )}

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
          disabled={isInstalling}
          className="px-4 py-2 rounded-lg border border-slate-600/60 text-slate-300 hover:bg-slate-800/50 transition-colors text-sm disabled:opacity-50 disabled:cursor-not-allowed"
        >
          Back
        </button>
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
      </div>
    </div>
  );

  return (
    <Dialog
      isOpen={isOpen}
      onClose={handleClose}
      title={`Setup ${vmName}`}
      maxWidth="2xl"
      showCloseButton={!isInstalling}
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
