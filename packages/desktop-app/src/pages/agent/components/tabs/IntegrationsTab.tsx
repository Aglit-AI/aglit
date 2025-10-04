import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { Sparkles } from 'lucide-react';
import api from '../../../../hooks/api';
import { useUserContext } from '../../../../hooks/useUser';
import { useAgentStatusStore } from '../../../../stores/agentStatusStore';
import { useAgentStore } from '../../../../stores/agentStore';
import { useThemeStore } from '../../../../stores/themeStore';
import { copyToClipboard, truncateUrl } from '../../../../utils/urlUtils';
import { FlexibleTabs } from '../../../../components/universal/FlexibleTabs';
import { GradientButton } from '../../../../components/universal/GradientButton';
import { MCPEndpointSection } from './shared/MCPEndpointSection';
import { McpConfigManager } from '../../../../components/agents/McpConfigManager';
import { AgentConfig } from '@aglit-ai/types';
import { useDomainSetup, type RemoteAccessResult } from '../../../../hooks/useDomainSetup';

type CompanyTab = 'anthropic' | 'openai';
type AnthropicProvider = 'claude-web' | 'claude-desktop' | 'claude-code';
type OpenAIProvider = 'chatgpt' | 'codex';

interface IntegrationsTabProps {
  item: AgentConfig;
  onLaunchAgent: (agentId: string, message?: string) => void;
}

export function IntegrationsTab({ item: agent, onLaunchAgent }: IntegrationsTabProps) {
  // Company tab state
  const [activeCompanyTab, setActiveCompanyTab] = useState<CompanyTab>('anthropic');
  const hasUserSelectedCompanyTab = useRef(false);
  const [preferredCompanyTab, setPreferredCompanyTab] = useState<CompanyTab | null>(null);

  // Provider states
  const [activeAnthropicProvider, setActiveAnthropicProvider] = useState<AnthropicProvider>('claude-code');
  const [activeOpenAIProvider, setActiveOpenAIProvider] = useState<OpenAIProvider>('codex');
  const [claudeWebConfigStatus, setClaudeWebConfigStatus] = useState<'idle' | 'configuring' | 'success' | 'error'>('idle');
  const [claudeDesktopConfigStatus, setClaudeDesktopConfigStatus] = useState<'idle' | 'configuring' | 'success' | 'error'>('idle');
  const [claudeCodeConfigStatus, setClaudeCodeConfigStatus] = useState<'idle' | 'configuring' | 'success' | 'error'>('idle');
  const [chatgptConfigStatus, setChatgptConfigStatus] = useState<'idle' | 'configuring' | 'success' | 'error'>('idle');
  const [codexConfigStatus, setCodexConfigStatus] = useState<'idle' | 'configuring' | 'success' | 'error'>('idle');
  const [localInstructions, setLocalInstructions] = useState<string>('');

  // Remote access state
  const [remoteAccessResult, setRemoteAccessResult] = useState<RemoteAccessResult | null>(null);
  const [pollingTempUrl, setPollingTempUrl] = useState(false);

  // Get user subscription info
  const { subscription, isLoading: isLoadingSubscription, syncSubscriptionStatus } = useUserContext();

  // Get theme
  const { theme } = useThemeStore();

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
        body: { autoRestart: true }
      });

      if (response?.success !== false) {
        setClaudeDesktopConfigStatus('success');
      } else {
        console.error('❌ [IntegrationsTab] Claude Desktop config failed:', response);
        setClaudeDesktopConfigStatus('error');
      }
    } catch (error) {
      console.error('❌ [IntegrationsTab] Failed to configure Claude Desktop:', error);
      setClaudeDesktopConfigStatus('error');
    }
  }, [agent.id]);

  const handleEnableForClaudeCode = useCallback(() => {
    setClaudeCodeConfigStatus('configuring');
    onLaunchAgent(agent.id);
    setClaudeCodeConfigStatus('success');
  }, [agent.id, onLaunchAgent]);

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
    onLaunchAgent(agent.id);
    setCodexConfigStatus('success');
  }, [agent.id, onLaunchAgent]);

  // Remote access handlers
  const pollForTempUrl = useCallback(async (agentId: string) => {
    if (pollingTempUrl) return;

    setPollingTempUrl(true);
    console.log(`🔄 [IntegrationsTab] Starting polling for temp URL for agent: ${agentId}`);

    const maxAttempts = 12;
    let attempts = 0;

    const poll = async (): Promise<void> => {
      if (attempts >= maxAttempts) {
        console.log(`⏰ [IntegrationsTab] Polling timeout for agent: ${agentId}`);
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
          console.log(`✅ [IntegrationsTab] Got temp URL for ${agentId}: ${response.tunnelUrl}`);
          if (agentId) {
            useAgentStatusStore.getState().refreshAgent(agentId);
          }
          setPollingTempUrl(false);
          if (agent) {
            setAgentRemoteAccess(agent.id, true, undefined, undefined);
          }
          return;
        }

        console.log(`⏳ [IntegrationsTab] Still waiting for temp URL... attempt ${attempts}/${maxAttempts}`);
        setTimeout(poll, 5000);
      } catch (error) {
        console.error(`❌ [IntegrationsTab] Error polling for temp URL:`, error);
        setTimeout(poll, 5000);
      }
    };

    poll();
  }, [pollingTempUrl, agent, setAgentRemoteAccess]);

  useEffect(() => {
    // Sync subscription status when component mounts
    syncSubscriptionStatus().catch(error => {
      console.warn('Failed to sync subscription on integrations tab:', error);
    });

    // Force refresh agent status to get latest published state
    if (agent?.id) {
      useAgentStatusStore.getState().refreshAgent(agent.id);
    }
  }, [agent?.id, syncSubscriptionStatus]);

  useEffect(() => {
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
  }, []);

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
          if (remoteAccessResult && agent) {
            setAgentRemoteAccess(agent.id, true, remoteAccessResult.domain, remoteAccessResult.publicKey);
          }
        }
      }, 1000);

      return () => {
        clearTimeout(timer);
      };
    }
  }, [domainStatus, remoteAccessResult, agent, setAgentRemoteAccess, subscription.tier, pollForTempUrl]);

  const handleEnableRemote = useCallback(async () => {
    if (domainStatus === 'running') return;
    const result = await setupRemoteAccess();
    if (result) {
      setRemoteAccessResult(result);
    }
  }, [domainStatus, setupRemoteAccess]);

  const handleDisable = useCallback(async () => {
    if (!agent?.id) return;

    try {
      const success = await unpublishRemoteAccess();

      if (success) {
        setAgentRemoteAccess(agent.id, false);
        await refreshAgents();
        // Refresh agent status to sync the remoteAccessEnabled state
        await useAgentStatusStore.getState().refreshAgent(agent.id);
      }
    } catch (error) {
      console.error('Failed to disable remote access:', error);
    }
  }, [agent?.id, unpublishRemoteAccess, setAgentRemoteAccess, refreshAgents]);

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
      case 'claude-web': return claudeWebConfigStatus;
      case 'claude-desktop': return claudeDesktopConfigStatus;
      case 'claude-code': return claudeCodeConfigStatus;
    }
  };

  const getOpenAIProviderStatus = (provider: OpenAIProvider) => {
    switch (provider) {
      case 'chatgpt': return chatgptConfigStatus;
      case 'codex': return codexConfigStatus;
    }
  };

  const getAnthropicProviderHandler = (provider: AnthropicProvider) => {
    switch (provider) {
      case 'claude-web': return handleEnableForClaudeWeb;
      case 'claude-desktop': return handleEnableForClaudeDesktop;
      case 'claude-code': return handleEnableForClaudeCode;
    }
  };

  const getOpenAIProviderHandler = (provider: OpenAIProvider) => {
    switch (provider) {
      case 'chatgpt': return handleEnableForChatGPT;
      case 'codex': return handleEnableForCodex;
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
      }
    ];

    if (preferredCompanyTab) {
      return tabs.filter(tab => tab.id === preferredCompanyTab);
    }

    return tabs;
  }, [preferredCompanyTab]);

  const showCompanyTabSelector = companyTabs.length > 1;

  return (
    <div className="space-y-6">
      {/* Company Tab Navigation */}
      {showCompanyTabSelector && (
        <div className="-mt-4">
          <FlexibleTabs
            tabs={companyTabs}
            activeTab={activeCompanyTab}
            onTabChange={tabId => {
              hasUserSelectedCompanyTab.current = true;
              setActiveCompanyTab(tabId as CompanyTab);
            }}
            tone="glass"
            variant="pills"
          />
        </div>
      )}

      {/* Content */}
      <div>
        {activeCompanyTab === 'anthropic' && (
          <div className="space-y-4">
            {/* Anthropic Provider Pills */}
            <div className="flex flex-wrap gap-2">
              {(['claude-code', 'claude-desktop', 'claude-web'] as AnthropicProvider[]).map((provider) => (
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
                  {provider === 'claude-web' ? 'Claude Web/Mobile' :
                   provider === 'claude-desktop' ? 'Claude Desktop' :
                   provider === 'claude-code' ? 'Claude Code' : provider}
                </button>
              ))}
            </div>

            {/* Anthropic Provider Content */}
            <div className="space-y-4">
              {activeAnthropicProvider === 'claude-web' && (
                <div>
                  {(remoteAccessEnabled) ? (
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
                          <br/>
                          <i>Note: We recommend disabling your other connectors to avoid confusing the LLM.</i>
                        </ol>
                      </div>
                      <div className="mt-4">
                        <img
                          src={`/anthropic-remote-guide-${theme}.png`}
                          alt="Anthropic Remote Guide - How to add MCP connector in Claude.ai"
                          className="w-full rounded-lg border border-neutral-200 dark:border-neutral-600 shadow-sm"
                        />
                      </div>

                      {/* Unpublish button */}
                      <div className="flex justify-end pt-4">
                        <button
                          onClick={handleDisable}
                          className="px-4 py-2 rounded-lg border border-slate-600/60 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/50 transition-colors duration-300 text-sm"
                        >
                          Unpublish
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div>
                      <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
                        Publish your agent to get an MCP endpoint that can be used with Claude Web/Mobile.
                      </p>
                      <p className="text-xs text-neutral-500 dark:text-neutral-400 mb-4">
                        Use the "Publish" button below to create an MCP endpoint.
                      </p>

                      {/* Publish button */}
                      <div className="flex justify-end">
                        <GradientButton
                          variant="primary"
                          onClick={handleEnableRemote}
                          disabled={domainStatus === 'running'}
                        >
                          <Sparkles className="h-4 w-4" />
                          <span>{domainStatus === 'running' ? 'Publishing...' : 'Publish'}</span>
                        </GradientButton>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {activeAnthropicProvider === 'claude-desktop' && (
                <div>
                  <div className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
                    <p className="mb-2 font-medium">Setup Instructions:</p>
                    <ol className="list-decimal list-inside space-y-1 ml-2">
                      <li>Press the Configure button below</li>
                      <li>This will automatically configure Claude Desktop with this agent</li>
                      <li>Launch Claude Desktop to start using this agent</li>
                      <br/>
                      <i>Note: We recommend disabling your other connectors to avoid confusing the LLM.</i>
                    </ol>
                  </div>
                  {getAnthropicProviderStatus(activeAnthropicProvider) === 'success' && (
                    <div className="p-3 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg mb-3">
                      <div className="flex items-center space-x-2">
                        <div className="w-2 h-2 bg-green-500 rounded-full"></div>
                        <span className="text-sm font-medium text-green-800 dark:text-green-300">✅ Successfully configured for Claude Desktop</span>
                      </div>
                    </div>
                  )}
                  {getAnthropicProviderStatus(activeAnthropicProvider) === 'error' && (
                    <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg mb-3">
                      <span className="text-sm text-red-800 dark:text-red-300">❌ Configuration failed. Use the Configure button below to try again.</span>
                    </div>
                  )}
                  <div className="mb-4">
                    <McpConfigManager provider="claude-desktop" />
                  </div>
                  <div className="mb-4">
                    <img
                      src={`/anthropic-local-guide-${theme}.png`}
                      alt="Claude Desktop Guide - How to configure agents in Claude Desktop"
                      className="w-full rounded-lg border border-neutral-200 dark:border-neutral-600 shadow-sm"
                    />
                  </div>

                  {/* Configure button */}
                  <div className="flex justify-end">
                    <GradientButton
                      variant="primary"
                      onClick={getAnthropicProviderHandler(activeAnthropicProvider)}
                      disabled={getAnthropicProviderStatus(activeAnthropicProvider) === 'configuring'}
                    >
                      <Sparkles className="h-4 w-4" />
                      <span>
                        {getAnthropicProviderStatus(activeAnthropicProvider) === 'configuring' && 'Configuring...'}
                        {getAnthropicProviderStatus(activeAnthropicProvider) === 'success' && '✅ Configured'}
                        {getAnthropicProviderStatus(activeAnthropicProvider) === 'error' && 'Try Again'}
                        {getAnthropicProviderStatus(activeAnthropicProvider) === 'idle' && 'Configure'}
                      </span>
                    </GradientButton>
                  </div>
                </div>
              )}

              {activeAnthropicProvider === 'claude-code' && (
                <div>
                  <div className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
                    <p className="mb-2 font-medium">Setup Instructions:</p>
                    <ol className="list-decimal list-inside space-y-1 ml-2">
                      <li>Click the Launch button below to open a session with this agent</li>
                      <li>The agent will guide you through configuring it for Claude Code</li>
                      <li>Follow the prompts to complete the setup</li>
                    </ol>
                  </div>

                  {/* Command snippet */}
                  <div className="mb-4 p-3 bg-neutral-100 dark:bg-neutral-800 rounded-lg border border-neutral-200 dark:border-neutral-700">
                    <div className="flex items-center justify-between">
                      <code className="text-sm font-mono text-neutral-800 dark:text-neutral-200">
                        aglit -p claude -a {agent.id}
                      </code>
                      <button
                        onClick={() => copyToClipboard(`aglit -p claude -a ${agent.id}`)}
                        className="ml-2 p-1 text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200"
                        title="Copy command"
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                        </svg>
                      </button>
                    </div>
                  </div>

                  {/* Launch button */}
                  <div className="flex justify-end">
                    <GradientButton
                      variant="primary"
                      onClick={handleEnableForClaudeCode}
                      disabled={claudeCodeConfigStatus === 'configuring'}
                    >
                      <Sparkles className="h-4 w-4" />
                      <span>
                        {claudeCodeConfigStatus === 'configuring' && 'Launching...'}
                        {claudeCodeConfigStatus === 'success' && '✅ Launched'}
                        {claudeCodeConfigStatus === 'error' && 'Try Again'}
                        {claudeCodeConfigStatus === 'idle' && 'Launch'}
                      </span>
                    </GradientButton>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {activeCompanyTab === 'openai' && (
          <div className="space-y-4">
            {/* OpenAI Provider Pills */}
            <div className="flex flex-wrap gap-2">
              {(['chatgpt', 'codex'] as OpenAIProvider[]).map((provider) => (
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
                    Generate custom GPT instructions that you can copy and paste into ChatGPT to create
                    a custom GPT with this agent's capabilities.
                  </p>

                  {getOpenAIProviderStatus(activeOpenAIProvider) === 'success' && localInstructions && (
                    <div className="mb-4 p-4 bg-neutral-50 dark:bg-neutral-900 rounded-lg">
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

                  {/* Generate button */}
                  <div className="flex justify-end">
                    <GradientButton
                      variant="primary"
                      onClick={getOpenAIProviderHandler(activeOpenAIProvider)}
                      disabled={getOpenAIProviderStatus(activeOpenAIProvider) === 'configuring'}
                    >
                      <Sparkles className="h-4 w-4" />
                      <span>
                        {getOpenAIProviderStatus(activeOpenAIProvider) === 'configuring' && 'Generating...'}
                        {getOpenAIProviderStatus(activeOpenAIProvider) === 'success' && '✅ Generated'}
                        {getOpenAIProviderStatus(activeOpenAIProvider) === 'error' && 'Try Again'}
                        {getOpenAIProviderStatus(activeOpenAIProvider) === 'idle' && 'Generate Instructions'}
                      </span>
                    </GradientButton>
                  </div>
                </div>
              )}

              {activeOpenAIProvider === 'codex' && (
                <div>
                  <div className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
                    <p className="mb-2 font-medium">Setup Instructions:</p>
                    <ol className="list-decimal list-inside space-y-1 ml-2">
                      <li>Click the Launch button below to open a session with this agent</li>
                      <li>The agent will guide you through configuring it for Codex</li>
                      <li>Follow the prompts to complete the setup</li>
                    </ol>
                  </div>

                  {/* Command snippet */}
                  <div className="mb-4 p-3 bg-neutral-100 dark:bg-neutral-800 rounded-lg border border-neutral-200 dark:border-neutral-700">
                    <div className="flex items-center justify-between">
                      <code className="text-sm font-mono text-neutral-800 dark:text-neutral-200">
                        aglit -p codex -a {agent.id}
                      </code>
                      <button
                        onClick={() => copyToClipboard(`aglit -p codex -a ${agent.id}`)}
                        className="ml-2 p-1 text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200"
                        title="Copy command"
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                        </svg>
                      </button>
                    </div>
                  </div>

                  {/* Launch button */}
                  <div className="flex justify-end">
                    <GradientButton
                      variant="primary"
                      onClick={handleEnableForCodex}
                      disabled={codexConfigStatus === 'configuring'}
                    >
                      <Sparkles className="h-4 w-4" />
                      <span>
                        {codexConfigStatus === 'configuring' && 'Launching...'}
                        {codexConfigStatus === 'success' && '✅ Launched'}
                        {codexConfigStatus === 'error' && 'Try Again'}
                        {codexConfigStatus === 'idle' && 'Launch'}
                      </span>
                    </GradientButton>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
