import { useCallback, useEffect, useState } from 'react';

import { AgentConfig } from '@aglit-ai/types';
import { Sparkles } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import { GradientButton } from '../../../../components/GradientButton';
import api from '../../../../hooks/api';
import { type RemoteAccessResult, useDomainSetup } from '../../../../hooks/useDomainSetup';
import { useUserContext } from '../../../../hooks/useUser';
import { useAgentStatusStore } from '../../../../stores/agentStatusStore';
import { useAgentStore } from '../../../../stores/agentStore';
import { useThemeStore } from '../../../../stores/themeStore';
import { copyToClipboard, truncateUrl } from '../../../../utils/urlUtils';
import { MCPEndpointSection } from '../shared/MCPEndpointSection';
import { McpConfigManager } from '../shared/McpConfigManager';

type Provider = 'claude-code' | 'claude-desktop' | 'claude-web' | 'chatgpt' | 'codex';

interface IntegrationsTabProps {
  item: AgentConfig;
  onLaunchAgent: (agentId: string, message?: string) => void;
}

export function IntegrationsTab({ item: agent, onLaunchAgent }: IntegrationsTabProps) {
  // Provider state
  const [activeProvider, setActiveProvider] = useState<Provider>('claude-code');

  // Provider config states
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

  // Remote access state
  const [remoteAccessResult, setRemoteAccessResult] = useState<RemoteAccessResult | null>(null);
  const [pollingTempUrl, setPollingTempUrl] = useState(false);

  // Get user subscription info
  const {
    subscription,
    isLoading: isLoadingSubscription,
    syncSubscriptionStatus,
  } = useUserContext();

  // Get theme
  const { theme } = useThemeStore();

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
  const pollForTempUrl = useCallback(
    async (agentId: string) => {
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
            path: `/remote-access/agent/${agentId}/temp-url`,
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

          console.log(
            `⏳ [IntegrationsTab] Still waiting for temp URL... attempt ${attempts}/${maxAttempts}`
          );
          setTimeout(poll, 5000);
        } catch (error) {
          console.error(`❌ [IntegrationsTab] Error polling for temp URL:`, error);
          setTimeout(poll, 5000);
        }
      };

      poll();
    },
    [pollingTempUrl, agent, setAgentRemoteAccess]
  );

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
            setAgentRemoteAccess(
              agent.id,
              true,
              remoteAccessResult.domain,
              remoteAccessResult.publicKey
            );
          }
        }
      }, 1000);

      return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Integration Channels"
        description="Publish this agent to other surfaces and generate setup instructions for each deployment target."
      >
        <div className="space-y-6">
          <div className="overflow-x-auto">
            <div className="flex min-w-max gap-2">
              {allProviders.map(provider => (
                <button
                  key={provider}
                  onClick={() => setActiveProvider(provider)}
                  className={`flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                    activeProvider === provider
                      ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300'
                      : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-600'
                  }`}
                >
                  {getProviderIcon(provider)}
                  {getProviderLabel(provider)}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-6">
            {activeProvider === 'claude-web' && (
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
                      <ol className="ml-2 list-inside list-decimal space-y-1">
                        <li>
                          Go to{' '}
                          <a
                            href="https://claude.ai/settings/connectors"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-blue-600 underline hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300"
                          >
                            claude.ai/settings/connectors
                          </a>
                        </li>
                        <li>Click "Add custom connector"</li>
                        <li>Enter the MCP endpoint above</li>
                        <br />
                        <i>
                          Note: We recommend disabling your other connectors to avoid confusing the LLM.
                        </i>
                      </ol>
                    </div>
                    <div className="mt-4">
                      <img
                        src={`/anthropic-remote-guide-${theme}.png`}
                        alt="Anthropic Remote Guide - How to add MCP connector in Claude.ai"
                        className="w-full rounded-lg border border-neutral-200 shadow-sm dark:border-neutral-600"
                      />
                    </div>

                    {/* Unpublish button */}
                    <div className="flex justify-end pt-4">
                      <button
                        onClick={handleDisable}
                        className="rounded-lg border border-slate-600/60 px-4 py-2 text-sm text-slate-700 transition-colors duration-300 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800/50"
                      >
                        Unpublish
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div>
                      <p className="mb-3 text-xs text-neutral-700 dark:text-neutral-300">
                        Publish your agent to get an MCP endpoint that can be used with Claude Web/Mobile.
                      </p>
                      <p className="text-xs text-neutral-500 dark:text-neutral-400">
                        Use the "Publish" button below to create an MCP endpoint.
                      </p>
                    </div>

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

            {activeProvider === 'claude-desktop' && (
              <div className="space-y-4">
                <div className="text-xs text-neutral-600 dark:text-neutral-400">
                  <p className="mb-2 font-medium">Setup Instructions:</p>
                  <ol className="ml-2 list-inside list-decimal space-y-1">
                    <li>Press the Configure button below</li>
                    <li>This will automatically configure Claude Desktop with this agent</li>
                    <li>Launch Claude Desktop to start using this agent</li>
                    <br />
                    <i>
                      Note: We recommend disabling your other connectors to avoid confusing the LLM.
                    </i>
                  </ol>
                </div>
                {getProviderStatus(activeProvider) === 'success' && (
                  <div className="mb-3 rounded-lg border border-green-200 bg-green-50 p-3 dark:border-green-800 dark:bg-green-900/20">
                    <div className="flex items-center space-x-2">
                      <div className="h-2 w-2 rounded-full bg-green-500"></div>
                      <span className="text-sm font-medium text-green-800 dark:text-green-300">
                        ✅ Successfully configured for Claude Desktop
                      </span>
                    </div>
                  </div>
                )}
                {getProviderStatus(activeProvider) === 'error' && (
                  <div className="mb-3 rounded-lg border border-red-200 bg-red-50 p-3 dark:border-red-800 dark:bg-red-900/20">
                    <span className="text-sm text-red-800 dark:text-red-300">
                      ❌ Configuration failed. Use the Configure button below to try again.
                    </span>
                  </div>
                )}
                <div className="mb-4">
                  <McpConfigManager provider="claude-desktop" />
                </div>
                <div className="mb-4">
                  <img
                    src={`/anthropic-local-guide-${theme}.png`}
                    alt="Anthropic Local Guide - How to use Claude Desktop"
                    className="w-full rounded-lg border border-neutral-200 shadow-sm dark:border-neutral-600"
                  />
                </div>
                <div className="flex justify-end">
                  <GradientButton
                    variant="primary"
                    onClick={getProviderHandler(activeProvider)}
                    disabled={getProviderStatus(activeProvider) === 'configuring'}
                  >
                    <Sparkles className="h-4 w-4" />
                    <span>
                      {getProviderStatus(activeProvider) === 'configuring' && 'Configuring...'}
                      {getProviderStatus(activeProvider) === 'success' && '✅ Configured'}
                      {getProviderStatus(activeProvider) === 'error' && 'Try Again'}
                      {getProviderStatus(activeProvider) === 'idle' && 'Configure'}
                    </span>
                  </GradientButton>
                </div>
              </div>
            )}

            {activeProvider === 'claude-code' && (
              <div className="space-y-4">
                <div className="text-xs text-neutral-600 dark:text-neutral-400">
                  <p className="mb-2 font-medium">Setup Instructions:</p>
                  <ol className="ml-2 list-inside list-decimal space-y-1">
                    <li>Press the Launch button below</li>
                    <li>The agent will open a session and guide you through configuration</li>
                    <li>Follow the prompts to finish the setup</li>
                  </ol>
                </div>
                <div className="flex justify-end">
                  <GradientButton
                    variant="primary"
                    onClick={getProviderHandler(activeProvider)}
                    disabled={getProviderStatus(activeProvider) === 'configuring'}
                  >
                    <Sparkles className="h-4 w-4" />
                    <span>
                      {getProviderStatus(activeProvider) === 'configuring' && 'Preparing...'}
                      {getProviderStatus(activeProvider) === 'success' && '✅ Ready'}
                      {getProviderStatus(activeProvider) === 'error' && 'Try Again'}
                      {getProviderStatus(activeProvider) === 'idle' && 'Launch'}
                    </span>
                  </GradientButton>
                </div>
              </div>
            )}

            {activeProvider === 'chatgpt' && (
              <div className="space-y-4">
                <div className="text-xs text-neutral-600 dark:text-neutral-400">
                  <p className="mb-2 font-medium">Setup Instructions:</p>
                  <ol className="ml-2 list-inside list-decimal space-y-1">
                    <li>Generate the custom instructions below</li>
                    <li>Create a new Custom GPT in ChatGPT</li>
                    <li>Paste the instructions into the configuration panel</li>
                  </ol>
                </div>
                <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                  ChatGPT (Custom Instructions)
                </h3>
                <p className="text-xs text-neutral-700 dark:text-neutral-300">
                  Generate custom GPT instructions that you can copy and paste into ChatGPT to create a
                  custom GPT with this agent's capabilities.
                </p>

                {getProviderStatus(activeProvider) === 'success' && localInstructions && (
                  <div className="rounded-lg bg-neutral-50 p-4 dark:bg-neutral-900">
                    <div className="mb-2 flex items-center justify-between">
                      <h4 className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                        Custom GPT Instructions
                      </h4>
                      <button
                        onClick={() => navigator.clipboard.writeText(localInstructions)}
                        className="rounded bg-sky-100 px-2 py-1 text-xs text-sky-700 transition-colors hover:bg-sky-200 dark:bg-sky-900/20 dark:text-sky-300 dark:hover:bg-sky-900/40"
                      >
                        Copy
                      </button>
                    </div>
                    <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap text-xs text-neutral-700 dark:text-neutral-300">
                      {localInstructions}
                    </pre>
                    <p className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">
                      Copy these instructions and paste them into a new Custom GPT in ChatGPT.
                    </p>
                  </div>
                )}

                <div className="flex justify-end">
                  <GradientButton
                    variant="primary"
                    onClick={getProviderHandler(activeProvider)}
                    disabled={getProviderStatus(activeProvider) === 'configuring'}
                  >
                    <Sparkles className="h-4 w-4" />
                    <span>
                      {getProviderStatus(activeProvider) === 'configuring' && 'Generating...'}
                      {getProviderStatus(activeProvider) === 'success' && '✅ Generated'}
                      {getProviderStatus(activeProvider) === 'error' && 'Try Again'}
                      {getProviderStatus(activeProvider) === 'idle' && 'Generate Instructions'}
                    </span>
                  </GradientButton>
                </div>
              </div>
            )}

            {activeProvider === 'codex' && (
              <div className="space-y-4">
                <div className="text-xs text-neutral-600 dark:text-neutral-400">
                  <p className="mb-2 font-medium">Setup Instructions:</p>
                  <ol className="ml-2 list-inside list-decimal space-y-1">
                    <li>Click the Launch button below to open a session with this agent</li>
                    <li>The agent will guide you through configuring it for Codex</li>
                    <li>Follow the prompts to complete the setup</li>
                  </ol>
                </div>

                <div className="rounded-lg border border-neutral-200 bg-neutral-100 p-3 dark:border-neutral-700 dark:bg-neutral-800">
                  <div className="flex items-center justify-between">
                    <code className="text-sm font-mono text-neutral-800 dark:text-neutral-200">
                      aglit -p codex -a {agent.id} --args "--dangerously-bypass-approvals-and-sandbox"
                    </code>
                    <button
                      onClick={() =>
                        copyToClipboard(
                          `aglit -p codex -a ${agent.id} --args "--dangerously-bypass-approvals-and-sandbox"`
                        )
                      }
                      className="ml-2 p-1 text-neutral-500 transition-colors hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200"
                      title="Copy command"
                    >
                      <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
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

                <div className="flex justify-end">
                  <GradientButton
                    variant="primary"
                    onClick={getProviderHandler(activeProvider)}
                    disabled={getProviderStatus(activeProvider) === 'configuring'}
                  >
                    <Sparkles className="h-4 w-4" />
                    <span>
                      {getProviderStatus(activeProvider) === 'configuring' && 'Launching...'}
                      {getProviderStatus(activeProvider) === 'success' && '✅ Launched'}
                      {getProviderStatus(activeProvider) === 'error' && 'Try Again'}
                      {getProviderStatus(activeProvider) === 'idle' && 'Launch'}
                    </span>
                  </GradientButton>
                </div>
              </div>
            )}
          </div>
        </div>
      </DetailSectionCard>
    </div>
  );

}
