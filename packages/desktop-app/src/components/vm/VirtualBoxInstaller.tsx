import React, { useState, useEffect } from 'react';
import { Download, CheckCircle, AlertCircle, ExternalLink, Loader } from 'lucide-react';
import { getApiUrl } from '../../config/api';

interface VirtualBoxInstallStatus {
  isInstalled: boolean;
  version?: string;
  installationPath?: string;
  needsInstallation: boolean;
  canAutoInstall: boolean;
  installMethod?: 'homebrew' | 'direct-download' | 'manual';
  downloadUrl?: string;
}

interface InstallationProgress {
  stage: 'checking' | 'downloading' | 'installing' | 'verifying' | 'complete' | 'error';
  message: string;
  progress?: number;
  error?: string;
  success?: boolean;
}

interface VirtualBoxInstallerProps {
  onInstallationComplete?: () => void;
}

export function VirtualBoxInstaller({ onInstallationComplete }: VirtualBoxInstallerProps) {
  const [status, setStatus] = useState<VirtualBoxInstallStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<InstallationProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  const checkInstallationStatus = async () => {
    try {
      setLoading(true);
      setError(null);

      const response = await fetch(getApiUrl('/vm-installation/status'));
      const data = await response.json();

      if (data.success) {
        setStatus(data.data);
      } else {
        setError(data.error || 'Failed to check VirtualBox status');
      }
    } catch (error: any) {
      console.error('Failed to check VirtualBox status:', error);
      setError(error.message || 'Failed to check VirtualBox status');
    } finally {
      setLoading(false);
    }
  };

  const installVirtualBox = async () => {
    if (!status?.canAutoInstall) {
      return;
    }

    try {
      setInstalling(true);
      setProgress(null);
      setError(null);

      const response = await fetch(getApiUrl('/vm-installation/install'), {
        method: 'POST'
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Installation failed');
      }

      // Handle SSE stream for progress updates
      const reader = response.body?.getReader();
      const decoder = new TextDecoder();

      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          const chunk = decoder.decode(value);
          const lines = chunk.split('\n');

          for (const line of lines) {
            if (line.startsWith('data: ')) {
              try {
                const progressData = JSON.parse(line.slice(6));
                setProgress(progressData);

                if (progressData.stage === 'complete' && progressData.success) {
                  // Installation completed successfully
                  await checkInstallationStatus();
                  onInstallationComplete?.();
                } else if (progressData.stage === 'error') {
                  setError(progressData.error || 'Installation failed');
                }
              } catch (parseError) {
                console.warn('Failed to parse progress data:', parseError);
              }
            }
          }
        }
      }
    } catch (error: any) {
      console.error('Installation failed:', error);
      setError(error.message || 'Installation failed');
    } finally {
      setInstalling(false);
      setProgress(null);
    }
  };

  useEffect(() => {
    checkInstallationStatus();
  }, []);

  if (loading) {
    return (
      <div className="flex items-center justify-center p-8">
        <div className="flex items-center gap-3">
          <Loader className="w-5 h-5 animate-spin" />
          <span className="text-neutral-600 dark:text-neutral-400">
            Checking VirtualBox installation...
          </span>
        </div>
      </div>
    );
  }

  if (error && !status) {
    return (
      <div className="p-6 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
        <div className="flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-red-600 dark:text-red-400 mt-0.5" />
          <div>
            <h3 className="font-medium text-red-800 dark:text-red-200">
              Unable to Check VirtualBox Status
            </h3>
            <p className="mt-1 text-sm text-red-700 dark:text-red-300">{error}</p>
            <button
              onClick={checkInstallationStatus}
              className="mt-3 px-3 py-1 bg-red-600 hover:bg-red-700 text-white text-sm rounded-md transition-colors"
            >
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (status?.isInstalled) {
    return (
      <div className="p-6 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg">
        <div className="flex items-start gap-3">
          <CheckCircle className="w-5 h-5 text-green-600 dark:text-green-400 mt-0.5" />
          <div>
            <h3 className="font-medium text-green-800 dark:text-green-200">
              VirtualBox Installed
            </h3>
            <p className="mt-1 text-sm text-green-700 dark:text-green-300">
              Version {status.version} is installed and ready to use.
            </p>
            {status.installationPath && (
              <p className="mt-1 text-xs text-green-600 dark:text-green-400">
                Installed at: {status.installationPath}
              </p>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="p-6 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg">
      <div className="flex items-start gap-3">
        <AlertCircle className="w-5 h-5 text-yellow-600 dark:text-yellow-400 mt-0.5" />
        <div className="flex-1">
          <h3 className="font-medium text-yellow-800 dark:text-yellow-200">
            VirtualBox Required
          </h3>
          <p className="mt-1 text-sm text-yellow-700 dark:text-yellow-300">
            VirtualBox is required to create and manage virtual machines for secure agent execution.
          </p>

          {installing && progress && (
            <div className="mt-4 p-3 bg-yellow-100 dark:bg-yellow-900/30 rounded-md">
              <div className="flex items-center gap-2">
                <Loader className="w-4 h-4 animate-spin text-yellow-600" />
                <span className="text-sm font-medium text-yellow-800 dark:text-yellow-200">
                  {progress.stage === 'checking' && 'Checking system requirements...'}
                  {progress.stage === 'downloading' && 'Downloading VirtualBox...'}
                  {progress.stage === 'installing' && 'Installing VirtualBox...'}
                  {progress.stage === 'verifying' && 'Verifying installation...'}
                  {progress.stage === 'complete' && 'Installation complete!'}
                  {progress.stage === 'error' && 'Installation failed'}
                </span>
              </div>
              <p className="mt-1 text-xs text-yellow-700 dark:text-yellow-300">
                {progress.message}
              </p>
              {progress.error && (
                <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                  {progress.error}
                </p>
              )}
            </div>
          )}

          {error && (
            <div className="mt-3 p-3 bg-red-100 dark:bg-red-900/30 rounded-md">
              <p className="text-sm text-red-800 dark:text-red-200 font-medium">Installation Failed</p>
              <p className="text-xs text-red-700 dark:text-red-300 mt-1">{error}</p>
            </div>
          )}

          <div className="mt-4 flex items-center gap-3">
            {status?.canAutoInstall ? (
              <button
                onClick={installVirtualBox}
                disabled={installing}
                className="flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-sm rounded-md transition-colors"
              >
                {installing ? (
                  <>
                    <Loader className="w-4 h-4 animate-spin" />
                    Installing...
                  </>
                ) : (
                  <>
                    <Download className="w-4 h-4" />
                    Install VirtualBox
                  </>
                )}
              </button>
            ) : (
              <a
                href={status?.downloadUrl || 'https://www.virtualbox.org/wiki/Downloads'}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm rounded-md transition-colors"
              >
                <ExternalLink className="w-4 h-4" />
                Download VirtualBox
              </a>
            )}

            <button
              onClick={checkInstallationStatus}
              disabled={installing}
              className="px-4 py-2 bg-neutral-200 hover:bg-neutral-300 dark:bg-neutral-700 dark:hover:bg-neutral-600 text-neutral-700 dark:text-neutral-200 text-sm rounded-md transition-colors"
            >
              Refresh Status
            </button>
          </div>

          {!status?.canAutoInstall && (
            <div className="mt-3 text-xs text-yellow-600 dark:text-yellow-400">
              <p>
                <strong>Installation method:</strong> {status?.installMethod === 'direct-download' ? 'Manual download required' : status?.installMethod}
              </p>
              <p className="mt-1">
                After installing VirtualBox, click "Refresh Status" to continue.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}