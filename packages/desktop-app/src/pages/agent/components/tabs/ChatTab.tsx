import { useCallback, useEffect, useMemo, useState } from 'react';

import { AgentConfig } from '@aglit-ai/types';
import { Switch } from '@headlessui/react';
import { ExternalLink, MessageCircle, Share2, Sparkles } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import { GradientButton } from '../../../../components/GradientButton';
import api from '../../../../hooks/api';
import { type RemoteAccessResult, useDomainSetup } from '../../../../hooks/useDomainSetup';
import { useUserContext } from '../../../../hooks/useUser';
import { useAgentStatusStore } from '../../../../stores/agentStatusStore';
import { useAgentStore } from '../../../../stores/agentStore';
import { copyToClipboard } from '../../../../utils/urlUtils';

interface ChatTabProps {
  item: AgentConfig;
}

export function ChatTab({ item: agent }: ChatTabProps) {
  const [publishingEnabled, setPublishingEnabled] = useState(false);
  const [remoteAccessResult, setRemoteAccessResult] = useState<RemoteAccessResult | null>(null);
  const [pollingTempUrl, setPollingTempUrl] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const defaultChatPreferences = useMemo(
    () => ({
      showDesktopStream: true,
      showTerminalStream: true,
    }),
    []
  );
  const [chatPreferences, setChatPreferences] = useState(() => ({
    showDesktopStream: defaultChatPreferences.showDesktopStream,
    showTerminalStream: defaultChatPreferences.showTerminalStream,
  }));
  const [isLoadingChatConfig, setIsLoadingChatConfig] = useState(false);
  const [chatConfigError, setChatConfigError] = useState<string | null>(null);
  const [updatingPreference, setUpdatingPreference] = useState<Record<string, boolean>>({});

  // Get user subscription info
  const {
    subscription,
    isLoading: isLoadingSubscription,
    syncSubscriptionStatus,
  } = useUserContext();

  // Get agent status from store
  const agentStatus = useAgentStatusStore(state =>
    agent?.id ? state.getAgentStatus(agent.id) : null
  );
  const { isOnline, remoteChatEnabled, remoteAccessDomain, tunnelUrl } = agentStatus || {
    isOnline: false,
    remoteChatEnabled: false,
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

  // Derive the public chat URL
  const publicChatUrl =
    subscription.tier !== 'free' && remoteAccessDomain
      ? `https://${remoteAccessDomain}/chat`
      : tunnelUrl
        ? `https://${tunnelUrl}/chat`
        : remoteAccessDomain
          ? `https://${remoteAccessDomain}/chat`
          : '';

  // Poll for temporary URL (for free tier)
  const pollForTempUrl = useCallback(
    async (agentId: string) => {
      if (pollingTempUrl) return;

      setPollingTempUrl(true);
      console.log(`🔄 [ChatTab] Starting polling for temp URL for agent: ${agentId}`);

      const maxAttempts = 12;
      let attempts = 0;

      const poll = async (): Promise<void> => {
        if (attempts >= maxAttempts) {
          console.log(`⏰ [ChatTab] Polling timeout for agent: ${agentId}`);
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
            console.log(`✅ [ChatTab] Got temp URL for ${agentId}: ${response.tunnelUrl}`);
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
            `⏳ [ChatTab] Still waiting for temp URL... attempt ${attempts}/${maxAttempts}`
          );
          setTimeout(poll, 5000);
        } catch (error) {
          console.error(`❌ [ChatTab] Error polling for temp URL:`, error);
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
      console.warn('Failed to sync subscription on publishing tab:', error);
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

      return () => {
        clearTimeout(timer);
      };
    }
  }, [
    domainStatus,
    remoteAccessResult,
    agent,
    setAgentRemoteAccess,
    subscription.tier,
    pollForTempUrl,
  ]);

  useEffect(() => {
    if (!agent?.id) {
      return;
    }

    let isSubscribed = true;
    setIsLoadingChatConfig(true);
    setChatConfigError(null);

    api
      .call<{
        success: boolean;
        config?: {
          preferences?: {
            showDesktopStream?: boolean;
            showTerminalStream?: boolean;
          };
        };
      }>({
        method: 'GET',
        path: `/remote-access/agent/${agent.id}/chat-config`,
      })
      .then(response => {
        if (!isSubscribed) return;

        if (response?.success && response.config?.preferences) {
          const { preferences } = response.config;
          setChatPreferences({
            showDesktopStream:
              typeof preferences.showDesktopStream === 'boolean'
                ? preferences.showDesktopStream
                : defaultChatPreferences.showDesktopStream,
            showTerminalStream:
              typeof preferences.showTerminalStream === 'boolean'
                ? preferences.showTerminalStream
                : defaultChatPreferences.showTerminalStream,
          });
        } else {
          setChatPreferences({
            showDesktopStream: defaultChatPreferences.showDesktopStream,
            showTerminalStream: defaultChatPreferences.showTerminalStream,
          });
        }
      })
      .catch(error => {
        if (!isSubscribed) return;
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes('404')) {
          setChatPreferences({
            showDesktopStream: defaultChatPreferences.showDesktopStream,
            showTerminalStream: defaultChatPreferences.showTerminalStream,
          });
        } else {
          console.warn('⚠️ Failed to load chat stream preferences:', error);
          setChatConfigError('Unable to load stream preferences right now.');
        }
      })
      .finally(() => {
        if (isSubscribed) {
          setIsLoadingChatConfig(false);
        }
      });

    return () => {
      isSubscribed = false;
    };
  }, [agent?.id, defaultChatPreferences]);

  const handlePublish = useCallback(async () => {
    if (!agent?.id || domainStatus === 'running') return;

    try {
      // Set up remote chat (domain + enables remoteChatEnabled)
      const result = await setupRemoteAccess('chat');
      if (result) {
        setRemoteAccessResult(result);
      }

      setPublishingEnabled(true);
      await refreshAgents();
      await useAgentStatusStore.getState().refreshAgent(agent.id);
    } catch (error) {
      console.error('Failed to publish chat:', error);
    }
  }, [agent?.id, domainStatus, setupRemoteAccess, refreshAgents]);

  const handleUnpublish = useCallback(async () => {
    if (!agent?.id) return;

    try {
      // Just disable chat - keep the domain if MCP is still enabled
      await api.call({
        method: 'PUT',
        path: `/agents/${agent.id}`,
        body: { remoteChatEnabled: false },
      });

      setPublishingEnabled(false);
      await refreshAgents();
      await useAgentStatusStore.getState().refreshAgent(agent.id);
    } catch (error) {
      console.error('Failed to unpublish chat:', error);
    }
  }, [agent?.id, refreshAgents]);

  const handleCopyUrl = useCallback(() => {
    if (publicChatUrl) {
      copyToClipboard(publicChatUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2000);
    }
  }, [publicChatUrl]);

  const handleOpenUrl = useCallback(() => {
    if (publicChatUrl) {
      window.open(publicChatUrl, '_blank');
    }
  }, [publicChatUrl]);

  const handlePreferenceToggle = useCallback(
    async (preference: 'showDesktopStream' | 'showTerminalStream', value: boolean) => {
      if (!agent?.id) {
        return;
      }

      setChatPreferences(prev => ({
        ...prev,
        [preference]: value,
      }));
      setUpdatingPreference(prev => ({
        ...prev,
        [preference]: true,
      }));

      try {
        const response = await api.call<{
          success: boolean;
          config?: {
            preferences?: {
              showDesktopStream?: boolean;
              showTerminalStream?: boolean;
            };
          };
        }>({
          method: 'PUT',
          path: `/remote-access/agent/${agent.id}/chat-config`,
          body: {
            [preference]: value,
          },
        });

        if (response?.success && response.config?.preferences) {
          const { preferences } = response.config;
          setChatPreferences({
            showDesktopStream:
              typeof preferences.showDesktopStream === 'boolean'
                ? preferences.showDesktopStream
                : defaultChatPreferences.showDesktopStream,
            showTerminalStream:
              typeof preferences.showTerminalStream === 'boolean'
                ? preferences.showTerminalStream
                : defaultChatPreferences.showTerminalStream,
          });
        }
      } catch (error) {
        console.error('❌ Failed to update chat stream preference:', error);
        setChatPreferences(prev => ({
          ...prev,
          [preference]: !value,
        }));
      } finally {
        setUpdatingPreference(prev => ({
          ...prev,
          [preference]: false,
        }));
      }
    },
    [agent?.id, defaultChatPreferences]
  );

  const isPreferenceDisabled = useCallback(
    (preference: 'showDesktopStream' | 'showTerminalStream') =>
      isLoadingChatConfig || Boolean(updatingPreference[preference]),
    [isLoadingChatConfig, updatingPreference]
  );

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Public Chat Interface"
        description="Share your agent with others via a public chat interface. Anyone with the link can chat with your agent."
      >
        <div className="space-y-4">
          {remoteChatEnabled && publicChatUrl ? (
            <div className="space-y-4">
              {/* Status indicator */}
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 bg-green-500 rounded-full animate-pulse"></div>
                <span className="text-sm font-medium text-green-700 dark:text-green-300">
                  Published
                </span>
              </div>

              <div className="space-y-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/70 dark:bg-slate-900/60 p-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      Show Desktop Stream
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Allow public viewers to see live browser or desktop streams.
                    </p>
                  </div>
                  <Switch
                    checked={chatPreferences.showDesktopStream}
                    onChange={value => handlePreferenceToggle('showDesktopStream', value)}
                    disabled={isPreferenceDisabled('showDesktopStream')}
                    className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition ${
                      chatPreferences.showDesktopStream ? 'bg-blue-500' : 'bg-slate-400'
                    } ${isPreferenceDisabled('showDesktopStream') ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
                  >
                    <span
                      className={`inline-block h-5 w-5 transform rounded-full bg-white transition ${
                        chatPreferences.showDesktopStream ? 'translate-x-5' : 'translate-x-1'
                      }`}
                    />
                  </Switch>
                </div>
                <div className="flex items-center justify-between gap-3 border-t border-slate-200 dark:border-slate-700 pt-3">
                  <div>
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      Show Terminal Stream
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Share real-time terminal output with public viewers.
                    </p>
                  </div>
                  <Switch
                    checked={chatPreferences.showTerminalStream}
                    onChange={value => handlePreferenceToggle('showTerminalStream', value)}
                    disabled={isPreferenceDisabled('showTerminalStream')}
                    className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition ${
                      chatPreferences.showTerminalStream ? 'bg-blue-500' : 'bg-slate-400'
                    } ${isPreferenceDisabled('showTerminalStream') ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
                  >
                    <span
                      className={`inline-block h-5 w-5 transform rounded-full bg-white transition ${
                        chatPreferences.showTerminalStream ? 'translate-x-5' : 'translate-x-1'
                      }`}
                    />
                  </Switch>
                </div>
                {chatConfigError ? (
                  <p className="text-xs text-amber-600 dark:text-amber-400">{chatConfigError}</p>
                ) : null}
              </div>

              {/* Public URL display */}
              <div className="p-4 bg-gradient-to-r from-blue-50 to-cyan-50 dark:from-blue-900/20 dark:to-cyan-900/20 border border-blue-200 dark:border-blue-800 rounded-lg">
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2">
                    <MessageCircle className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                    <span className="text-xs font-semibold text-blue-900 dark:text-blue-100">
                      Public Chat URL
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={handleCopyUrl}
                      className="px-3 py-1 text-xs bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 rounded hover:bg-blue-200 dark:hover:bg-blue-900/60 transition-colors flex items-center gap-1"
                    >
                      <Share2 className="w-3 h-3" />
                      {copiedUrl ? 'Copied!' : 'Copy'}
                    </button>
                    <button
                      onClick={handleOpenUrl}
                      className="px-3 py-1 text-xs bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 rounded hover:bg-blue-200 dark:hover:bg-blue-900/60 transition-colors flex items-center gap-1"
                    >
                      <ExternalLink className="w-3 h-3" />
                      Open
                    </button>
                  </div>
                </div>
                <code className="text-sm font-mono text-blue-800 dark:text-blue-200 break-all">
                  {publicChatUrl}
                </code>
              </div>

              {/* Info text */}
              <div className="text-xs text-neutral-600 dark:text-neutral-400 space-y-2">
                <p className="font-medium">Share this link with anyone:</p>
                <ul className="list-disc list-inside space-y-1 ml-2">
                  <li>Users can chat with your agent in a full-screen, mobile-friendly interface</li>
                  <li>No authentication required - anyone with the link can access</li>
                  <li>The agent uses the same tools and configuration as your local agent</li>
                  {subscription.tier === 'free' && (
                    <li className="text-amber-600 dark:text-amber-400">
                      Free tier: URL may change when app restarts
                    </li>
                  )}
                  {subscription.tier !== 'free' && (
                    <li className="text-green-600 dark:text-green-400">
                      Pro/Business: Stable URL that persists across restarts
                    </li>
                  )}
                </ul>
              </div>

              {/* Unpublish button */}
              <div className="flex justify-end pt-2">
                <button
                  onClick={handleUnpublish}
                  className="px-4 py-2 rounded-lg border border-slate-600/60 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/50 transition-colors duration-300 text-sm"
                >
                  Unpublish
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-neutral-500 dark:text-neutral-400">
                <div className="w-2 h-2 bg-neutral-400 rounded-full"></div>
                <span className="text-sm font-medium">Not Published</span>
              </div>

              <p className="text-xs text-neutral-700 dark:text-neutral-300">
                Publish your agent to create a public chat interface that anyone can access.
              </p>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                The chat interface will be mobile-friendly and accessible to anyone with the link.
              </p>

              {/* Publish button */}
              <div className="flex justify-end">
                <GradientButton
                  variant="primary"
                  onClick={handlePublish}
                  disabled={domainStatus === 'running'}
                >
                  <Sparkles className="h-4 w-4" />
                  <span>{domainStatus === 'running' ? 'Publishing...' : 'Publish'}</span>
                </GradientButton>
              </div>

              {/* Show progress if publishing */}
              {domainStatus === 'running' && (
                <div className="mt-4 p-3 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg">
                  <div className="text-xs text-blue-800 dark:text-blue-200">
                    {statusMessage || 'Setting up public access...'}
                  </div>
                  {progress !== undefined && (
                    <div className="mt-2 w-full bg-blue-200 dark:bg-blue-800 rounded-full h-2">
                      <div
                        className="bg-blue-600 dark:bg-blue-400 h-2 rounded-full transition-all duration-300"
                        style={{ width: `${progress}%` }}
                      ></div>
                    </div>
                  )}
                </div>
              )}

              {/* Show error if failed */}
              {error && (
                <div className="mt-4 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
                  <div className="text-xs text-red-800 dark:text-red-200">
                    Failed to publish: {error}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </DetailSectionCard>
    </div>
  );
}
