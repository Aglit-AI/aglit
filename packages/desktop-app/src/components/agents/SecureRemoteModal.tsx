import React, { useCallback, useEffect, useState } from 'react';
import { X, Shield, Globe, Check, AlertCircle, Loader2, Copy, ExternalLink } from 'lucide-react';

import { AgentConfig } from '../../shared/types/agent-types';
import { useAgentRemoteStatus } from '../../hooks/useAgentRemoteStatus';
import { useDomainSetup, type RemoteAccessResult } from '../../hooks/useDomainSetup';
import { useAgentStore } from '../../stores/agentStore';
import { RemoteSdkSnippets } from './RemoteSdkSnippets';
import { truncateUrl, copyToClipboard } from '../../utils/urlUtils';

interface SecureRemoteModalProps {
  agent: AgentConfig;
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

type ModalStep = 'confirm' | 'setting-up' | 'success' | 'error' | 'disable-confirm' | 'disabling';

export function SecureRemoteModal({ agent, isOpen, onClose, onSuccess }: SecureRemoteModalProps) {
  const [currentStep, setCurrentStep] = useState<ModalStep>('confirm');
  const [remoteAccessResult, setRemoteAccessResult] = useState<RemoteAccessResult | null>(null);

  const { isOnline, lastHeartbeat, startMonitoring, stopMonitoring } = useAgentRemoteStatus(agent?.id || '');
  const { setAgentRemoteAccess } = useAgentStore();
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
      resetDomainSetup();
      stopMonitoring();
    } else {
      // Determine initial step based on agent state
      if (agent?.remoteAccessEnabled) {
        setCurrentStep('success');
        // Set up existing remote access result
        if (agent.remoteAccessDomain) {
          setRemoteAccessResult({
            domain: agent.remoteAccessDomain,
            subdomain: agent.remoteAccessDomain.split('.')[0],
            tunnelId: '', // We don't store tunnel ID, but it's not needed for display
            publicKey: '', // We don't store public key, but it's not needed for display
          });
        }
        startMonitoring();
      } else {
        setCurrentStep('confirm');
      }
    }
  }, [isOpen, agent?.remoteAccessEnabled, agent?.remoteAccessDomain, resetDomainSetup, stopMonitoring, startMonitoring]);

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
        // Update agent store with remote access state
        if (remoteAccessResult && agent) {
          setAgentRemoteAccess(agent.id, true, remoteAccessResult.domain);
        }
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
  }, [domainStatus, onSuccess, startMonitoring, stopMonitoring, remoteAccessResult, agent, setAgentRemoteAccess]);

  const handleEnableRemote = useCallback(async () => {
    if (domainStatus === 'running') return;
    const result = await setupRemoteAccess();
    if (result) {
      setRemoteAccessResult(result);
    }
  }, [domainStatus, setupRemoteAccess]);

  const handleRetry = useCallback(() => {
    resetDomainSetup();
    setCurrentStep('confirm');
  }, [resetDomainSetup]);

  const handleDisable = useCallback(async () => {
    setCurrentStep('disabling');
    try {
      // Disable remote access in the store
      setAgentRemoteAccess(agent.id, false);
      // TODO: Call backend API to actually disable the tunnel/domain
      await new Promise(resolve => setTimeout(resolve, 1000)); // Simulate API call
      onClose();
    } catch (error) {
      console.error('Failed to disable remote access:', error);
      setCurrentStep('error');
    }
  }, [agent.id, setAgentRemoteAccess, onClose]);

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
              <h3 className="text-lg font-semibold text-gray-900">
                {currentStep === 'success' || agent?.remoteAccessEnabled ? 'Published Agent' : 'Publish Agent'}
              </h3>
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
                  <h4 className="font-medium text-gray-900">Publish Agent</h4>
                  <p className="text-sm text-gray-600 mt-1">
                    This will publish your agent with secure remote access using RSA-4096 encryption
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
                  Publish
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
                <h4 className="font-medium text-gray-900 mb-2">Publishing agent</h4>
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
            <div className="space-y-6">
              <div className="text-center">
                <div className="mx-auto w-16 h-16 bg-green-100 rounded-full flex items-center justify-center mb-4">
                  <Check className="h-8 w-8 text-green-600" />
                </div>
                <h4 className="font-medium text-gray-900 mb-2">Agent Published Successfully</h4>
                <p className="text-sm text-gray-600">
                  Your agent is now accessible remotely with secure encryption.
                </p>
              </div>

              {remoteAccessResult && (
                <div className="space-y-4">
                  {/* MCP Endpoint URL */}
                  <div className="p-4 bg-blue-50 rounded-lg border border-blue-200">
                    <div className="flex items-center justify-between mb-2">
                      <div className="flex items-center space-x-2">
                        <Globe className="h-4 w-4 text-blue-600" />
                        <span className="text-sm font-medium text-blue-900">MCP Endpoint</span>
                      </div>
                      <div className="flex items-center space-x-2">
                        <button
                          onClick={() => copyToClipboard(`https://${remoteAccessResult.domain}/mcp`)}
                          className="p-1 text-blue-600 hover:text-blue-800 transition-colors"
                          title="Copy MCP URL"
                        >
                          <Copy className="h-4 w-4" />
                        </button>
                        <button
                          onClick={() => window.open(`https://${remoteAccessResult.domain}`, '_blank')}
                          className="p-1 text-blue-600 hover:text-blue-800 transition-colors"
                          title="Open in browser"
                        >
                          <ExternalLink className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                    <div className="bg-blue-100 px-3 py-2 rounded font-mono text-sm text-blue-800">
                      <span title={`https://${remoteAccessResult.domain}/mcp`}>
                        {truncateUrl(`https://${remoteAccessResult.domain}/mcp`, 45)}
                      </span>
                    </div>
                    <p className="text-xs text-blue-600 mt-2">
                      Use this URL in OpenAI, Anthropic, Google, or xAI MCP configurations
                    </p>
                  </div>

                  {/* Provider Instructions */}
                  <RemoteSdkSnippets
                    agentId={agent.id}
                    domain={remoteAccessResult.domain.split('.').slice(1).join('.')}
                    subdomain={remoteAccessResult.domain.split('.')[0]}
                  />
                </div>
              )}

              {isOnline && (
                <div className="p-3 bg-green-50 rounded-lg">
                  <div className="flex items-center space-x-2">
                    <div className="w-2 h-2 bg-green-500 rounded-full animate-pulse"></div>
                    <span className="text-sm font-medium text-green-800">Agent is online</span>
                  </div>
                  {lastHeartbeat && (
                    <p className="text-xs text-green-600 mt-1">
                      Last seen: {new Date(lastHeartbeat).toLocaleTimeString()}
                    </p>
                  )}
                </div>
              )}

              <div className="flex space-x-3">
                <button
                  onClick={handleDisable}
                  className="flex-1 px-4 py-2 bg-red-100 text-red-700 rounded-md hover:bg-red-200 transition-colors"
                >
                  Unpublish
                </button>
                <button
                  onClick={handleClose}
                  className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 transition-colors"
                >
                  Done
                </button>
              </div>
            </div>
          )}

          {currentStep === 'disabling' && (
            <div className="space-y-6">
              <div className="text-center">
                <div className="mx-auto w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mb-4">
                  <Loader2 className="h-8 w-8 text-red-600 animate-spin" />
                </div>
                <h4 className="font-medium text-gray-900 mb-2">Unpublishing agent</h4>
                <p className="text-sm text-gray-600">Taking your agent offline...</p>
              </div>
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
