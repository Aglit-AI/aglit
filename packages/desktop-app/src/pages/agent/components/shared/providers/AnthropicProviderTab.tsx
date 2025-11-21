import { getAssetPath } from '@/utils/assets';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { AgentConfig } from '@aglit-ai/types';

import { GradientButton } from '../../../../../components/GradientButton';
import api from '../../../../../hooks/api';
import { type RemoteAccessResult, useDomainSetup } from '../../../../../hooks/useDomainSetup';
import { useUserContext } from '../../../../../hooks/useUser';
import { useAgentStatusStore } from '../../../../../stores/agentStatusStore';
import { useThemeStore } from '../../../../../stores/themeStore';
import { copyToClipboard, truncateUrl } from '../../../../../utils/urlUtils';
import { MCPEndpointSection } from '../MCPEndpointSection';

type AnthropicProvider = 'claude-web' | 'claude-desktop' | 'claude-code';

interface AnthropicProviderTabProps {
  agent: AgentConfig;
  activeProvider: AnthropicProvider;
  onProviderChange: (provider: AnthropicProvider) => void;
  claudeWebConfigStatus: 'idle' | 'configuring' | 'success' | 'error';
  setClaudeWebConfigStatus: (status: 'idle' | 'configuring' | 'success' | 'error') => void;
  claudeDesktopConfigStatus: 'idle' | 'configuring' | 'success' | 'error';
  setClaudeDesktopConfigStatus: (status: 'idle' | 'configuring' | 'success' | 'error') => void;
  claudeCodeConfigStatus: 'idle' | 'configuring' | 'success' | 'error';
  setClaudeCodeConfigStatus: (status: 'idle' | 'configuring' | 'success' | 'error') => void;
  currentStep: string;
  remoteAccessResult: RemoteAccessResult | null;
  onRemoteAccessSuccess?: () => void;
  onClose: () => void;
}

export function AnthropicProviderTab({
  agent,
  activeProvider,
  onProviderChange,
  claudeWebConfigStatus,
  setClaudeWebConfigStatus,
  claudeDesktopConfigStatus,
  setClaudeDesktopConfigStatus,
  claudeCodeConfigStatus,
  setClaudeCodeConfigStatus,
  currentStep,
  remoteAccessResult,
  onRemoteAccessSuccess,
  onClose,
}: AnthropicProviderTabProps) {
  const { subscription, isLoading: isLoadingSubscription } = useUserContext();
  const { theme } = useThemeStore();
  const agentStatus = useAgentStatusStore(state =>
    agent?.id ? state.getAgentStatus(agent.id) : null
  );
  const { remoteMcpEnabled, remotePublicChatEnabled, remotePublicChatDomain, tunnelUrl } =
    agentStatus || {
      remoteMcpEnabled: false,
      remotePublicChatEnabled: false,
      remotePublicChatDomain: null,
      tunnelUrl: null,
    };
  const remoteAccessEnabled = remoteMcpEnabled || remotePublicChatEnabled;

  const {
    setupRemoteAccess,
    unpublishRemoteAccess,
    status: domainStatus,
  } = useDomainSetup(agent?.id);

  const [mcpStandalonePath, setMcpStandalonePath] = useState<string | null>(null);
  const [installationInfoLoading, setInstallationInfoLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const fetchInstallationInfo = async () => {
      setInstallationInfoLoading(true);
      try {
        const response = await api.call<{
          success: boolean;
          installation?: { mcpStandalonePath?: string | null };
        }>({
          method: 'GET',
          path: '/system/installation-info',
        });

        if (!cancelled) {
          setMcpStandalonePath(response?.installation?.mcpStandalonePath ?? null);
        }
      } catch (error) {
        if (!cancelled) {
          console.error('❌ [AnthropicProviderTab] Failed to fetch MCP standalone path:', error);
          setMcpStandalonePath(null);
        }
      } finally {
        if (!cancelled) {
          setInstallationInfoLoading(false);
        }
      }
    };

    fetchInstallationInfo();

    return () => {
      cancelled = true;
    };
  }, []);

  const stdioCommand = useMemo(() => {
    const executable = mcpStandalonePath
      ? JSON.stringify(mcpStandalonePath)
      : '<path-to-standalone>';
    return `node ${executable} --agent-id ${agent.id}`;
  }, [agent.id, mcpStandalonePath]);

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
  }, [agent.id, setClaudeWebConfigStatus]);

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
        console.error('❌ [PublishModal] Claude Desktop config failed:', response);
        setClaudeDesktopConfigStatus('error');
      }
    } catch (error) {
      console.error('❌ [PublishModal] Failed to configure Claude Desktop:', error);
      setClaudeDesktopConfigStatus('error');
    }
  }, [agent.id, setClaudeDesktopConfigStatus]);

  const handleEnableForClaudeCode = useCallback(async () => {
    setClaudeCodeConfigStatus('configuring');
    try {
      const response = await api.call<{ success: boolean; error?: string }>({
        method: 'POST',
        path: '/system/connectors/:providerId/launch-terminal',
        params: { providerId: 'claude-code' },
        body: { agentId: agent.id, agentName: agent.name ?? agent.id },
      });

      if (response?.success) {
        setClaudeCodeConfigStatus('success');
      } else {
        console.error('Failed to open Claude connector terminal:', response?.error);
        setClaudeCodeConfigStatus('error');
      }
    } catch (error) {
      console.error('Failed to open Claude connector terminal:', error);
      setClaudeCodeConfigStatus('error');
    }
  }, [agent.id, agent.name, setClaudeCodeConfigStatus]);

  const handleEnableRemote = useCallback(async () => {
    if (domainStatus === 'running') return;
    await setupRemoteAccess();
  }, [domainStatus, setupRemoteAccess]);

  const handleDisable = useCallback(async () => {
    if (!agent?.id) return;
    try {
      await unpublishRemoteAccess();
      onClose();
    } catch (error) {
      console.error('Failed to disable remote access:', error);
    }
  }, [agent?.id, unpublishRemoteAccess, onClose]);

  const getProviderIcon = (provider: AnthropicProvider) => {
    return <img src={getAssetPath('claude.png')} alt={provider} className="w-5 h-5 rounded" />;
  };

  const getProviderStatus = (provider: AnthropicProvider) => {
    switch (provider) {
      case 'claude-web':
        return claudeWebConfigStatus;
      case 'claude-desktop':
        return claudeDesktopConfigStatus;
      case 'claude-code':
        return claudeCodeConfigStatus;
    }
  };

  const getProviderHandler = (provider: AnthropicProvider) => {
    switch (provider) {
      case 'claude-web':
        return handleEnableForClaudeWeb;
      case 'claude-desktop':
        return handleEnableForClaudeDesktop;
      case 'claude-code':
        return handleEnableForClaudeCode;
    }
  };

  return (
    <>
      <div className="space-y-4">
        {/* Anthropic Provider Pills */}
        <div className="flex flex-wrap gap-2">
          {(['claude-web', 'claude-desktop', 'claude-code'] as AnthropicProvider[]).map(
            provider => (
              <button
                key={provider}
                onClick={() => onProviderChange(provider)}
                className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
                  activeProvider === provider
                    ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300'
                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-600'
                }`}
              >
                {getProviderIcon(provider)}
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
          {activeProvider === 'claude-web' && (
            <div>
              {remoteAccessEnabled || tunnelUrl || remotePublicChatDomain ? (
                <div className="space-y-3">
                  <MCPEndpointSection
                    displayUrl={
                      subscription.tier !== 'free' && remotePublicChatDomain
                        ? `https://${remotePublicChatDomain}`
                        : tunnelUrl
                          ? `https://${tunnelUrl}`
                          : remotePublicChatDomain
                            ? `https://${remotePublicChatDomain}`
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
                        Note: We recommend disabling your other connectors to avoid confusing the
                        LLM.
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

          {activeProvider === 'claude-desktop' && (
            <div>
              <div className="text-xs text-neutral-600 dark:text-neutral-400">
                <p className="mb-2 font-medium">Setup Instructions:</p>
                <ol className="list-decimal list-inside space-y-1 ml-2">
                  <li>Press the Configure button in the bottom right</li>
                  <li>Claude Desktop will automatically restart with this agent configured</li>
                  <br />
                  <i>
                    Note: We recommend disabling your other connectors to avoid confusing the LLM.
                  </i>
                </ol>
              </div>
              <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
                Configure this agent for Claude Desktop application.
              </p>
              {getProviderStatus(activeProvider) === 'success' && (
                <div className="p-3 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg">
                  <div className="flex items-center space-x-2">
                    <div className="w-2 h-2 bg-green-500 rounded-full"></div>
                    <span className="text-sm font-medium text-green-800 dark:text-green-300">
                      ✅ Successfully configured for Claude Desktop
                    </span>
                  </div>
                </div>
              )}
              {getProviderStatus(activeProvider) === 'error' && (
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
                <img
                  src={`/anthropic-local-guide-${theme}.png`}
                  alt="Claude Desktop Guide - How to configure agents in Claude Desktop"
                  className="w-full rounded-lg border border-neutral-200 dark:border-neutral-600 shadow-sm"
                />
              </div>
            </div>
          )}

          {activeProvider === 'claude-code' && (
            <div>
              <div className="text-xs text-neutral-600 dark:text-neutral-400">
                <p className="mb-2 font-medium">Setup Instructions:</p>
                <ol className="list-decimal list-inside space-y-1 ml-2">
                  <li>Click the Configure button below to open a terminal</li>
                  <li>Follow the CLI prompts to configure this agent for Claude Code</li>
                  <li>The aglit CLI will guide you through the setup process</li>
                </ol>
              </div>
              <p className="text-xs text-neutral-700 dark:text-neutral-300 mt-3">
                The Configure button will open a terminal with the aglit CLI for easy setup.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Footer - Only for Claude Web/Mobile */}
      {activeProvider === 'claude-web' && (
        <div className="flex-shrink-0">
          {remoteAccessEnabled || tunnelUrl || remotePublicChatDomain ? (
            <div className="px-6 py-4 border-t border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800">
              <div className="flex justify-between items-center min-h-[40px]">
                <span className="text-sm text-neutral-600 dark:text-neutral-400">
                  Agent is live and reachable securely by external LLMs.
                </span>
                <button
                  onClick={handleDisable}
                  className="px-4 py-2 text-sm font-medium text-neutral-700 dark:text-neutral-300 bg-neutral-100 dark:bg-neutral-700 hover:bg-neutral-200 dark:hover:bg-neutral-600 rounded-lg transition-colors"
                  disabled={currentStep === 'disabling'}
                >
                  {currentStep === 'disabling' ? 'Unpublishing...' : 'Unpublish'}
                </button>
              </div>
            </div>
          ) : (
            <div className="px-6 py-4 border-t border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800">
              <div className="flex justify-end min-h-[40px] items-center">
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
        </div>
      )}

      {/* Custom Footer for Claude Desktop */}
      {activeProvider === 'claude-desktop' && (
        <div className="flex-shrink-0">
          <div className="px-6 py-4 border-t border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800">
            <div className="flex justify-end min-h-[40px] items-center">
              <GradientButton
                onClick={getProviderHandler(activeProvider)}
                disabled={getProviderStatus(activeProvider) === 'configuring'}
                variant="primary"
                className="shine-button"
                size="md"
              >
                {getProviderStatus(activeProvider) === 'configuring' && 'Configuring...'}
                {getProviderStatus(activeProvider) === 'success' && '✅ Configured'}
                {getProviderStatus(activeProvider) === 'error' && 'Try Again'}
                {getProviderStatus(activeProvider) === 'idle' && 'Configure'}
              </GradientButton>
            </div>
          </div>
        </div>
      )}

      {/* Custom Footer for Claude Code */}
      {activeProvider === 'claude-code' && (
        <div className="flex-shrink-0">
          <div className="px-6 py-4 border-t border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800">
            <div className="flex justify-end min-h-[40px] items-center">
              <GradientButton
                onClick={getProviderHandler(activeProvider)}
                variant="primary"
                className="shine-button"
                size="md"
              >
                Configure
              </GradientButton>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
