import { AlertCircle, Check, Code, Copy, ExternalLink, Globe, Loader2, Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import ReactDOM from 'react-dom';

import api from '../../../hooks/api';
import { useDomainSetup, type RemoteAccessResult } from '../../../hooks/useDomainSetup';
import { useUserContext } from '../../../hooks/useUser';
import { AgentConfig } from '../../../shared/types/agent-types';
import { useAgentStatusStore } from '../../../stores/agentStatusStore';
import { useAgentStore } from '../../../stores/agentStore';
import { copyToClipboard, truncateUrl } from '../../../utils/urlUtils';
import { FlexibleTabs } from '../../../components/universal/FlexibleTabs';
import { GradientButton } from '../../../components/universal/GradientButton';
import { UpgradePlanDialog } from '../../../components/universal/UpgradePlanDialog';
import { ApiKeyGenerator } from '../../../components/agents/ApiKeyGenerator';
import { AnthropicTab, OpenAITab } from './tabs/remote-access';

interface SecureRemoteModalProps {
  agent: AgentConfig;
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

type ModalStep = 'confirm' | 'setting-up' | 'success' | 'error' | 'disable-confirm' | 'disabling';

type CompanyTab = 'anthropic' | 'openai';
type ImplementationType = 'website' | 'sdk';

export function SecureRemoteModal({ agent, isOpen, onClose, onSuccess }: SecureRemoteModalProps) {
  const [currentStep, setCurrentStep] = useState<ModalStep>('confirm');
  const [remoteAccessResult, setRemoteAccessResult] = useState<RemoteAccessResult | null>(null);
  const [activeCompanyTab, setActiveCompanyTab] = useState<CompanyTab>('anthropic');
  const [activeImplementation, setActiveImplementation] = useState<ImplementationType>('website');
  const [pollingTempUrl, setPollingTempUrl] = useState(false);

  // Get user subscription info to determine if they should see trycloudflare URL or permanent domain
  const { subscription } = useUserContext();

  // Get agent status from store
  const agentStatus = useAgentStatusStore(state =>
    agent?.id ? state.getAgentStatus(agent.id) : null
  );
  const { isOnline, lastHeartbeat, remoteAccessEnabled, remoteAccessDomain, trycloudflareUrl } = agentStatus || {
    isOnline: false,
    lastHeartbeat: null,
    remoteAccessEnabled: false,
    remoteAccessDomain: null,
    trycloudflareUrl: null
  };

  // Replace the old startMonitoring/stopMonitoring functions with store operations
  const startMonitoring = useCallback(() => {
    if (agent?.id) {
      useAgentStatusStore.getState().refreshAgent(agent.id);
    }
  }, [agent?.id]); // Remove agentStatusStore from deps - Zustand stores are stable

  const stopMonitoring = useCallback(() => {
    // No specific action needed - the store handles its own state
  }, []);

  const { setAgentRemoteAccess, refreshAgents } = useAgentStore();
  const {
    setupRemoteAccess,
    unpublishRemoteAccess,
    reset: resetDomainSetup,
    status: domainStatus,
    progress,
    statusMessage,
    error,
  } = useDomainSetup(agent?.id);

  // Poll for temporary cloudflare URL
  const pollForTempUrl = useCallback(async (agentId: string) => {
    if (pollingTempUrl) return; // Already polling

    setPollingTempUrl(true);
    console.log(`🔄 [Modal] Starting polling for temp URL for agent: ${agentId}`);

    const maxAttempts = 12; // 12 attempts = ~60 seconds (12 * 5sec)
    let attempts = 0;

    const poll = async (): Promise<void> => {
      if (attempts >= maxAttempts) {
        console.log(`⏰ [Modal] Polling timeout for agent: ${agentId}`);
        setPollingTempUrl(false);
        return;
      }

      attempts++;

      try {
        const response = await api.call<{
          success: boolean;
          trycloudflareUrl: string | null;
          isActive: boolean;
          tunnelStatus: string | null;
          message: string;
        }>({
          method: 'GET',
          path: `/remote-access/agent/${agentId}/temp-url`
        });

        if (response.success && response.trycloudflareUrl) {
          console.log(`✅ [Modal] Got temp URL for ${agentId}: ${response.trycloudflareUrl}`);
          // Force re-render by updating the status service hook
          if (agentId) {
            useAgentStatusStore.getState().refreshAgent(agentId);
          }
          setPollingTempUrl(false);

          // Transition to success state for free tier users
          setCurrentStep('success');
          // Update agent store with remote access state (for free tier, we may not have remoteAccessResult)
          if (agent) {
            // For free users, we don't have a permanent domain, but we mark as enabled
            setAgentRemoteAccess(agent.id, true, undefined, undefined);
          }
          onSuccess?.();
          return;
        }

        console.log(`⏳ [Modal] Still waiting for temp URL... attempt ${attempts}/${maxAttempts}`);

        // Continue polling
        setTimeout(poll, 5000); // Wait 5 seconds before next attempt
      } catch (error) {
        console.error(`❌ [Modal] Error polling for temp URL:`, error);
        setTimeout(poll, 5000); // Continue polling even on error
      }
    };

    // Start polling
    poll();
  }, [pollingTempUrl, agent, setAgentRemoteAccess, onSuccess]);

  // Early return if agent is not provided
  if (!agent) {
    return null;
  }

  useEffect(() => {
    if (!isOpen) {
      resetDomainSetup();
      // No need to explicitly stop monitoring - store handles its own state
    } else {
      // Determine initial step based on remote access status from the separate store
      if (remoteAccessEnabled) {
        setCurrentStep('success');
        // Set up existing remote access result
        if (remoteAccessDomain) {
          setRemoteAccessResult({
            domain: remoteAccessDomain,
            subdomain: remoteAccessDomain.split('.')[0],
            publicKey: '', // We don't store public key, but it's not needed for display
          });
        }
        if (agent?.id) {
          useAgentStatusStore.getState().refreshAgent(agent.id);
        }
      } else {
        setCurrentStep('confirm');
      }
    }
  }, [isOpen, remoteAccessEnabled, remoteAccessDomain, resetDomainSetup]);

  useEffect(() => {
    if (domainStatus === 'idle') {
      return;
    }

    if (domainStatus === 'running') {
      setCurrentStep('setting-up');
      return;
    }

    if (domainStatus === 'success') {
      if (agent?.id) {
        useAgentStatusStore.getState().refreshAgent(agent.id);
      }
      const timer = setTimeout(() => {
        // For free tier users, start polling but stay in setting-up state
        if (subscription.tier === 'free') {
          if (agent?.id) {
            useAgentStatusStore.getState().refreshAgent(agent.id);
          }
          pollForTempUrl(agent.id);
          // Stay in setting-up state - pollForTempUrl will change to success when done
        } else {
          // For paid tier users, go to success immediately
          setCurrentStep('success');
          // Update agent store with remote access state
          if (remoteAccessResult && agent) {
            setAgentRemoteAccess(agent.id, true, remoteAccessResult.domain, remoteAccessResult.publicKey);
          }
          onSuccess?.();
        }
      }, 1000);

      return () => {
        clearTimeout(timer);
      };
    }

    if (domainStatus === 'error') {
      setCurrentStep('error');
      // No longer need polling - store fetches fresh data when needed
    }
  }, [domainStatus, onSuccess, remoteAccessResult, agent, setAgentRemoteAccess, subscription.tier, pollForTempUrl]);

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
      // Call backend API to unpublish the agent
      const success = await unpublishRemoteAccess();

      if (success) {
        // Update local store after successful API call
        setAgentRemoteAccess(agent.id, false);

        // Refresh agents from backend to ensure state consistency
        await refreshAgents();

        // Stop monitoring since agent is no longer published
        // No longer need polling - store fetches fresh data when needed

        // Close the modal
        onClose();
      } else {
        // If unpublish failed, show error state
        setCurrentStep('error');
      }
    } catch (error) {
      console.error('Failed to disable remote access:', error);
      setCurrentStep('error');
    }
  }, [agent.id, unpublishRemoteAccess, setAgentRemoteAccess, refreshAgents, onClose]);

  const handleClose = useCallback(() => {
    if (currentStep === 'setting-up') return; // Prevent closing during setup
    resetDomainSetup();
    onClose();
  }, [currentStep, onClose, resetDomainSetup]);


  if (!isOpen) return null;

  return ReactDOM.createPortal(
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
      onClick={handleClose}
    >
      <div
        className="bg-white dark:bg-neutral-800 rounded-xl shadow-xl w-[720px] max-w-[95vw] max-h-[90vh] overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="relative pt-6 pl-6 pr-6 dark:border-neutral-700">
          <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
            {currentStep === 'success' || remoteAccessEnabled ? agent.name || agent.id : 'Publish Agent'}
          </h2>
          <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
            {remoteAccessEnabled
              ? 'Your agent is now securely published and accessible by any LLM.'
              : 'Create a secure tunnel to your agent and make it accessible to external LLM providers via MCP protocol.'
            }
          </p>
          {currentStep !== 'setting-up' && (
            <button
              onClick={handleClose}
              className="absolute top-4 right-4 p-2 rounded-md hover:bg-neutral-100 dark:hover:bg-neutral-700 text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Content */}
        <div className="bg-neutral-50 dark:bg-neutral-900/50 p-6 max-h-[calc(90vh-160px)] overflow-y-auto">
          {currentStep === 'confirm' && (
            <div className="space-y-4">
              {subscription.tier === 'free' && (
              <div className="p-4 bg-blue-50 rounded-lg border border-blue-200">
                <div className="flex items-start space-x-3">
                  <Sparkles className="h-5 w-5 text-blue-600 mt-0.5 flex-shrink-0" />
                  <div>
                    <h4 className="font-medium text-blue-900 mb-1">Free Plan - Temporary Endpoint</h4>
                    <p className="text-sm text-blue-800 mb-2">
                      Your agent will be published with a temporary endpoint.
                      Upgrade for a permanent domain.
                    </p>
                    <GradientButton
                      variant="secondary"
                      size="sm"
                      className="text-xs"
                    >
                      Learn about Paid Plans →
                    </GradientButton>
                  </div>
                </div>
              </div>
            )}

              <div className="space-y-2 text-sm text-neutral-600 dark:text-neutral-400">
                <div className="flex items-center space-x-2">
                  <Check className="h-4 w-4 text-green-500" />
                  <span>Creates a secure tunnel to your computer</span>
                </div>
                <div className="flex items-center space-x-2">
                  <Check className="h-4 w-4 text-green-500" />
                  <span>Guarded by OAuth and API Key</span>
                </div>
                <div className="flex items-center space-x-2">
                  <Check className="h-4 w-4 text-green-500" />
                  <span>Creates an MCP compliant server</span>
                </div>
              </div>

              <div className="flex space-x-3 pt-4">
                <button
                  onClick={handleClose}
                  className="flex-1 px-4 py-2 border border-neutral-300 dark:border-neutral-600 rounded-md text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-700 transition-colors"
                >
                  Cancel
                </button>
                <GradientButton
                  onClick={handleEnableRemote}
                  disabled={domainStatus === 'running'}
                  variant="light"
                  className="flex-1 shine-button"
                  size="md"
                >
                  {domainStatus === 'running' ? 'Publishing...' : 'Publish'}
                </GradientButton>
              </div>
            </div>
          )}

          {currentStep === 'setting-up' && (
            <div className="space-y-6">
              <div className="text-center">
                <div className="mx-auto w-16 h-16 bg-blue-100 dark:bg-blue-900/20 rounded-full flex items-center justify-center mb-4">
                  <Loader2 className="h-8 w-8 text-blue-600 dark:text-blue-400 animate-spin" />
                </div>
                <h4 className="font-medium text-neutral-900 dark:text-neutral-100 mb-2">Publishing agent</h4>
                <p className="text-sm text-neutral-600 dark:text-neutral-400">
                  {subscription.tier === 'free' && pollingTempUrl
                    ? 'Generating temporary endpoint...'
                    : 'This may take a few moments...'
                  }
                </p>
              </div>

              <div className="space-y-3">
                <div className="flex justify-between text-sm">
                  <span className="text-neutral-600 dark:text-neutral-400">Progress</span>
                  <span className="text-neutral-900 dark:text-neutral-100">{progress}%</span>
                </div>
                <div className="w-full bg-neutral-200 dark:bg-neutral-700 rounded-full h-2">
                  <div
                    className="bg-blue-600 dark:bg-blue-500 h-2 rounded-full transition-all duration-500"
                    style={{ width: `${progress}%` }}
                  />
                </div>
                {statusMessage && (
                  <p className="text-xs text-neutral-500 dark:text-neutral-400 text-center">{statusMessage}</p>
                )}
              </div>
            </div>
          )}

          {currentStep === 'success' && (
            <div className="space-y-6">
              {/* MCP Endpoint Section - shown for all users after success */}
              {(() => {
                // Determine which URL to show and styling based on user plan and available data
                const displayUrl = subscription.tier === 'free' && trycloudflareUrl
                  ? `https://${trycloudflareUrl}`
                  : subscription.tier !== 'free' && remoteAccessResult
                  ? `https://${remoteAccessResult.domain}`
                  : subscription.tier !== 'free' && remoteAccessDomain
                  ? `https://${remoteAccessDomain}`
                  : trycloudflareUrl
                  ? `https://${trycloudflareUrl}`
                  : null;

                const isTemporary = subscription.tier === 'free' && trycloudflareUrl;

                // Define styling based on whether endpoint is temporary or persistent
                const bgColor = isTemporary ? 'bg-yellow-50' : 'bg-blue-50';
                const borderColor = isTemporary ? 'border-yellow-200' : 'border-blue-200';
                const iconColor = isTemporary ? 'text-yellow-600' : 'text-blue-600';
                const titleColor = isTemporary ? 'text-yellow-900' : 'text-blue-900';
                const buttonBg = isTemporary ? 'bg-yellow-100' : 'bg-blue-100';
                const buttonText = isTemporary ? 'text-yellow-700' : 'text-blue-700';
                const urlBg = isTemporary ? 'bg-yellow-100' : 'bg-blue-100';
                const urlText = isTemporary ? 'text-yellow-800' : 'text-blue-800';
                const descText = isTemporary ? 'text-yellow-600' : 'text-blue-600';

                const endpointTitle = isTemporary ? 'Temporary MCP Endpoint' : 'MCP Endpoint';
                const description = isTemporary
                  ? 'This endpoint is temporary and will change when your agent restarts.'
                  : 'Your persistent MCP endpoint for external integrations.';

                return displayUrl ? (
                  <div className="space-y-4">
                    <div className={`p-4 ${bgColor} rounded-lg border ${borderColor}`}>
                      <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center space-x-2">
                          <Globe className={`h-4 w-4 ${iconColor}`} />
                          <span className={`text-sm font-medium ${titleColor}`}>
                            {endpointTitle}
                          </span>
                          {isTemporary && (
                            <UpgradePlanDialog
                              currentTier={subscription.tier}
                              size="sm"
                              variant="primary-light"
                              className="text-xs shine-button"
                            >
                              Upgrade Plan
                            </UpgradePlanDialog>
                          )}
                        </div>
                        <div className="flex items-center space-x-2">
                          <button
                            onClick={() => copyToClipboard(displayUrl)}
                            className={`px-2 py-1 text-xs ${buttonBg} ${buttonText} rounded hover:opacity-80 transition-colors`}
                            title="Copy MCP URL"
                          >
                            <Copy className="h-3 w-3 inline mr-1" />
                            Copy
                          </button>
                          <button
                            onClick={() => window.open(displayUrl, '_blank')}
                            className={`px-2 py-1 text-xs ${buttonBg} ${buttonText} rounded hover:opacity-80 transition-colors`}
                            title="Open in browser"
                          >
                            <ExternalLink className="h-3 w-3 inline mr-1" />
                            Visit
                          </button>
                        </div>
                      </div>
                      <div
                        className={`px-3 py-2 rounded font-mono text-sm cursor-pointer hover:opacity-80 transition-colors ${urlBg} ${urlText}`}
                        onClick={() => copyToClipboard(displayUrl)}
                        title={`Click to copy: ${displayUrl}`}
                      >
                        <span>
                          {truncateUrl(displayUrl, 50)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between mt-3">
                        <p className={`text-xs ${descText}`}>
                          {description}
                        </p>
                        <ApiKeyGenerator
                          agentId={agent.id}
                          variant="compact"
                          autoGenerateName={true}
                          defaultKeyName={`MCP Endpoint Key - ${new Date().toLocaleDateString()}`}
                          showFullForm={false}
                        />
                      </div>
                    </div>
                  </div>
                ) : null;
              })()}

              {/* Show endpoint information based on user plan and available data */}
              {(remoteAccessResult || trycloudflareUrl || subscription.tier === 'free') && (
                <div className="space-y-4">
                  {/* Show upgrade prompt for free users */}


                  {/* Company Tabs */}
                  <FlexibleTabs
                    tabs={[
                      {
                        id: 'anthropic',
                        name: 'Anthropic',
                        icon: <img src="/anthropic.png" alt="Anthropic" className="w-5 h-5 rounded" />,
                      },
                      {
                        id: 'openai',
                        name: 'OpenAI',
                        icon: <img src="/chat-gpt.png" alt="OpenAI" className="w-5 h-5 rounded" />,
                      },
                    ]}
                    activeTab={activeCompanyTab}
                    onTabChange={tabId => setActiveCompanyTab(tabId as CompanyTab)}
                    variant="pills"
                  />

                  {/* Implementation Pills */}
                  <div className="flex gap-2">
                    <button
                      onClick={() => setActiveImplementation('website')}
                      className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
                        activeImplementation === 'website'
                          ? 'bg-blue-100 text-blue-700'
                          : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                      }`}
                    >
                      <Globe className="h-3 w-3" />
                      Website
                    </button>
                    <button
                      onClick={() => setActiveImplementation('sdk')}
                      className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
                        activeImplementation === 'sdk'
                          ? 'bg-blue-100 text-blue-700'
                          : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                      }`}
                    >
                      <Code className="h-3 w-3" />
                      SDK
                    </button>
                  </div>

                  {/* Content based on company + implementation */}
                  <div className="border border-gray-200 rounded-lg p-4">
                    {(() => {
                      // Determine which URL to show based on user plan and available data
                      const displayUrl = subscription.tier === 'free' && trycloudflareUrl
                        ? `https://${trycloudflareUrl}`
                        : subscription.tier !== 'free' && remoteAccessResult
                        ? `https://${remoteAccessResult.domain}`
                        : subscription.tier !== 'free' && remoteAccessDomain
                        ? `https://${remoteAccessDomain}`
                        : trycloudflareUrl
                        ? `https://${trycloudflareUrl}`
                        : null;

                      const isTemporary = subscription.tier === 'free' && trycloudflareUrl;

                      const tabProps = {
                        agent,
                        displayUrl,
                        isTemporary,
                        activeImplementation,
                        subscription,
                        remoteAccessResult,
                        remoteAccessDomain,
                        trycloudflareUrl,
                        copyToClipboard,
                        truncateUrl,
                      };

                      return (
                        <>
                          {activeCompanyTab === 'anthropic' && <AnthropicTab {...tabProps} />}
                          {activeCompanyTab === 'openai' && <OpenAITab {...tabProps} />}
                        </>
                      );
                    })()}
                  </div>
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

            </div>
          )}

          {currentStep === 'disabling' && (
            <div className="space-y-6">
              <div className="text-center">
                <div className="mx-auto w-16 h-16 bg-red-100 dark:bg-red-900/20 rounded-full flex items-center justify-center mb-4">
                  <Loader2 className="h-8 w-8 text-red-600 dark:text-red-400 animate-spin" />
                </div>
                <h4 className="font-medium text-neutral-900 dark:text-neutral-100 mb-2">Unpublishing agent</h4>
                <p className="text-sm text-neutral-600 dark:text-neutral-400">Taking your agent offline...</p>
              </div>
            </div>
          )}

          {currentStep === 'error' && (
            <div className="space-y-4">
              <div className="text-center">
                <div className="mx-auto w-16 h-16 bg-red-100 dark:bg-red-900/20 rounded-full flex items-center justify-center mb-4">
                  <AlertCircle className="h-8 w-8 text-red-600 dark:text-red-400" />
                </div>
                <h4 className="font-medium text-neutral-900 dark:text-neutral-100 mb-2">
                  {error?.includes('Rate limited') ? 'Rate limited' : 'Setup failed'}
                </h4>
                <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-4">
                  {error?.includes('Rate limited')
                    ? 'Too many requests have been made recently. Please wait before trying again to avoid overloading the verification service.'
                    : error?.includes('Registration failed')
                    ? 'The domain registration service is temporarily unavailable. This usually resolves quickly.'
                    : error?.includes('Tunnel setup failed')
                    ? 'Your agent was published successfully, but the tunnel connection failed. You can try refreshing or the tunnel may reconnect automatically.'
                    : error || 'An unexpected error occurred while setting up remote access.'
                  }
                </p>
                {error?.includes('Rate limited') && (
                  <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-md p-3 mb-4">
                    <p className="text-xs text-blue-700 dark:text-blue-300">
                      💡 <strong>Tip:</strong> Rate limiting protects the service from overload.
                      The wait time increases with repeated attempts, so waiting longer before retrying helps.
                    </p>
                  </div>
                )}
              </div>

              <div className="flex space-x-3">
                <button
                  onClick={handleClose}
                  className="flex-1 px-4 py-2 border border-neutral-300 dark:border-neutral-600 rounded-md text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-700 transition-colors"
                >
                  Cancel
                </button>
                <GradientButton
                  onClick={handleRetry}
                  variant="light"
                  className="flex-1 shine-button"
                  size="md"
                >
                  Try Again
                </GradientButton>
              </div>
            </div>
          )}
        </div>

        {/* Footer - only show for success step */}
        {currentStep === 'success' && (
          <div className="p-6 border-t border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800">
            <div className="flex space-x-3">
              <button
                onClick={handleDisable}
                className="px-4 py-2 text-sm font-medium text-neutral-700 dark:text-neutral-300 bg-neutral-100 dark:bg-neutral-700 hover:bg-neutral-200 dark:hover:bg-neutral-600 rounded-lg transition-colors"
              >
                Unpublish
              </button>
              <GradientButton
                onClick={handleClose}
                variant="light"
                className="flex-1 shine-button"
                size="md"
              >
                Done
              </GradientButton>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
