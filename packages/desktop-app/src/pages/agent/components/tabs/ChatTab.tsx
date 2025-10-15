import { useCallback, useEffect, useMemo, useState } from 'react';

import { AgentConfig } from '@aglit-ai/types';
import { AlertTriangle, ExternalLink, Key, MessageCircle, Share2, Sparkles } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import { GradientButton } from '../../../../components/GradientButton';
import { Dialog } from '../../../../components/Dialog';
import api from '../../../../hooks/api';
import { type RemoteAccessResult, useDomainSetup } from '../../../../hooks/useDomainSetup';
import { useUserContext } from '../../../../hooks/useUser';
import { useAgentStatusStore } from '../../../../stores/agentStatusStore';
import { useAgentStore } from '../../../../stores/agentStore';
import { copyToClipboard } from '../../../../utils/urlUtils';

interface ChatTabProps {
  item: AgentConfig;
}

interface GeneratedApiKey {
  id: string;
  name: string;
  key: string;
  createdAt: string;
  lastUsed?: string;
}

function ToggleButton({
  value,
  onChange,
  disabled,
  ariaLabel,
}: {
  value: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={value}
      aria-label={ariaLabel}
      onClick={() => {
        if (!disabled) {
          onChange(!value);
        }
      }}
      disabled={disabled}
      className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition-colors duration-200 ${
        value ? 'bg-blue-500' : 'bg-slate-500'
      } ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
    >
      <span
        className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform duration-200 ${
          value ? 'translate-x-5' : 'translate-x-1'
        }`}
      />
    </button>
  );
}

export function ChatTab({ item: agent }: ChatTabProps) {
  const [publishingEnabled, setPublishingEnabled] = useState(false);
  const [remoteAccessResult, setRemoteAccessResult] = useState<RemoteAccessResult | null>(null);
  const [pollingTempUrl, setPollingTempUrl] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const defaultChatPreferences = useMemo(
    () => ({
      showBrowserStream: true,
      showTerminalStream: true,
    }),
    []
  );
  const [chatPreferences, setChatPreferences] = useState(() => ({
    showBrowserStream: defaultChatPreferences.showBrowserStream,
    showTerminalStream: defaultChatPreferences.showTerminalStream,
  }));
  const [requireApiKey, setRequireApiKey] = useState(true);
  const [isLoadingChatConfig, setIsLoadingChatConfig] = useState(false);
  const [chatConfigError, setChatConfigError] = useState<string | null>(null);
  const [updatingPreference, setUpdatingPreference] = useState<Record<string, boolean>>({});
  const [isPublishDialogOpen, setIsPublishDialogOpen] = useState(false);
  const [generatedApiKey, setGeneratedApiKey] = useState<GeneratedApiKey | null>(null);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [generatingApiKey, setGeneratingApiKey] = useState(false);
  const [copiedGeneratedKey, setCopiedGeneratedKey] = useState(false);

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
            showBrowserStream?: boolean;
            showTerminalStream?: boolean;
          };
        };
      }>({
        method: 'GET',
        path: `/remote-access/agent/${agent.id}/chat-config`,
      })
      .then(response => {
        if (!isSubscribed) return;

        if (response?.success && response.config) {
          const preferences = response.config.preferences;
          setChatPreferences({
            showBrowserStream:
              typeof preferences?.showBrowserStream === 'boolean'
                ? preferences.showBrowserStream
                : defaultChatPreferences.showBrowserStream,
            showTerminalStream:
              typeof preferences?.showTerminalStream === 'boolean'
                ? preferences.showTerminalStream
                : defaultChatPreferences.showTerminalStream,
          });
          setRequireApiKey(response.config.requireApiKey !== false);
        } else {
          setChatPreferences({
            showBrowserStream: defaultChatPreferences.showBrowserStream,
            showTerminalStream: defaultChatPreferences.showTerminalStream,
          });
          setRequireApiKey(true);
        }
      })
      .catch(error => {
        if (!isSubscribed) return;
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes('404')) {
          setChatPreferences({
            showBrowserStream: defaultChatPreferences.showBrowserStream,
            showTerminalStream: defaultChatPreferences.showTerminalStream,
          });
          setRequireApiKey(true);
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

  const updateChatConfig = useCallback(
    async (changes: {
      showBrowserStream?: boolean;
      showTerminalStream?: boolean;
      requireApiKey?: boolean;
    }) => {
      if (!agent?.id) {
        return;
      }

      const updateKeys = Object.keys(changes) as Array<
        'showBrowserStream' | 'showTerminalStream' | 'requireApiKey'
      >;
      if (updateKeys.length === 0) {
        return;
      }

      const previousPreferences = { ...chatPreferences };
      const previousRequire = requireApiKey;

      setChatConfigError(null);
      setUpdatingPreference(prev => {
        const next = { ...prev };
        updateKeys.forEach(key => {
          next[key] = true;
        });
        return next;
      });

      if (Object.prototype.hasOwnProperty.call(changes, 'showBrowserStream')) {
        setChatPreferences(prev => ({
          ...prev,
          showBrowserStream:
            typeof changes.showBrowserStream === 'boolean'
              ? changes.showBrowserStream
              : prev.showBrowserStream,
        }));
      }
      if (Object.prototype.hasOwnProperty.call(changes, 'showTerminalStream')) {
        setChatPreferences(prev => ({
          ...prev,
          showTerminalStream:
            typeof changes.showTerminalStream === 'boolean'
              ? changes.showTerminalStream
              : prev.showTerminalStream,
        }));
      }
      if (Object.prototype.hasOwnProperty.call(changes, 'requireApiKey')) {
        if (typeof changes.requireApiKey === 'boolean') {
          setRequireApiKey(changes.requireApiKey);
          if (!changes.requireApiKey) {
            setGeneratedApiKey(null);
            setGenerateError(null);
            setCopiedGeneratedKey(false);
          }
        }
      }

      try {
        const response = await api.call<{
          success: boolean;
          config?: {
            preferences?: {
              showBrowserStream?: boolean;
              showTerminalStream?: boolean;
            };
            requireApiKey?: boolean;
          };
        }>({
          method: 'PUT',
          path: `/remote-access/agent/${agent.id}/chat-config`,
          body: changes,
        });

        if (response?.success && response.config) {
          const preferences = response.config.preferences;
          setChatPreferences({
            showBrowserStream:
              typeof preferences?.showBrowserStream === 'boolean'
                ? preferences.showBrowserStream
                : defaultChatPreferences.showBrowserStream,
            showTerminalStream:
              typeof preferences?.showTerminalStream === 'boolean'
                ? preferences.showTerminalStream
                : defaultChatPreferences.showTerminalStream,
          });
          setRequireApiKey(response.config.requireApiKey !== false);
        } else {
          throw new Error('Failed to update chat configuration');
        }
      } catch (error) {
        console.error('Failed to update chat stream preferences:', error);
        setChatConfigError(
          error instanceof Error ? error.message : 'Failed to update stream preferences'
        );
        setChatPreferences(previousPreferences);
        setRequireApiKey(previousRequire);
      } finally {
        setUpdatingPreference(prev => {
          const next = { ...prev };
          updateKeys.forEach(key => {
            delete next[key];
          });
          return next;
        });
      }
    },
    [agent?.id, chatPreferences, requireApiKey, defaultChatPreferences]
  );

  const handlePublish = useCallback(() => {
    if (domainStatus === 'running' || confirmingPublish) {
      return;
    }
    setGeneratedApiKey(null);
    setGenerateError(null);
    setCopiedGeneratedKey(false);
    setPublishError(null);
    setIsPublishDialogOpen(true);
  }, [confirmingPublish, domainStatus]);

  const handleConfirmPublish = useCallback(async () => {
    if (!agent?.id || domainStatus === 'running' || confirmingPublish) return;

    setConfirmingPublish(true);
    setPublishError(null);

    try {
      const result = await setupRemoteAccess('chat');
      if (result) {
        setRemoteAccessResult(result);
      }

      setPublishingEnabled(true);
      await refreshAgents();
      await useAgentStatusStore.getState().refreshAgent(agent.id);
      setIsPublishDialogOpen(false);
      setGeneratedApiKey(null);
      setGenerateError(null);
      setCopiedGeneratedKey(false);
      setPublishError(null);
    } catch (error) {
      console.error('Failed to publish chat:', error);
      setPublishError(error instanceof Error ? error.message : 'Failed to publish chat');
    } finally {
      setConfirmingPublish(false);
    }
  }, [agent?.id, domainStatus, confirmingPublish, setupRemoteAccess, refreshAgents]);

  const handleClosePublishDialog = useCallback(() => {
    if (confirmingPublish) {
      return;
    }
    setIsPublishDialogOpen(false);
    setPublishError(null);
    setGenerateError(null);
    setCopiedGeneratedKey(false);
  }, [confirmingPublish]);

  const handleGenerateApiKey = useCallback(async () => {
    if (!agent?.id) {
      return;
    }

    setGeneratingApiKey(true);
    setGenerateError(null);
    setCopiedGeneratedKey(false);

    try {
      const timestamp = new Date();
      const formatted = timestamp.toISOString().replace('T', ' ').replace(/\..+$/, '');
      const name = `Public Chat ${formatted}`;

      const response = await api.call<GeneratedApiKey>({
        method: 'POST',
        path: `/agents/${agent.id}/api-keys`,
        body: { name },
      });

      setGeneratedApiKey(response);
    } catch (error) {
      setGenerateError(error instanceof Error ? error.message : 'Failed to generate API key');
    } finally {
      setGeneratingApiKey(false);
    }
  }, [agent?.id]);

  const handleCopyGeneratedKey = useCallback(async () => {
    if (!generatedApiKey) {
      return;
    }
    const success = await copyToClipboard(generatedApiKey.key);
    if (success) {
      setCopiedGeneratedKey(true);
      setTimeout(() => setCopiedGeneratedKey(false), 2000);
    }
  }, [generatedApiKey]);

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
    (preference: 'showBrowserStream' | 'showTerminalStream' | 'requireApiKey', value: boolean) => {
      if (preference === 'showBrowserStream') {
        void updateChatConfig({ showBrowserStream: value });
      } else if (preference === 'showTerminalStream') {
        void updateChatConfig({ showTerminalStream: value });
      } else {
        void updateChatConfig({ requireApiKey: value });
      }
    },
    [updateChatConfig]
  );

  const isPreferenceDisabled = useCallback(
    (preference: 'showBrowserStream' | 'showTerminalStream' | 'requireApiKey') =>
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
                      Show Browser Stream
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Allow public viewers to see the agent's live browser feed.
                    </p>
                  </div>
                  <ToggleButton
                    value={chatPreferences.showBrowserStream}
                    onChange={value => handlePreferenceToggle('showBrowserStream', value)}
                    disabled={isPreferenceDisabled('showBrowserStream')}
                    ariaLabel="Toggle browser stream visibility"
                  />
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
                  <ToggleButton
                    value={chatPreferences.showTerminalStream}
                    onChange={value => handlePreferenceToggle('showTerminalStream', value)}
                    disabled={isPreferenceDisabled('showTerminalStream')}
                    ariaLabel="Toggle terminal stream visibility"
                  />
                </div>
                <div className="flex items-center justify-between gap-3 border-t border-slate-200 dark:border-slate-700 pt-3">
                  <div>
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      Require API Key
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Enforce authentication before anyone can access this public chat.
                    </p>
                  </div>
                  <ToggleButton
                    value={requireApiKey}
                    onChange={value => handlePreferenceToggle('requireApiKey', value)}
                    disabled={isPreferenceDisabled('requireApiKey')}
                    ariaLabel="Toggle API key requirement"
                  />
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
