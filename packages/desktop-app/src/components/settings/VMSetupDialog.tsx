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
import api from '@/hooks/api';

import { useState } from 'react';

import { Check, Info, Loader2, X } from 'lucide-react';

interface VMSetupDialogProps {
  isOpen: boolean;
  onClose: () => void;
  vmId: string;
  vmName: string;
  onComplete: () => void;
  initialSshHost?: string;
  initialSshUser?: string;
  initialWorkerMode?: boolean;
}

type SetupStep = 'config' | 'verify' | 'install';

interface VerificationResult {
  sshConnected: boolean;
  sudoAccess: boolean;
  error?: string;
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
}: VMSetupDialogProps) {
  const [currentStep, setCurrentStep] = useState<SetupStep>('config');
  const [sshHost, setSshHost] = useState(initialSshHost);
  const [sshUser, setSshUser] = useState(initialSshUser);
  const [workerMode, setWorkerMode] = useState(initialWorkerMode);
  const [isVerifying, setIsVerifying] = useState(false);
  const [isInstalling, setIsInstalling] = useState(false);
  const [verificationResult, setVerificationResult] = useState<VerificationResult | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);

  const handleClose = () => {
    if (isVerifying || isInstalling) {
      return;
    }
    onClose();
  };

  const handleConfigContinue = () => {
    if (!sshHost.trim() || !sshUser.trim()) {
      alert('Please enter both SSH host and username.');
      return;
    }
    setCurrentStep('verify');
  };

  const handleVerify = async () => {
    setIsVerifying(true);
    setVerificationResult(null);

    try {
      // Save SSH config first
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

      // Verify SSH connection
      const response = await api.call<{
        success: boolean;
        data?: {
          sshConnected: boolean;
          sudoAccess: boolean;
        };
        error?: string;
      }>({
        method: 'POST',
        path: '/system/vm-execution/verify',
        body: { vmId },
      });

      if (response.success && response.data) {
        setVerificationResult({
          sshConnected: response.data.sshConnected,
          sudoAccess: response.data.sudoAccess,
        });

        // If both checks passed, automatically move to install step
        if (response.data.sshConnected && response.data.sudoAccess) {
          setTimeout(() => {
            setCurrentStep('install');
          }, 1500);
        }
      } else {
        setVerificationResult({
          sshConnected: false,
          sudoAccess: false,
          error: response.error || 'Verification failed',
        });
      }
    } catch (error: any) {
      console.error('SSH verification failed:', error);
      setVerificationResult({
        sshConnected: false,
        sudoAccess: false,
        error: error?.message || 'Unable to verify SSH connection',
      });
    } finally {
      setIsVerifying(false);
    }
  };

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

  const renderVerifyStep = () => (
    <div className="space-y-4">
      <div className="rounded-lg border border-blue-400/40 bg-slate-900/60 p-4 text-sm text-blue-100/80">
        <p className="font-medium mb-2">Connection Details</p>
        <div className="space-y-1 text-xs">
          <div className="flex justify-between">
            <span className="text-blue-100/50">SSH Host:</span>
            <span className="font-mono">{sshHost}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-blue-100/50">SSH User:</span>
            <span className="font-mono">{sshUser}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-blue-100/50">Worker Mode:</span>
            <span>{workerMode ? 'Enabled' : 'Disabled'}</span>
          </div>
        </div>
      </div>

      {!verificationResult && !isVerifying && (
        <div className="rounded-lg border border-amber-400/40 bg-amber-900/20 p-3 text-xs text-amber-100/80">
          <p className="font-medium mb-1">Ready to verify</p>
          <p>Click "Verify Connection" to test SSH access and sudo permissions.</p>
        </div>
      )}

      {isVerifying && (
        <div className="rounded-lg border border-blue-400/40 bg-slate-900/60 p-4 flex items-center gap-3">
          <Loader2 className="h-5 w-5 text-blue-400 animate-spin" />
          <div className="text-sm text-blue-100">
            <p className="font-medium">Verifying connection...</p>
            <p className="text-xs text-blue-100/60 mt-1">Testing SSH access and sudo permissions</p>
          </div>
        </div>
      )}

      {verificationResult && !isVerifying && (
        <div className="space-y-2">
          <div
            className={`flex items-center gap-2 rounded-lg border p-3 ${
              verificationResult.sshConnected
                ? 'border-green-400/40 bg-green-900/20'
                : 'border-red-400/40 bg-red-900/20'
            }`}
          >
            {verificationResult.sshConnected ? (
              <Check className="h-4 w-4 text-green-400" />
            ) : (
              <X className="h-4 w-4 text-red-400" />
            )}
            <span
              className={`text-sm ${
                verificationResult.sshConnected ? 'text-green-100' : 'text-red-100'
              }`}
            >
              SSH Connection {verificationResult.sshConnected ? 'successful' : 'failed'}
            </span>
          </div>

          <div
            className={`flex items-center gap-2 rounded-lg border p-3 ${
              verificationResult.sudoAccess
                ? 'border-green-400/40 bg-green-900/20'
                : 'border-red-400/40 bg-red-900/20'
            }`}
          >
            {verificationResult.sudoAccess ? (
              <Check className="h-4 w-4 text-green-400" />
            ) : (
              <X className="h-4 w-4 text-red-400" />
            )}
            <span
              className={`text-sm ${
                verificationResult.sudoAccess ? 'text-green-100' : 'text-red-100'
              }`}
            >
              Sudo access {verificationResult.sudoAccess ? 'confirmed' : 'unavailable'}
            </span>
          </div>

          {verificationResult.error && (
            <div className="rounded-lg border border-red-400/40 bg-red-900/20 p-3 text-xs text-red-100">
              <p className="font-medium mb-1">Error</p>
              <p>{verificationResult.error}</p>
            </div>
          )}
        </div>
      )}

      <div className="flex justify-between gap-2 pt-4 border-t border-blue-400/20">
        <button
          type="button"
          onClick={() => setCurrentStep('config')}
          disabled={isVerifying}
          className="px-4 py-2 rounded-lg border border-slate-600/60 text-slate-300 hover:bg-slate-800/50 transition-colors text-sm disabled:opacity-50 disabled:cursor-not-allowed"
        >
          Back
        </button>
        <div className="flex gap-2">
          {verificationResult && !verificationResult.sshConnected && (
            <button
              type="button"
              onClick={handleVerify}
              disabled={isVerifying}
              className="px-4 py-2 rounded-lg border border-blue-400/40 text-blue-100 hover:bg-blue-500/10 transition-colors text-sm disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Retry
            </button>
          )}
          {!verificationResult && (
            <button
              type="button"
              onClick={handleVerify}
              disabled={isVerifying}
              className="px-4 py-2 rounded-lg bg-blue-500 text-white hover:bg-blue-600 transition-colors text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isVerifying ? 'Verifying...' : 'Verify Connection'}
            </button>
          )}
        </div>
      </div>
    </div>
  );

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
      showCloseButton={!isVerifying && !isInstalling}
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
