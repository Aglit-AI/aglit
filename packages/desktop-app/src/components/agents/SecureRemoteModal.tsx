import React, { useCallback, useEffect, useState } from 'react';
import { X, Shield, Globe, Check, AlertCircle, Loader2 } from 'lucide-react';

import { AgentConfig } from '../../shared/types/agent-types';
import { useAgentRemoteStatus } from '../../hooks/useAgentRemoteStatus';
import { useDomainSetup } from '../../hooks/useDomainSetup';

interface SecureRemoteModalProps {
  agent: AgentConfig;
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

type ModalStep = 'confirm' | 'setting-up' | 'success' | 'error';

export function SecureRemoteModal({ agent, isOpen, onClose, onSuccess }: SecureRemoteModalProps) {
  const [currentStep, setCurrentStep] = useState<ModalStep>('confirm');

  const { isOnline, lastHeartbeat, startMonitoring, stopMonitoring } = useAgentRemoteStatus(agent?.id || '');
  const {
    setupRemoteAccess,
    reset: resetDomainSetup,
    status: domainStatus,
    progress,
    statusMessage,
    error,
  } = useDomainSetup(agent?.id);

  // Early return if agent is not provided
  if (!agent) {
    return null;
  }

  useEffect(() => {
    if (!isOpen) {
      setCurrentStep('confirm');
      resetDomainSetup();
      stopMonitoring();
    }
  }, [isOpen, resetDomainSetup, stopMonitoring]);

  useEffect(() => {
    if (domainStatus === 'idle') {
      return;
    }

    if (domainStatus === 'running') {
      setCurrentStep('setting-up');
      return;
    }

    if (domainStatus === 'success') {
      startMonitoring();
      const timer = setTimeout(() => {
        setCurrentStep('success');
        onSuccess?.();
      }, 1000);

      return () => {
        clearTimeout(timer);
      };
    }

    if (domainStatus === 'error') {
      setCurrentStep('error');
      stopMonitoring();
    }
  }, [domainStatus, onSuccess, startMonitoring, stopMonitoring]);

  const handleEnableRemote = useCallback(() => {
    if (domainStatus === 'running') return;
    void setupRemoteAccess();
  }, [domainStatus, setupRemoteAccess]);

  const handleRetry = useCallback(() => {
    resetDomainSetup();
    setCurrentStep('confirm');
  }, [resetDomainSetup]);

  const handleClose = useCallback(() => {
    if (currentStep === 'setting-up') return; // Prevent closing during setup
    resetDomainSetup();
    onClose();
  }, [currentStep, onClose, resetDomainSetup]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
      <div className="bg-white rounded-lg shadow-xl max-w-md w-full mx-4">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b">
          <div className="flex items-center space-x-3">
            <div className="p-2 bg-blue-100 rounded-lg">
              <Globe className="h-5 w-5 text-blue-600" />
            </div>
            <div>
              <h3 className="text-lg font-semibold text-gray-900">Enable Remote Access</h3>
              <p className="text-sm text-gray-500">{agent.name || agent.id}</p>
            </div>
          </div>
          {currentStep !== 'setting-up' && (
            <button
              onClick={handleClose}
              className="text-gray-400 hover:text-gray-600 transition-colors"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>

        {/* Content */}
        <div className="p-6">
          {currentStep === 'confirm' && (
            <div className="space-y-4">
              <div className="flex items-start space-x-3 p-4 bg-blue-50 rounded-lg">
                <Shield className="h-5 w-5 text-blue-600 mt-0.5" />
                <div>
                  <h4 className="font-medium text-gray-900">Secure Remote Access</h4>
                  <p className="text-sm text-gray-600 mt-1">
                    This will enable secure remote access to your agent using RSA-4096 encryption
                    and subdomain verification.
                  </p>
                </div>
              </div>

              <div className="space-y-2 text-sm text-gray-600">
                <div className="flex items-center space-x-2">
                  <Check className="h-4 w-4 text-green-500" />
                  <span>Generate cryptographic keypair</span>
                </div>
                <div className="flex items-center space-x-2">
                  <Check className="h-4 w-4 text-green-500" />
                  <span>Setup secure tunnel connection</span>
                </div>
                <div className="flex items-center space-x-2">
                  <Check className="h-4 w-4 text-green-500" />
                  <span>Verify domain ownership</span>
                </div>
                <div className="flex items-center space-x-2">
                  <Check className="h-4 w-4 text-green-500" />
                  <span>Enable remote access monitoring</span>
                </div>
              </div>

              <div className="flex space-x-3 pt-4">
                <button
                  onClick={handleClose}
                  className="flex-1 px-4 py-2 border border-gray-300 rounded-md text-gray-700 hover:bg-gray-50 transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={handleEnableRemote}
                  disabled={domainStatus === 'running'}
                  className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  Enable Remote Access
                </button>
              </div>
            </div>
          )}

          {currentStep === 'setting-up' && (
            <div className="space-y-6">
              <div className="text-center">
                <div className="mx-auto w-16 h-16 bg-blue-100 rounded-full flex items-center justify-center mb-4">
                  <Loader2 className="h-8 w-8 text-blue-600 animate-spin" />
                </div>
                <h4 className="font-medium text-gray-900 mb-2">Setting up remote access</h4>
                <p className="text-sm text-gray-600">This may take a few moments...</p>
              </div>

              <div className="space-y-3">
                <div className="flex justify-between text-sm">
                  <span className="text-gray-600">Progress</span>
                  <span className="text-gray-900">{progress}%</span>
                </div>
                <div className="w-full bg-gray-200 rounded-full h-2">
                  <div
                    className="bg-blue-600 h-2 rounded-full transition-all duration-500"
                    style={{ width: `${progress}%` }}
                  />
                </div>
                {statusMessage && (
                  <p className="text-xs text-gray-500 text-center">{statusMessage}</p>
                )}
              </div>
            </div>
          )}

          {currentStep === 'success' && (
            <div className="space-y-4">
              <div className="text-center">
                <div className="mx-auto w-16 h-16 bg-green-100 rounded-full flex items-center justify-center mb-4">
                  <Check className="h-8 w-8 text-green-600" />
                </div>
                <h4 className="font-medium text-gray-900 mb-2">Remote access enabled</h4>
                <p className="text-sm text-gray-600">
                  Your agent is now accessible remotely with secure encryption.
                </p>
              </div>

              {isOnline && (
                <div className="p-3 bg-green-50 rounded-lg">
                  <div className="flex items-center space-x-2">
                    <div className="w-2 h-2 bg-green-500 rounded-full"></div>
                    <span className="text-sm font-medium text-green-800">Agent is online</span>
                  </div>
                  {lastHeartbeat && (
                    <p className="text-xs text-green-600 mt-1">
                      Last seen: {new Date(lastHeartbeat).toLocaleTimeString()}
                    </p>
                  )}
                </div>
              )}

              <button
                onClick={handleClose}
                className="w-full px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 transition-colors"
              >
                Done
              </button>
            </div>
          )}

          {currentStep === 'error' && (
            <div className="space-y-4">
              <div className="text-center">
                <div className="mx-auto w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mb-4">
                  <AlertCircle className="h-8 w-8 text-red-600" />
                </div>
                <h4 className="font-medium text-gray-900 mb-2">Setup failed</h4>
                <p className="text-sm text-gray-600 mb-4">
                  {error || 'An unexpected error occurred while setting up remote access.'}
                </p>
              </div>

              <div className="flex space-x-3">
                <button
                  onClick={handleClose}
                  className="flex-1 px-4 py-2 border border-gray-300 rounded-md text-gray-700 hover:bg-gray-50 transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={handleRetry}
                  className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 transition-colors"
                >
                  Try Again
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
