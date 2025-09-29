import { AlertCircle, Check, Code, Globe, Loader2, Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import ReactDOM from 'react-dom';

import { FlexibleTabs } from '../../../../components/universal/FlexibleTabs';
import { GradientButton } from '../../../../components/universal/GradientButton';
import { TabContent } from '../../../../components/universal/TabContent';
import { UpgradePlanDialog } from '../../../../components/universal/UpgradePlanDialog';
import api from '../../../../hooks/api';
import { useDomainSetup, type RemoteAccessResult } from '../../../../hooks/useDomainSetup';
import { useUserContext } from '../../../../hooks/useUser';
import { useAgentStatusStore } from '../../../../stores/agentStatusStore';
import { useAgentStore } from '../../../../stores/agentStore';
import { copyToClipboard, truncateUrl } from '../../../../utils/urlUtils';
import { AgentConfig } from '../../../shared/types/agent-types';
import { AnthropicTab, OpenAITab } from './remote-access-modal';

interface RemoteAccessModalProps {
  agent: AgentConfig;
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

type ModalStep = 'confirm' | 'setting-up' | 'success' | 'error' | 'disable-confirm' | 'disabling';

type CompanyTab = 'anthropic' | 'openai';
type ImplementationType = 'website' | 'sdk';

export function RemoteAccessModal({ agent, isOpen, onClose, onSuccess }: RemoteAccessModalProps) {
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
        if (!subscription.tier || subscription.tier === 'free') {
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
    if (!agent?.id) return;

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
  }, [agent?.id, unpublishRemoteAccess, setAgentRemoteAccess, refreshAgents, onClose]);

  const handleClose = useCallback(() => {
    if (currentStep === 'setting-up') return; // Prevent closing during setup
    resetDomainSetup();
    onClose();
  }, [currentStep, onClose, resetDomainSetup]);

  // Early returns after all hooks
  if (!agent || !isOpen) {
    return null;
  }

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
        <div className="max-h-[calc(90vh-160px)] overflow-y-auto">
          {currentStep === 'confirm' && (
            <div className="space-y-4">
              {(!subscription.tier || subscription.tier === 'free') && (
              <div className="mx-6 mt-6 p-4 bg-blue-50 rounded-lg border border-blue-200">
                <div className="flex items-start space-x-3">
                  <Sparkles className="h-5 w-5 text-blue-600 mt-0.5 flex-shrink-0" />
                  <div>
                    <h4 className="font-medium text-blue-900 mb-1">Free Plan - Temporary Endpoint</h4>
                    <p className="text-sm text-blue-800 mb-2">
                      Your agent will be published with a temporary endpoint.
                      Upgrade for a permanent domain.
                    </p>
                    <UpgradePlanDialog
                      currentTier={subscription.tier}
                      variant="primary-light"
                      size="sm"
                      className="text-xs shine-button"
                    >
                      Learn about Paid Plans →
                    </UpgradePlanDialog>
                  </div>
                </div>
              </div>
            )}

              <div className="mx-6 pb-6 space-y-2 text-sm text-neutral-600 dark:text-neutral-400">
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
            </div>
          )}

          {currentStep === 'setting-up' && (
            <div className="p-6 space-y-6">
              <div className="text-center">
                <div className="mx-auto w-16 h-16 bg-blue-100 dark:bg-blue-900/20 rounded-full flex items-center justify-center mb-4">
                  <Loader2 className="h-8 w-8 text-blue-600 dark:text-blue-400 animate-spin" />
                </div>
                <h4 className="font-medium text-neutral-900 dark:text-neutral-100 mb-2">Publishing agent</h4>
                <p className="text-sm text-neutral-600 dark:text-neutral-400">
                  {(!subscription.tier || subscription.tier === 'free') && pollingTempUrl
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
            <>
              {/* Show endpoint information based on user plan and available data */}
              {(remoteAccessResult || trycloudflareUrl || !subscription.tier || subscription.tier === 'free') && (
                <TabContent className="space-y-0">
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

                  {/* Content based on company + implementation */}
                  <div className="p-4 space-y-4">
                    {/* Implementation Pills */}
                    <div className="flex gap-2 overflow-x-auto scrollbar-hide whitespace-nowrap">
                      <button
                        onClick={() => setActiveImplementation('website')}
                        className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium transition-colors flex-shrink-0 whitespace-nowrap ${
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
                        className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium transition-colors flex-shrink-0 whitespace-nowrap ${
                          activeImplementation === 'sdk'
                            ? 'bg-blue-100 text-blue-700'
                            : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                        }`}
                      >
                        <Code className="h-3 w-3" />
                        SDK
                      </button>
                    </div>
                    {(() => {
                      // Determine which URL to show based on subscription tier
                      let displayUrl: string | null = null;
                      let isTemporary = false;

                      if (!subscription.tier || subscription.tier === 'free') {
                        // Free tier or unauthenticated users: Show temporary cloudflare URL
                        if (trycloudflareUrl) {
                          displayUrl = `https://${trycloudflareUrl}`;
                          isTemporary = true;
                        }
                      } else {
                        // Paid tier: Show stable domain if available, fallback to temporary URL
                        if (remoteAccessResult?.domain) {
                          displayUrl = `https://${remoteAccessResult.domain}`;
                          isTemporary = false;
                        }
                        else if (remoteAccessDomain && remoteAccessDomain.includes('.aglit.ai')) {
                          displayUrl = `https://${remoteAccessDomain}`;
                          isTemporary = false;
                        }
                        else if (trycloudflareUrl) {
                          displayUrl = `https://${trycloudflareUrl}`;
                          isTemporary = true;
                        }
                      }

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
                </TabContent>
              )}

              {isOnline && (
                <div className="px-6 pb-6">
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
                </div>
              )}
            </>
          )}

          {currentStep === 'disabling' && (
            <div className="p-6 space-y-6">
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
            <div className="p-6 space-y-4">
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

        {/* Footer */}
        {currentStep === 'confirm' && (
          <div className="p-6 border-t border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800">
            <div className="flex justify-end">
              <GradientButton
                onClick={handleEnableRemote}
                disabled={domainStatus === 'running'}
                variant="primary"
                className="shine-button"
                size="md"
              >
                {domainStatus === 'running' ? 'Publishing...' : 'Publish'}
              </GradientButton>
            </div>
          </div>
        )}
        {currentStep === 'success' && (
          <div className="p-6 border-t border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800">
            <div className="flex justify-end">
              <button
                onClick={handleDisable}
                className="px-4 py-2 text-sm font-medium text-neutral-700 dark:text-neutral-300 bg-neutral-100 dark:bg-neutral-700 hover:bg-neutral-200 dark:hover:bg-neutral-600 rounded-lg transition-colors"
              >
                Unpublish
              </button>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
