import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';

import { AgentConfig } from '@aglit-ai/types';
import type { SessionConversation } from '@aglit-ai/types';
import { Sparkles, X } from 'lucide-react';

import { AgentSessionDialog } from '../../../../components/AgentSessionDialog';
import { GradientButton } from '../../../../components/GradientButton';
import { FlexibleTabs } from '../../../../components/layouts/FlexibleTabs';
import { TabContent } from '../../../../components/layouts/TabContent';
import api from '../../../../hooks/api';
import { type RemoteAccessResult, useDomainSetup } from '../../../../hooks/useDomainSetup';
import { useUserContext } from '../../../../hooks/useUser';
import { useAgentStatusStore } from '../../../../stores/agentStatusStore';
import { useAgentStore } from '../../../../stores/agentStore';
import { useSessionNavigationStore } from '../../../../stores/sessionNavigationStore';
import { useThemeStore } from '../../../../stores/themeStore';
import { copyToClipboard, truncateUrl } from '../../../../utils/urlUtils';
import { MCPEndpointSection } from './MCPEndpointSection';
import { McpConfigManager } from './McpConfigManager';

interface AgentPublishModalProps {
  agent: AgentConfig;
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

type ModalStep = 'confirm' | 'setting-up' | 'success' | 'error' | 'disable-confirm' | 'disabling';
type CompanyTab = 'anthropic' | 'openai';
type AnthropicProvider = 'claude-web' | 'claude-desktop' | 'claude-code';
type OpenAIProvider = 'chatgpt' | 'codex';
type ImplementationType = 'website' | 'sdk';

export function EnableAgentModal({ agent, isOpen, onClose, onSuccess }: AgentPublishModalProps) {
  // Company tab state
  const [activeCompanyTab, setActiveCompanyTab] = useState<CompanyTab>('anthropic');
  const hasUserSelectedCompanyTab = useRef(false);
  const [preferredCompanyTab, setPreferredCompanyTab] = useState<CompanyTab | null>(null);

  // Provider states
  const [activeAnthropicProvider, setActiveAnthropicProvider] =
    useState<AnthropicProvider>('claude-code');
  const [activeOpenAIProvider, setActiveOpenAIProvider] = useState<OpenAIProvider>('codex');
  const [claudeWebConfigStatus, setClaudeWebConfigStatus] = useState<
    'idle' | 'configuring' | 'success' | 'error'
  >('idle');
  const [claudeDesktopConfigStatus, setClaudeDesktopConfigStatus] = useState<
    'idle' | 'configuring' | 'success' | 'error'
  >('idle');
  const [claudeCodeConfigStatus, setClaudeCodeConfigStatus] = useState<
    'idle' | 'configuring' | 'success' | 'error'
  >('idle');
  const [chatgptConfigStatus, setChatgptConfigStatus] = useState<
    'idle' | 'configuring' | 'success' | 'error'
  >('idle');
  const [codexConfigStatus, setCodexConfigStatus] = useState<
    'idle' | 'configuring' | 'success' | 'error'
  >('idle');
  const [localInstructions, setLocalInstructions] = useState<string>('');

  // Session dialog state
  const [showSessionDialog, setShowSessionDialog] = useState(false);
  const [sessionProvider, setSessionProvider] = useState<'claude' | 'codex'>('claude');
  const [sessionInitialMessage, setSessionInitialMessage] = useState('');
  const [sessionInitialSession, setSessionInitialSession] = useState<SessionConversation | null>(
    null
  );
  const pendingNavigation = useSessionNavigationStore(state => state.pendingRequest);
  const consumeNavigation = useSessionNavigationStore(state => state.consumeNavigation);

  // Remote access state (for ChatGPT/Codex remote integration)
  const [currentStep, setCurrentStep] = useState<ModalStep>('confirm');
  const [remoteAccessResult, setRemoteAccessResult] = useState<RemoteAccessResult | null>(null);
  const [activeImplementation, setActiveImplementation] = useState<ImplementationType>('website');
  const [pollingTempUrl, setPollingTempUrl] = useState(false);

  // Get user subscription info
  const {
    subscription,
    isLoading: isLoadingSubscription,
    syncSubscriptionStatus,
  } = useUserContext();

  // Get theme
  const { theme } = useThemeStore();

  // Toast notifications
  // Get agent status from store
  const agentStatus = useAgentStatusStore(state =>
    agent?.id ? state.getAgentStatus(agent.id) : null
  );
  const { isOnline, lastHeartbeat, remoteAccessEnabled, remoteAccessDomain, tunnelUrl } =
    agentStatus || {
      isOnline: false,
      lastHeartbeat: null,
      remoteAccessEnabled: false,
      remoteAccessDomain: null,
      tunnelUrl: null,
    };

  useEffect(() => {
    if (!pendingNavigation) {
      return;
    }

    setSessionProvider(pendingNavigation.provider);
    setSessionInitialMessage('');
    setSessionInitialSession(pendingNavigation.session);
    setShowSessionDialog(true);
    consumeNavigation();
  }, [pendingNavigation, consumeNavigation]);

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

  // Provider enable handlers
  const handleEnableForClaudeWeb = useCallback(async () => {
    setClaudeWebConfigStatus('configuring');
    try {
      const response = await api.call<{ success: boolean }>({
        method: 'POST',
        path: `/agents/${agent.id}/configure-claude`,
      });

      if (response.success) {
        setClaudeWebConfigStatus('success');
      } else {
        setClaudeWebConfigStatus('error');
      }
    } catch (error) {
      console.error('Failed to configure Claude Web/Mobile:', error);
      setClaudeWebConfigStatus('error');
    }
  }, [agent.id]);

  const handleEnableForClaudeDesktop = useCallback(async () => {
    setClaudeDesktopConfigStatus('configuring');
    try {
      const response = await api.call<{ success: boolean }>({
        method: 'POST',
        path: `/agents/${agent.id}/configure-claude`,
        body: { autoRestart: true },
      });

      // Check for success in the response (could be response.success or just a successful HTTP response)
      if (response?.success !== false) {
        setClaudeDesktopConfigStatus('success');
      } else {
        console.error('❌ [PublishModal] Claude Desktop config failed:', response);
        setClaudeDesktopConfigStatus('error');
      }
    } catch (error) {
      console.error('❌ [PublishModal] Failed to configure Claude Desktop:', error);
      setClaudeDesktopConfigStatus('error');
    }
  }, [agent.id]);

  const handleEnableForClaudeCode = useCallback(() => {
    setClaudeCodeConfigStatus('configuring');
    setSessionProvider('claude');
    setSessionInitialMessage('');
    setSessionInitialSession(null);
    setShowSessionDialog(true);
    setClaudeCodeConfigStatus('success');
  }, []);

  const handleEnableForChatGPT = useCallback(async () => {
    setChatgptConfigStatus('configuring');
    try {
      const response = await api.call<{ success: boolean; instructions?: string }>({
        method: 'POST',
        path: `/agents/${agent.id}/configure-chatgpt`,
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

  const handleEnableForCodex = useCallback(() => {
    setCodexConfigStatus('configuring');
    setSessionProvider('codex');
    setSessionInitialMessage('');
    setSessionInitialSession(null);
    setShowSessionDialog(true);
    setCodexConfigStatus('success');
  }, []);

  // Remote access handlers (existing logic from RemoteAccessModal)
  const startMonitoring = useCallback(() => {
    if (agent?.id) {
      useAgentStatusStore.getState().refreshAgent(agent.id);
    }
  }, [agent?.id]);

  const pollForTempUrl = useCallback(
    async (agentId: string) => {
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
            path: `/remote-access/agent/${agentId}/temp-url`,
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

          console.log(
            `⏳ [Modal] Still waiting for temp URL... attempt ${attempts}/${maxAttempts}`
          );
          setTimeout(poll, 5000);
        } catch (error) {
          console.error(`❌ [Modal] Error polling for temp URL:`, error);
          setTimeout(poll, 5000);
        }
      };

      poll();
    },
    [pollingTempUrl, agent, setAgentRemoteAccess, onSuccess]
  );

  useEffect(() => {
    if (!isOpen) {
      resetDomainSetup();
      // Reset provider states
      setClaudeWebConfigStatus('idle');
      setClaudeDesktopConfigStatus('idle');
      setClaudeCodeConfigStatus('idle');
      setChatgptConfigStatus('idle');
      setCodexConfigStatus('idle');
      setLocalInstructions('');
      setCurrentStep('confirm');
      setPreferredCompanyTab(null);
    } else {
      // Sync subscription status when modal opens to ensure we have latest data
      syncSubscriptionStatus().catch(error => {
        console.warn('Failed to sync subscription on modal open:', error);
      });

      // Force refresh agent status to get latest published state
      if (agent?.id) {
        useAgentStatusStore.getState().refreshAgent(agent.id);
      }

      // Set initial step based on agent status
      if (remoteAccessEnabled || tunnelUrl || remoteAccessDomain) {
        setCurrentStep('success');
      } else {
        setCurrentStep('confirm');
      }
    }
  }, [
    isOpen,
    resetDomainSetup,
    remoteAccessEnabled,
    tunnelUrl,
    remoteAccessDomain,
    syncSubscriptionStatus,
    agent?.id,
  ]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    hasUserSelectedCompanyTab.current = false;

    let isCancelled = false;

    const fetchPreferredProvider = async () => {
      try {
        const response = await api.call<{
          success: boolean;
          settings?: { llmProvider?: 'anthropic' | 'openai' };
        }>({
          method: 'GET',
          path: '/system/user-settings',
        });

        if (isCancelled) {
          return;
        }

        const preferredProvider = response.settings?.llmProvider ?? null;

        setPreferredCompanyTab(preferredProvider);

        if (preferredProvider && !hasUserSelectedCompanyTab.current) {
          setActiveCompanyTab(preferredProvider);
        }
      } catch (error) {
        console.error('Failed to fetch preferred LLM provider:', error);
      }
    };

    fetchPreferredProvider();

    return () => {
      isCancelled = true;
    };
  }, [isOpen]);

  useEffect(() => {
    if (!preferredCompanyTab) {
      return;
    }

    if (activeCompanyTab !== preferredCompanyTab) {
      setActiveCompanyTab(preferredCompanyTab);
    }
  }, [preferredCompanyTab, activeCompanyTab]);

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
            setAgentRemoteAccess(
              agent.id,
              true,
              remoteAccessResult.domain,
              remoteAccessResult.publicKey
            );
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
  }, [
    domainStatus,
    onSuccess,
    remoteAccessResult,
    agent,
    setAgentRemoteAccess,
    subscription.tier,
    pollForTempUrl,
  ]);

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
        // Refresh agent status to sync the remoteAccessEnabled state - wait for it to complete
        await useAgentStatusStore.getState().refreshAgent(agent.id);
        // After refresh, the modal will automatically show 'confirm' state due to useEffect
        setCurrentStep('confirm');
      } else {
        setCurrentStep('error');
      }
    } catch (error) {
      console.error('Failed to disable remote access:', error);
      setCurrentStep('error');
    }
  }, [agent?.id, unpublishRemoteAccess, setAgentRemoteAccess, refreshAgents, onClose]);

  const getAnthropicProviderIcon = (provider: AnthropicProvider) => {
    switch (provider) {
      case 'claude-web':
        return <img src="/claude.png" alt="Claude Web/Mobile" className="w-5 h-5 rounded" />;
      case 'claude-desktop':
        return <img src="/claude.png" alt="Claude Desktop" className="w-5 h-5 rounded" />;
      case 'claude-code':
        return <img src="/claude.png" alt="Claude Code" className="w-5 h-5 rounded" />;
    }
  };

  const getOpenAIProviderIcon = (provider: OpenAIProvider) => {
    switch (provider) {
      case 'chatgpt':
        return <img src="/chat-gpt.png" alt="ChatGPT" className="w-5 h-5 rounded" />;
      case 'codex':
        return <img src="/chat-gpt.png" alt="OpenAI Codex" className="w-5 h-5 rounded" />;
    }
  };

  const getAnthropicProviderStatus = (provider: AnthropicProvider) => {
    switch (provider) {
      case 'claude-web':
        return claudeWebConfigStatus;
      case 'claude-desktop':
        return claudeDesktopConfigStatus;
      case 'claude-code':
        return claudeCodeConfigStatus;
    }
  };

  const getOpenAIProviderStatus = (provider: OpenAIProvider) => {
    switch (provider) {
      case 'chatgpt':
        return chatgptConfigStatus;
      case 'codex':
        return codexConfigStatus;
    }
  };

  const getAnthropicProviderHandler = (provider: AnthropicProvider) => {
    switch (provider) {
      case 'claude-web':
        return handleEnableForClaudeWeb;
      case 'claude-desktop':
        return handleEnableForClaudeDesktop;
      case 'claude-code':
        return handleEnableForClaudeCode;
    }
  };

  const getOpenAIProviderHandler = (provider: OpenAIProvider) => {
    switch (provider) {
      case 'chatgpt':
        return handleEnableForChatGPT;
      case 'codex':
        return handleEnableForCodex;
    }
  };

  const companyTabs = useMemo(() => {
    const tabs = [
      {
        id: 'anthropic' as CompanyTab,
        name: 'Anthropic',
        icon: <img src="/anthropic.png" alt="Anthropic" className="w-4 h-4 rounded" />,
      },
      {
        id: 'openai' as CompanyTab,
        name: 'OpenAI',
        icon: <img src="/chat-gpt.png" alt="OpenAI" className="w-4 h-4 rounded" />,
      },
    ];

    if (preferredCompanyTab) {
      return tabs.filter(tab => tab.id === preferredCompanyTab);
    }

    return tabs;
  }, [preferredCompanyTab]);

  const handleClose = useCallback(() => {
    resetDomainSetup();
    onClose();
  }, [onClose, resetDomainSetup]);

  if (!agent || !isOpen) {
    return null;
  }

  const showCompanyTabSelector = companyTabs.length > 1;

  return ReactDOM.createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in-up"
      onClick={handleClose}
    >
      <div
        className="relative w-[720px] max-w-[95vw] max-h-[90vh] bg-gradient-to-br from-slate-900 to-slate-950 border border-blue-400/30 rounded-2xl shadow-[0_0_80px_rgba(59,130,246,0.3)] overflow-hidden flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between px-8 py-6 bg-gradient-to-r from-slate-900/95 to-slate-950/95 backdrop-blur-xl">
          <div className="flex-1">
            <div className="flex items-center gap-3 mb-2">
              <Sparkles className="h-6 w-6 text-cyan-300" />
              <h2 className="text-2xl font-bold bg-gradient-to-r from-blue-300 to-cyan-300 bg-clip-text text-transparent">
                Enable Agent
              </h2>
            </div>
            <p className="text-sm text-blue-100/70">
              Configure your agent for different platforms and providers.
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="p-2 rounded-full hover:bg-blue-500/20 transition-colors duration-300"
            aria-label="Close"
          >
            <X className="h-6 w-6 text-blue-300" />
          </button>
        </div>

        {/* Company Tab Navigation */}
        {showCompanyTabSelector ? (
          <>
            <FlexibleTabs
              tabs={companyTabs}
              activeTab={activeCompanyTab}
              onTabChange={tabId => {
                hasUserSelectedCompanyTab.current = true;
                setActiveCompanyTab(tabId as CompanyTab);
              }}
              className="-mt-px"
              tone="glass"
              variant="pills"
            />
            <div className="h-px w-full bg-blue-400/20" />
          </>
        ) : (
          <div className="h-px w-full bg-blue-400/20" />
        )}

        {/* Content */}
        <div className="flex-1 overflow-y-auto">
          <TabContent className="px-6 py-4">
            {activeCompanyTab === 'anthropic' && (
              <div className="space-y-4">
                {/* Anthropic Provider Pills */}
                <div className="flex flex-wrap gap-2">
                  {(['claude-code', 'claude-desktop', 'claude-web'] as AnthropicProvider[]).map(
                    provider => (
                      <button
                        key={provider}
                        onClick={() => setActiveAnthropicProvider(provider)}
                        className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
                          activeAnthropicProvider === provider
                            ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300'
                            : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-600'
                        }`}
                      >
                        {getAnthropicProviderIcon(provider)}
                        {provider === 'claude-web'
                          ? 'Claude Web/Mobile'
                          : provider === 'claude-desktop'
                            ? 'Claude Desktop'
                            : provider === 'claude-code'
                              ? 'Claude Code'
                              : provider}
                      </button>
                    )
                  )}
                </div>

                {/* Anthropic Provider Content */}
                <div className="space-y-4">
                  {activeAnthropicProvider === 'claude-web' && (
                    <div>
                      {remoteAccessEnabled ? (
                        <div className="space-y-3">
                          <MCPEndpointSection
                            displayUrl={
                              // For paid users, prioritize stable domain over temporary tunnel
                              subscription.tier !== 'free' && remoteAccessDomain
                                ? `https://${remoteAccessDomain}`
                                : tunnelUrl
                                  ? `https://${tunnelUrl}`
                                  : remoteAccessDomain
                                    ? `https://${remoteAccessDomain}`
                                    : ''
                            }
                            agentId={agent.id}
                            subscription={subscription}
                            copyToClipboard={copyToClipboard}
                            truncateUrl={truncateUrl}
                            variant="anthropic"
                            isLoadingSubscription={isLoadingSubscription}
                          />
                          <div className="text-xs text-neutral-600 dark:text-neutral-400">
                            <p className="mb-2 font-medium">Setup Instructions:</p>
                            <ol className="list-decimal list-inside space-y-1 ml-2">
                              <li>
                                Go to{' '}
                                <a
                                  href="https://claude.ai/settings/connectors"
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 underline"
                                >
                                  claude.ai/settings/connectors
                                </a>
                              </li>
                              <li>Click "Add custom connector"</li>
                              <li>Enter the MCP endpoint above</li>
                              <br />
                              <i>
                                Note: We recommend disabling your other connectors to avoid
                                confusing the LLM.
                              </i>
                            </ol>
                          </div>
                          <div className="mt-4">
                            <img
                              src={`/anthropic-remote-guide-${theme}.png`}
                              alt="Anthropic Remote Guide - How to add MCP connector in Claude.ai"
                              className="w-full rounded-lg border border-neutral-200 dark:border-neutral-600 shadow-sm"
                            />
                          </div>
                        </div>
                      ) : (
                        <div>
                          <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
                            Publish your agent to get an MCP endpoint that can be used with Claude
                            Web/Mobile.
                          </p>
                          <p className="text-xs text-neutral-500 dark:text-neutral-400">
                            Use the "Publish" button below to create an MCP endpoint.
                          </p>
                        </div>
                      )}
                    </div>
                  )}

                  {activeAnthropicProvider === 'claude-desktop' && (
                    <div>
                      <div className="text-xs text-neutral-600 dark:text-neutral-400">
                        <p className="mb-2 font-medium">Setup Instructions:</p>
                        <ol className="list-decimal list-inside space-y-1 ml-2">
                          <li>Press the Configure button in the bottom right</li>
                          <li>Click "Add custom connector"</li>
                          <li>Enter the MCP endpoint above</li>
                          <br />
                          <i>
                            Note: We recommend disabling your other connectors to avoid confusing
                            the LLM.
                          </i>
                        </ol>
                      </div>
                      <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
                        Configure this agent for Claude Desktop application.
                      </p>
                      {getAnthropicProviderStatus(activeAnthropicProvider) === 'success' && (
                        <div className="p-3 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg">
                          <div className="flex items-center space-x-2">
                            <div className="w-2 h-2 bg-green-500 rounded-full"></div>
                            <span className="text-sm font-medium text-green-800 dark:text-green-300">
                              ✅ Successfully configured for Claude Desktop
                            </span>
                          </div>
                        </div>
                      )}
                      {getAnthropicProviderStatus(activeAnthropicProvider) === 'error' && (
                        <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
                          <span className="text-sm text-red-800 dark:text-red-300">
                            ❌ Configuration failed. Use the Configure button below to try again.
                          </span>
                        </div>
                      )}
                      <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-3">
                        Use the "Configure" button below to set up this agent for Claude Desktop.
                      </p>
                      <div className="mt-4">
                        <McpConfigManager provider="claude-desktop" />
                      </div>
                      <div className="mt-4">
                        <img
                          src={`/anthropic-local-guide-${theme}.png`}
                          alt="Claude Desktop Guide - How to configure agents in Claude Desktop"
                          className="w-full rounded-lg border border-neutral-200 dark:border-neutral-600 shadow-sm"
                        />
                      </div>
                    </div>
                  )}

                  {activeAnthropicProvider === 'claude-code' && (
                    <div>
                      <div className="text-xs text-neutral-600 dark:text-neutral-400">
                        <p className="mb-2 font-medium">Setup Instructions:</p>
                        <ol className="list-decimal list-inside space-y-1 ml-2">
                          <li>
                            Click the Launch button below to open a terminal and run the command
                            automatically
                          </li>
                          <li>
                            Alternatively, copy the command and run it in an existing terminal
                          </li>
                          <li>Follow the CLI prompts to configure this agent for Claude Code</li>
                          <li>The aglit CLI will guide you through the setup process</li>
                        </ol>
                      </div>

                      {/* Command snippet */}
                      <div className="mt-4 p-3 bg-neutral-100 dark:bg-neutral-800 rounded-lg border border-neutral-200 dark:border-neutral-700">
                        <div className="flex items-center justify-between">
                          <code className="text-sm font-mono text-neutral-800 dark:text-neutral-200">
                            aglit -p claude -a {agent.id}
                          </code>
                          <button
                            onClick={() => copyToClipboard(`aglit -p claude -a ${agent.id}`)}
                            className="ml-2 p-1 text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200"
                            title="Copy command"
                          >
                            <svg
                              className="w-4 h-4"
                              fill="none"
                              stroke="currentColor"
                              viewBox="0 0 24 24"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                                d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                              />
                            </svg>
                          </button>
                        </div>
                      </div>

                      <p className="text-xs text-neutral-700 dark:text-neutral-300 mt-3">
                        The Launch button opens a terminal, sets the working directory, and runs the
                        command above for you. Copying the command is handy if you prefer to use an
                        existing terminal.
                      </p>
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeCompanyTab === 'openai' && (
              <div className="space-y-4">
                {/* OpenAI Provider Pills */}
                <div className="flex flex-wrap gap-2">
                  {(['chatgpt', 'codex'] as OpenAIProvider[]).map(provider => (
                    <button
                      key={provider}
                      onClick={() => setActiveOpenAIProvider(provider)}
                      className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
                        activeOpenAIProvider === provider
                          ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300'
                          : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-600'
                      }`}
                    >
                      {getOpenAIProviderIcon(provider)}
                      {provider === 'chatgpt' ? 'ChatGPT' : 'Codex'}
                    </button>
                  ))}
                </div>

                {/* OpenAI Provider Content */}
                <div className="space-y-4">
                  {activeOpenAIProvider === 'chatgpt' && (
                    <div>
                      <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                        ChatGPT (Custom Instructions)
                      </h3>
                      <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
                        Generate custom GPT instructions that you can copy and paste into ChatGPT to
                        create a custom GPT with this agent's capabilities.
                      </p>
                      <GradientButton
                        variant="primary-light"
                        className="w-full shine-button"
                        size="md"
                        onClick={getOpenAIProviderHandler(activeOpenAIProvider)}
                        disabled={getOpenAIProviderStatus(activeOpenAIProvider) === 'configuring'}
                      >
                        {getOpenAIProviderStatus(activeOpenAIProvider) === 'configuring' &&
                          'Generating Instructions...'}
                        {getOpenAIProviderStatus(activeOpenAIProvider) === 'success' &&
                          '✅ Instructions Generated'}
                        {getOpenAIProviderStatus(activeOpenAIProvider) === 'error' &&
                          '❌ Generation Failed - Try Again'}
                        {getOpenAIProviderStatus(activeOpenAIProvider) === 'idle' &&
                          'Generate ChatGPT Instructions'}
                      </GradientButton>

                      {getOpenAIProviderStatus(activeOpenAIProvider) === 'success' &&
                        localInstructions && (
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
                              Copy these instructions and paste them into a new Custom GPT in
                              ChatGPT.
                            </p>
                          </div>
                        )}
                    </div>
                  )}

                  {activeOpenAIProvider === 'codex' && (
                    <div>
                      <div className="text-xs text-neutral-600 dark:text-neutral-400">
                        <p className="mb-2 font-medium">Setup Instructions:</p>
                        <ol className="list-decimal list-inside space-y-1 ml-2">
                          <li>
                            Click the Launch button below to open a terminal and run the command
                            automatically
                          </li>
                          <li>
                            Alternatively, copy the command and run it in an existing terminal
                          </li>
                          <li>Follow the CLI prompts to configure this agent for Codex</li>
                          <li>The aglit CLI will guide you through the setup process</li>
                        </ol>
                      </div>

                      {/* Command snippet */}
                      <div className="mt-4 p-3 bg-neutral-100 dark:bg-neutral-800 rounded-lg border border-neutral-200 dark:border-neutral-700">
                        <div className="flex items-center justify-between">
                          <code className="text-sm font-mono text-neutral-800 dark:text-neutral-200">
                            aglit -p codex -a {agent.id}
                          </code>
                          <button
                            onClick={() => copyToClipboard(`aglit -p codex -a ${agent.id}`)}
                            className="ml-2 p-1 text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200"
                            title="Copy command"
                          >
                            <svg
                              className="w-4 h-4"
                              fill="none"
                              stroke="currentColor"
                              viewBox="0 0 24 24"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                                d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                              />
                            </svg>
                          </button>
                        </div>
                      </div>

                      <p className="text-xs text-neutral-700 dark:text-neutral-300 mt-3">
                        The Launch button opens a terminal, sets the working directory, and runs the
                        command above for you. Copying the command is handy if you prefer to use an
                        existing terminal.
                      </p>
                    </div>
                  )}
                </div>
              </div>
            )}
          </TabContent>
        </div>

        {/* Footer - Only for Claude Web/Mobile */}
        {activeCompanyTab === 'anthropic' && activeAnthropicProvider === 'claude-web' && (
          <div className="flex-shrink-0">
            {remoteAccessEnabled ? (
              <div className="px-8 py-6 border-t border-blue-400/20">
                <div className="flex justify-between items-center">
                  <span className="text-sm text-blue-100/70">
                    Agent is live and reachable securely by external LLMs.
                  </span>
                  <button
                    onClick={handleDisable}
                    className="px-6 py-3 rounded-lg border border-slate-600/60 text-slate-300 hover:bg-slate-800/50 transition-colors duration-300"
                    disabled={currentStep === 'disabling'}
                  >
                    {currentStep === 'disabling' ? 'Unpublishing...' : 'Unpublish'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="px-8 py-6 border-t border-blue-400/20">
                <div className="flex justify-end items-center">
                  <button
                    onClick={handleEnableRemote}
                    disabled={domainStatus === 'running'}
                    className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] hover:scale-105 transition-all duration-300 border border-cyan-400/40 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <Sparkles className="h-4 w-4 group-hover:rotate-[360deg] transition-all duration-500" />
                    <span>{domainStatus === 'running' ? 'Publishing...' : 'Publish'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Custom Footer for Claude Desktop */}
        {activeCompanyTab === 'anthropic' && activeAnthropicProvider === 'claude-desktop' && (
          <div className="flex-shrink-0">
            <div className="px-8 py-6 border-t border-blue-400/20">
              <div className="flex justify-end items-center">
                <button
                  onClick={getAnthropicProviderHandler(activeAnthropicProvider)}
                  disabled={getAnthropicProviderStatus(activeAnthropicProvider) === 'configuring'}
                  className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] hover:scale-105 transition-all duration-300 border border-cyan-400/40 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Sparkles className="h-4 w-4 group-hover:rotate-[360deg] transition-all duration-500" />
                  <span>
                    {getAnthropicProviderStatus(activeAnthropicProvider) === 'configuring' &&
                      'Launching...'}
                    {getAnthropicProviderStatus(activeAnthropicProvider) === 'success' &&
                      '✅ Launched'}
                    {getAnthropicProviderStatus(activeAnthropicProvider) === 'error' && 'Try Again'}
                    {getAnthropicProviderStatus(activeAnthropicProvider) === 'idle' && 'Launch'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Custom Footer for Claude Code */}
        {activeCompanyTab === 'anthropic' && activeAnthropicProvider === 'claude-code' && (
          <div className="flex-shrink-0">
            <div className="px-8 py-6 border-t border-blue-400/20">
              <div className="flex justify-end items-center">
                <button
                  onClick={handleEnableForClaudeCode}
                  disabled={claudeCodeConfigStatus === 'configuring'}
                  className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] hover:scale-105 transition-all duration-300 border border-cyan-400/40 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Sparkles className="h-4 w-4 group-hover:rotate-[360deg] transition-all duration-500" />
                  <span>
                    {claudeCodeConfigStatus === 'configuring' && 'Launching...'}
                    {claudeCodeConfigStatus === 'success' && '✅ Launched'}
                    {claudeCodeConfigStatus === 'error' && 'Try Again'}
                    {claudeCodeConfigStatus === 'idle' && 'Launch'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Custom Footer for ChatGPT */}
        {activeCompanyTab === 'openai' && activeOpenAIProvider === 'chatgpt' && (
          <div className="flex-shrink-0">
            <div className="px-8 py-6 border-t border-blue-400/20">
              <div className="flex justify-end items-center">
                <button
                  onClick={getOpenAIProviderHandler(activeOpenAIProvider)}
                  disabled={getOpenAIProviderStatus(activeOpenAIProvider) === 'configuring'}
                  className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] hover:scale-105 transition-all duration-300 border border-cyan-400/40 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Sparkles className="h-4 w-4 group-hover:rotate-[360deg] transition-all duration-500" />
                  <span>
                    {getOpenAIProviderStatus(activeOpenAIProvider) === 'configuring' &&
                      'Generating...'}
                    {getOpenAIProviderStatus(activeOpenAIProvider) === 'success' && '✅ Generated'}
                    {getOpenAIProviderStatus(activeOpenAIProvider) === 'error' && 'Try Again'}
                    {getOpenAIProviderStatus(activeOpenAIProvider) === 'idle' &&
                      'Generate Instructions'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Custom Footer for Codex */}
        {activeCompanyTab === 'openai' && activeOpenAIProvider === 'codex' && (
          <div className="flex-shrink-0">
            <div className="px-8 py-6 border-t border-blue-400/20">
              <div className="flex justify-end items-center">
                <button
                  onClick={handleEnableForCodex}
                  disabled={codexConfigStatus === 'configuring'}
                  className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] hover:scale-105 transition-all duration-300 border border-cyan-400/40 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Sparkles className="h-4 w-4 group-hover:rotate-[360deg] transition-all duration-500" />
                  <span>
                    {codexConfigStatus === 'configuring' && 'Launching...'}
                    {codexConfigStatus === 'success' && '✅ Launched'}
                    {codexConfigStatus === 'error' && 'Try Again'}
                    {codexConfigStatus === 'idle' && 'Launch'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Session Dialog */}
      <AgentSessionDialog
        isOpen={showSessionDialog}
        onClose={() => {
          setShowSessionDialog(false);
          setSessionInitialMessage('');
          setSessionInitialSession(null);
        }}
        agentId={agent.id}
        provider={sessionProvider}
        initialMessage={sessionInitialMessage}
        initialSession={sessionInitialSession}
      />
    </div>,
    document.body
  );
}
