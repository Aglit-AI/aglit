import { AlertCircle, Check, Code, Globe, Loader2, Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import ReactDOM from 'react-dom';

import { FlexibleTabs } from '../universal/FlexibleTabs';
import { GradientButton } from '../universal/GradientButton';
import { TabContent } from '../universal/TabContent';
import { UpgradePlanDialog } from '../universal/UpgradePlanDialog';
import api from '../../hooks/api';
import { useDomainSetup, type RemoteAccessResult } from '../../hooks/useDomainSetup';
import { useUserContext } from '../../hooks/useUser';
import { useAgentStatusStore } from '../../stores/agentStatusStore';
import { useAgentStore } from '../../stores/agentStore';
import { copyToClipboard, truncateUrl } from '../../utils/urlUtils';
import { AgentConfig } from '../../../shared/types/agent-types';
import { AnthropicTab, OpenAITab } from '../../pages/agent/components/tabs/remote-access-modal';

interface AgentPublishModalProps {
  agent: AgentConfig;
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

type ModalStep = 'confirm' | 'setting-up' | 'success' | 'error' | 'disable-confirm' | 'disabling';
type MainTab = 'local' | 'remote';
type Provider = 'claude' | 'claude-desktop' | 'claude-code' | 'chatgpt' | 'codex';
type CompanyTab = 'anthropic' | 'openai';
type ImplementationType = 'website' | 'sdk';

export function AgentPublishModal({ agent, isOpen, onClose, onSuccess }: AgentPublishModalProps) {
  // Main tab state
  const [activeMainTab, setActiveMainTab] = useState<MainTab>('local');

  // Local tab state
  const [activeProvider, setActiveProvider] = useState<Provider>('claude');
  const [claudeConfigStatus, setClaudeConfigStatus] = useState<'idle' | 'configuring' | 'success' | 'error'>('idle');
  const [claudeDesktopConfigStatus, setClaudeDesktopConfigStatus] = useState<'idle' | 'configuring' | 'success' | 'error'>('idle');
  const [claudeCodeConfigStatus, setClaudeCodeConfigStatus] = useState<'idle' | 'configuring' | 'success' | 'error'>('idle');
  const [chatgptConfigStatus, setChatgptConfigStatus] = useState<'idle' | 'configuring' | 'success' | 'error'>('idle');
  const [codexConfigStatus, setCodexConfigStatus] = useState<'idle' | 'configuring' | 'success' | 'error'>('idle');
  const [localInstructions, setLocalInstructions] = useState<string>('');

  // Remote tab state
  const [currentStep, setCurrentStep] = useState<ModalStep>('confirm');
  const [remoteAccessResult, setRemoteAccessResult] = useState<RemoteAccessResult | null>(null);
  const [activeCompanyTab, setActiveCompanyTab] = useState<CompanyTab>('anthropic');
  const [activeImplementation, setActiveImplementation] = useState<ImplementationType>('website');
  const [pollingTempUrl, setPollingTempUrl] = useState(false);

  // Get user subscription info
  const { subscription } = useUserContext();

  // Get agent status from store
  const agentStatus = useAgentStatusStore(state =>
    agent?.id ? state.getAgentStatus(agent.id) : null
  );
  const { isOnline, lastHeartbeat, remoteAccessEnabled, remoteAccessDomain, tunnelUrl } = agentStatus || {
    isOnline: false,
    lastHeartbeat: null,
    remoteAccessEnabled: false,
    remoteAccessDomain: null,
    tunnelUrl: null
  };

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

  // Local provider enable handlers
  const handleEnableForClaude = useCallback(async () => {
    setClaudeConfigStatus('configuring');
    try {
      const response = await api.call({
        method: 'POST',
        path: '/configure-claude-desktop',
        body: { agentId: agent.id }
      });

      if (response.success) {
        setClaudeConfigStatus('success');
      } else {
        setClaudeConfigStatus('error');
      }
    } catch (error) {
      console.error('Failed to configure Claude:', error);
      setClaudeConfigStatus('error');
    }
  }, [agent.id]);

  const handleEnableForClaudeDesktop = useCallback(async () => {
    setClaudeDesktopConfigStatus('configuring');
    try {
      // Similar to Claude but for Desktop version
      const response = await api.call({
        method: 'POST',
        path: '/configure-claude-desktop',
        body: { agentId: agent.id, variant: 'desktop' }
      });

      if (response.success) {
        setClaudeDesktopConfigStatus('success');
      } else {
        setClaudeDesktopConfigStatus('error');
      }
    } catch (error) {
      console.error('Failed to configure Claude Desktop:', error);
      setClaudeDesktopConfigStatus('error');
    }
  }, [agent.id]);

  const handleEnableForClaudeCode = useCallback(async () => {
    setClaudeCodeConfigStatus('configuring');
    try {
      // Similar to Claude but for Code version
      const response = await api.call({
        method: 'POST',
        path: '/configure-claude-code',
        body: { agentId: agent.id }
      });

      if (response.success) {
        setClaudeCodeConfigStatus('success');
      } else {
        setClaudeCodeConfigStatus('error');
      }
    } catch (error) {
      console.error('Failed to configure Claude Code:', error);
      setClaudeCodeConfigStatus('error');
    }
  }, [agent.id]);

  const handleEnableForChatGPT = useCallback(async () => {
    setChatgptConfigStatus('configuring');
    try {
      const response = await api.call({
        method: 'POST',
        path: '/generate-chatgpt-instructions',
        body: { agentId: agent.id }
      });

      if (response.success && response.instructions) {
        setLocalInstructions(response.instructions);
        setChatgptConfigStatus('success');
      } else {
        setChatgptConfigStatus('error');
      }
    } catch (error) {
      console.error('Failed to generate ChatGPT instructions:', error);
      setChatgptConfigStatus('error');
    }
  }, [agent.id]);

  const handleEnableForCodex = useCallback(async () => {
    setCodexConfigStatus('configuring');
    try {
      const response = await api.call({
        method: 'POST',
        path: '/configure-codex',
        body: { agentId: agent.id }
      });

      if (response.success) {
        setCodexConfigStatus('success');
      } else {
        setCodexConfigStatus('error');
      }
    } catch (error) {
      console.error('Failed to configure Codex:', error);
      setCodexConfigStatus('error');
    }
  }, [agent.id]);

  // Remote access handlers (existing logic from RemoteAccessModal)
  const startMonitoring = useCallback(() => {
    if (agent?.id) {
      useAgentStatusStore.getState().refreshAgent(agent.id);
    }
  }, [agent?.id]);

  const pollForTempUrl = useCallback(async (agentId: string) => {
    if (pollingTempUrl) return;

    setPollingTempUrl(true);
    console.log(`🔄 [Modal] Starting polling for temp URL for agent: ${agentId}`);

    const maxAttempts = 12;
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
          tunnelUrl: string | null;
          isActive: boolean;
          tunnelStatus: string | null;
          message: string;
        }>({
          method: 'GET',
          path: `/remote-access/agent/${agentId}/temp-url`
        });

        if (response.success && response.tunnelUrl) {
          console.log(`✅ [Modal] Got temp URL for ${agentId}: ${response.tunnelUrl}`);
          if (agentId) {
            useAgentStatusStore.getState().refreshAgent(agentId);
          }
          setPollingTempUrl(false);
          setCurrentStep('success');
          if (agent) {
            setAgentRemoteAccess(agent.id, true, undefined, undefined);
          }
          onSuccess?.();
          return;
        }

        console.log(`⏳ [Modal] Still waiting for temp URL... attempt ${attempts}/${maxAttempts}`);
        setTimeout(poll, 5000);
      } catch (error) {
        console.error(`❌ [Modal] Error polling for temp URL:`, error);
        setTimeout(poll, 5000);
      }
    };

    poll();
  }, [pollingTempUrl, agent, setAgentRemoteAccess, onSuccess]);

  useEffect(() => {
    if (!isOpen) {
      resetDomainSetup();
      // Reset local states
      setClaudeConfigStatus('idle');
      setClaudeDesktopConfigStatus('idle');
      setClaudeCodeConfigStatus('idle');
      setChatgptConfigStatus('idle');
      setCodexConfigStatus('idle');
      setLocalInstructions('');
    } else {
      if (remoteAccessEnabled) {
        setActiveMainTab('remote');
        setCurrentStep('success');
        if (remoteAccessDomain) {
          setRemoteAccessResult({
            domain: remoteAccessDomain,
            subdomain: remoteAccessDomain.split('.')[0],
            publicKey: '',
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
    if (domainStatus === 'idle') return;

    if (domainStatus === 'running') {
      setCurrentStep('setting-up');
      return;
    }

    if (domainStatus === 'success') {
      if (agent?.id) {
        useAgentStatusStore.getState().refreshAgent(agent.id);
      }
      const timer = setTimeout(() => {
        if (!subscription.tier || subscription.tier === 'free') {
          if (agent?.id) {
            useAgentStatusStore.getState().refreshAgent(agent.id);
          }
          pollForTempUrl(agent.id);
        } else {
          setCurrentStep('success');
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
      const success = await unpublishRemoteAccess();

      if (success) {
        setAgentRemoteAccess(agent.id, false);
        await refreshAgents();
        onClose();
      } else {
        setCurrentStep('error');
      }
    } catch (error) {
      console.error('Failed to disable remote access:', error);
      setCurrentStep('error');
    }
  }, [agent?.id, unpublishRemoteAccess, setAgentRemoteAccess, refreshAgents, onClose]);

  const handleClose = useCallback(() => {
    if (activeMainTab === 'remote' && currentStep === 'setting-up') return;
    resetDomainSetup();
    onClose();
  }, [activeMainTab, currentStep, onClose, resetDomainSetup]);

  if (!agent || !isOpen) {
    return null;
  }

  const getProviderIcon = (provider: Provider) => {
    switch (provider) {
      case 'claude':
        return <span className="inline-flex items-center justify-center w-5 h-5 rounded bg-orange-100 dark:bg-orange-900/20 text-orange-600 dark:text-orange-400 text-[10px] font-bold">C</span>;
      case 'claude-desktop':
        return <span className="inline-flex items-center justify-center w-5 h-5 rounded bg-orange-100 dark:bg-orange-900/20 text-orange-600 dark:text-orange-400 text-[10px] font-bold">CD</span>;
      case 'claude-code':
        return <span className="inline-flex items-center justify-center w-5 h-5 rounded bg-purple-100 dark:bg-purple-900/20 text-purple-600 dark:text-purple-400 text-[10px] font-bold">CC</span>;
      case 'chatgpt':
        return <span className="inline-flex items-center justify-center w-5 h-5 rounded bg-green-100 dark:bg-green-900/20 text-green-600 dark:text-green-400 text-[10px] font-bold">G</span>;
      case 'codex':
        return <span className="inline-flex items-center justify-center w-5 h-5 rounded bg-blue-100 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400 text-[10px] font-bold">CX</span>;
    }
  };

  const getProviderStatus = (provider: Provider) => {
    switch (provider) {
      case 'claude': return claudeConfigStatus;
      case 'claude-desktop': return claudeDesktopConfigStatus;
      case 'claude-code': return claudeCodeConfigStatus;
      case 'chatgpt': return chatgptConfigStatus;
      case 'codex': return codexConfigStatus;
    }
  };

  const getProviderHandler = (provider: Provider) => {
    switch (provider) {
      case 'claude': return handleEnableForClaude;
      case 'claude-desktop': return handleEnableForClaudeDesktop;
      case 'claude-code': return handleEnableForClaudeCode;
      case 'chatgpt': return handleEnableForChatGPT;
      case 'codex': return handleEnableForCodex;
    }
  };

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
            {activeMainTab === 'local' ? 'Test Agent' : (currentStep === 'success' || remoteAccessEnabled ? agent.name || agent.id : 'Publish Agent')}
          </h2>
          <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
            {activeMainTab === 'local'
              ? 'Test your agent locally with your favorite LLM providers.'
              : remoteAccessEnabled
              ? 'Your agent is now securely published and accessible by any LLM.'
              : 'Create a secure tunnel to your agent and make it accessible to external LLM providers via MCP protocol.'
            }
          </p>
          {(activeMainTab === 'local' || currentStep !== 'setting-up') && (
            <button
              onClick={handleClose}
              className="absolute top-4 right-4 p-2 rounded-md hover:bg-neutral-100 dark:hover:bg-neutral-700 text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Main Tab Navigation */}
        <FlexibleTabs
          tabs={[
            {
              id: 'local',
              name: 'Local',
              icon: <Code className="w-4 h-4" />,
            },
            {
              id: 'remote',
              name: 'Remote',
              icon: <Globe className="w-4 h-4" />,
            },
          ]}
          activeTab={activeMainTab}
          onTabChange={tabId => setActiveMainTab(tabId as MainTab)}
          variant="pills"
        />

        {/* Content */}
        <TabContent>
          {activeMainTab === 'local' && (
            <div className="space-y-6">
              {/* Provider Pills */}
              <div className="flex flex-wrap gap-2">
                {(['claude', 'claude-desktop', 'claude-code', 'chatgpt', 'codex'] as Provider[]).map((provider) => (
                  <button
                    key={provider}
                    onClick={() => setActiveProvider(provider)}
                    className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
                      activeProvider === provider
                        ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300'
                        : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-600'
                    }`}
                  >
                    {getProviderIcon(provider)}
                    {provider === 'claude-desktop' ? 'Claude (Desktop)' :
                     provider === 'claude-code' ? 'Claude Code' :
                     provider.charAt(0).toUpperCase() + provider.slice(1)}
                  </button>
                ))}
              </div>

              {/* Provider Content */}
              <div className="space-y-4">
                {activeProvider === 'claude' && (
                  <div>
                    <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                      Claude (MCP Server)
                    </h3>
                    <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
                      Enabling will restart Claude Desktop. After it restarts, manually enable this agent
                      in Claude's Tool section.
                    </p>
                    <GradientButton
                      variant="primary-light"
                      className="w-full shine-button"
                      size="md"
                      onClick={getProviderHandler(activeProvider)}
                      disabled={getProviderStatus(activeProvider) === 'configuring'}
                    >
                      {getProviderStatus(activeProvider) === 'configuring' && 'Publishing & Restarting...'}
                      {getProviderStatus(activeProvider) === 'success' && '✅ Published to Claude'}
                      {getProviderStatus(activeProvider) === 'error' && '❌ Enable Failed - Try Again'}
                      {getProviderStatus(activeProvider) === 'idle' && 'Enable for Claude'}
                    </GradientButton>
                  </div>
                )}

                {activeProvider === 'claude-desktop' && (
                  <div>
                    <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                      Claude (Desktop)
                    </h3>
                    <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
                      Configure this agent for Claude Desktop application.
                    </p>
                    <GradientButton
                      variant="primary-light"
                      className="w-full shine-button"
                      size="md"
                      onClick={getProviderHandler(activeProvider)}
                      disabled={getProviderStatus(activeProvider) === 'configuring'}
                    >
                      {getProviderStatus(activeProvider) === 'configuring' && 'Configuring...'}
                      {getProviderStatus(activeProvider) === 'success' && '✅ Configured for Claude Desktop'}
                      {getProviderStatus(activeProvider) === 'error' && '❌ Configuration Failed - Try Again'}
                      {getProviderStatus(activeProvider) === 'idle' && 'Configure for Claude Desktop'}
                    </GradientButton>
                  </div>
                )}

                {activeProvider === 'claude-code' && (
                  <div>
                    <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                      Claude Code
                    </h3>
                    <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
                      Configure this agent for Claude Code integration.
                    </p>
                    <GradientButton
                      variant="primary-light"
                      className="w-full shine-button"
                      size="md"
                      onClick={getProviderHandler(activeProvider)}
                      disabled={getProviderStatus(activeProvider) === 'configuring'}
                    >
                      {getProviderStatus(activeProvider) === 'configuring' && 'Configuring...'}
                      {getProviderStatus(activeProvider) === 'success' && '✅ Configured for Claude Code'}
                      {getProviderStatus(activeProvider) === 'error' && '❌ Configuration Failed - Try Again'}
                      {getProviderStatus(activeProvider) === 'idle' && 'Configure for Claude Code'}
                    </GradientButton>
                  </div>
                )}

                {activeProvider === 'chatgpt' && (
                  <div>
                    <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                      ChatGPT (Custom Instructions)
                    </h3>
                    <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
                      Generate custom GPT instructions that you can copy and paste into ChatGPT to create
                      a custom GPT with this agent's capabilities.
                    </p>
                    <GradientButton
                      variant="primary-light"
                      className="w-full shine-button"
                      size="md"
                      onClick={getProviderHandler(activeProvider)}
                      disabled={getProviderStatus(activeProvider) === 'configuring'}
                    >
                      {getProviderStatus(activeProvider) === 'configuring' && 'Generating Instructions...'}
                      {getProviderStatus(activeProvider) === 'success' && '✅ Instructions Generated'}
                      {getProviderStatus(activeProvider) === 'error' && '❌ Generation Failed - Try Again'}
                      {getProviderStatus(activeProvider) === 'idle' && 'Generate ChatGPT Instructions'}
                    </GradientButton>

                    {getProviderStatus(activeProvider) === 'success' && localInstructions && (
                      <div className="mt-4 p-4 bg-neutral-50 dark:bg-neutral-900 rounded-lg">
                        <div className="flex items-center justify-between mb-2">
                          <h4 className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                            Custom GPT Instructions
                          </h4>
                          <button
                            onClick={() => navigator.clipboard.writeText(localInstructions)}
                            className="px-2 py-1 text-xs bg-sky-100 dark:bg-sky-900/20 text-sky-700 dark:text-sky-300 rounded hover:bg-sky-200 dark:hover:bg-sky-900/40 transition-colors"
                          >
                            Copy
                          </button>
                        </div>
                        <pre className="text-xs text-neutral-700 dark:text-neutral-300 whitespace-pre-wrap max-h-32 overflow-y-auto">
                          {localInstructions}
                        </pre>
                        <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-2">
                          Copy these instructions and paste them into a new Custom GPT in ChatGPT.
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {activeProvider === 'codex' && (
                  <div>
                    <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                      Codex
                    </h3>
                    <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
                      Configure this agent for OpenAI Codex integration.
                    </p>
                    <GradientButton
                      variant="primary-light"
                      className="w-full shine-button"
                      size="md"
                      onClick={getProviderHandler(activeProvider)}
                      disabled={getProviderStatus(activeProvider) === 'configuring'}
                    >
                      {getProviderStatus(activeProvider) === 'configuring' && 'Configuring...'}
                      {getProviderStatus(activeProvider) === 'success' && '✅ Configured for Codex'}
                      {getProviderStatus(activeProvider) === 'error' && '❌ Configuration Failed - Try Again'}
                      {getProviderStatus(activeProvider) === 'idle' && 'Configure for Codex'}
                    </GradientButton>
                  </div>
                )}
              </div>
            </div>
          )}

          {activeMainTab === 'remote' && (
            <div className="max-h-[calc(90vh-200px)] overflow-y-auto">
              {currentStep === 'confirm' && (
                <div className="space-y-4">
                  {(!subscription.tier || subscription.tier === 'free') && (
                    <div className="p-4 bg-blue-50 rounded-lg border border-blue-200">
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
                  {(remoteAccessResult || tunnelUrl || !subscription.tier || subscription.tier === 'free') && (
                    <div className="space-y-0">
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
                          let displayUrl: string | null = null;
                          let isTemporary = false;

                          if (!subscription.tier || subscription.tier === 'free') {
                            if (tunnelUrl) {
                              displayUrl = `https://${tunnelUrl}`;
                              isTemporary = true;
                            }
                          } else {
                            if (remoteAccessResult?.domain) {
                              displayUrl = `https://${remoteAccessResult.domain}`;
                              isTemporary = false;
                            }
                            else if (remoteAccessDomain && remoteAccessDomain.includes('.aglit.ai')) {
                              displayUrl = `https://${remoteAccessDomain}`;
                              isTemporary = false;
                            }
                            else if (tunnelUrl) {
                              displayUrl = `https://${tunnelUrl}`;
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
                            tunnelUrl,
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
          )}
        </TabContent>

        {/* Footer */}
        {activeMainTab === 'remote' && currentStep === 'confirm' && (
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
        {activeMainTab === 'remote' && currentStep === 'success' && (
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