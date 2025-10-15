import { useCallback, useEffect, useMemo, useState } from 'react';

import { AgentConfig } from '@aglit-ai/types';
import {
  AlertTriangle,
  ExternalLink,
  EyeOff,
  Key,
  MessageCircle,
  Monitor,
  Palette,
  Share2,
  ShieldCheck,
  Sparkles,
  TerminalSquare,
} from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import { Dialog } from '../../../../components/Dialog';
import { GradientButton } from '../../../../components/GradientButton';
import { AgentSessionDialog } from '../../../../components/session-viewer/AgentSessionDialog';
import { UpgradePlanDialog } from '../../../../components/UpgradePlanDialog';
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

const THEME_CSS_CHARACTER_LIMIT = 20000;

interface ChatConfigApiResponse {
  success: boolean;
  config?: {
    preferences?: {
      showBrowserStream?: boolean;
      showDesktopStream?: boolean;
      showTerminalStream?: boolean;
      hideToolUse?: boolean;
    };
    requireApiKey?: boolean;
    customThemeCss?: string | null;
  };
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
      hideToolUse: false,
    }),
    []
  );
  const [chatPreferences, setChatPreferences] = useState(() => ({
    showBrowserStream: defaultChatPreferences.showBrowserStream,
    showTerminalStream: defaultChatPreferences.showTerminalStream,
    hideToolUse: defaultChatPreferences.hideToolUse,
  }));
  const [requireApiKey, setRequireApiKey] = useState(true);
  const [isLoadingChatConfig, setIsLoadingChatConfig] = useState(false);
  const [chatConfigError, setChatConfigError] = useState<string | null>(null);
  const [updatingPreference, setUpdatingPreference] = useState<Record<string, boolean>>({});
  const [isPublishDialogOpen, setIsPublishDialogOpen] = useState(false);
  const [confirmingPublish, setConfirmingPublish] = useState(false);
  const [generatedApiKey, setGeneratedApiKey] = useState<GeneratedApiKey | null>(null);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [generatingApiKey, setGeneratingApiKey] = useState(false);
  const [copiedGeneratedKey, setCopiedGeneratedKey] = useState(false);

  const [customThemeCss, setCustomThemeCss] = useState<string | null>(null);
  const [themeCssDraft, setThemeCssDraft] = useState('');
  const [isSavingThemeCss, setIsSavingThemeCss] = useState(false);
  const [themeCssFeedback, setThemeCssFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [isChatBuilderOpen, setIsChatBuilderOpen] = useState(false);
  const [chatBuilderPrompt, setChatBuilderPrompt] = useState<string | null>(null);
  const [configRefreshIndex, setConfigRefreshIndex] = useState(0);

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
      .call<ChatConfigApiResponse>({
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
                : typeof preferences?.showDesktopStream === 'boolean'
                  ? preferences.showDesktopStream
                  : defaultChatPreferences.showBrowserStream,
            showTerminalStream:
              typeof preferences?.showTerminalStream === 'boolean'
                ? preferences.showTerminalStream
                : defaultChatPreferences.showTerminalStream,
            hideToolUse:
              typeof preferences?.hideToolUse === 'boolean'
                ? preferences.hideToolUse
                : defaultChatPreferences.hideToolUse,
          });
          setRequireApiKey(response.config.requireApiKey !== false);
          const themeCss =
            typeof response.config.customThemeCss === 'string'
              ? response.config.customThemeCss
              : null;
          setCustomThemeCss(themeCss);
          setThemeCssDraft(themeCss ?? '');
          setThemeCssFeedback(null);
        } else {
          setChatPreferences({
            showBrowserStream: defaultChatPreferences.showBrowserStream,
            showTerminalStream: defaultChatPreferences.showTerminalStream,
            hideToolUse: defaultChatPreferences.hideToolUse,
          });
          setRequireApiKey(true);
          setCustomThemeCss(null);
          setThemeCssDraft('');
          setThemeCssFeedback(null);
        }
      })
      .catch(error => {
        if (!isSubscribed) return;
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes('404')) {
          setChatPreferences({
            showBrowserStream: defaultChatPreferences.showBrowserStream,
            showTerminalStream: defaultChatPreferences.showTerminalStream,
            hideToolUse: defaultChatPreferences.hideToolUse,
          });
          setRequireApiKey(true);
          setCustomThemeCss(null);
          setThemeCssDraft('');
          setThemeCssFeedback(null);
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
  }, [agent?.id, defaultChatPreferences, configRefreshIndex]);

  const updateChatConfig = useCallback(
    async (changes: {
      showBrowserStream?: boolean;
      showTerminalStream?: boolean;
      hideToolUse?: boolean;
      requireApiKey?: boolean;
    }) => {
      if (!agent?.id) {
        return;
      }

      const updateKeys = Object.keys(changes) as Array<
        'showBrowserStream' | 'showTerminalStream' | 'hideToolUse' | 'requireApiKey'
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
      if (Object.prototype.hasOwnProperty.call(changes, 'hideToolUse')) {
        setChatPreferences(prev => ({
          ...prev,
          hideToolUse:
            typeof changes.hideToolUse === 'boolean'
              ? changes.hideToolUse
              : prev.hideToolUse,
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
        const response = await api.call<ChatConfigApiResponse>({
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
            hideToolUse:
              typeof preferences?.hideToolUse === 'boolean'
                ? preferences.hideToolUse
                : defaultChatPreferences.hideToolUse,
          });
          setRequireApiKey(response.config.requireApiKey !== false);
          if (Object.prototype.hasOwnProperty.call(response.config, 'customThemeCss')) {
            setCustomThemeCss(
              typeof response.config.customThemeCss === 'string'
                ? response.config.customThemeCss
                : null
            );
          }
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
    setIsPublishDialogOpen(true);
  }, [confirmingPublish, domainStatus]);

  const handleConfirmPublish = useCallback(async () => {
    if (!agent?.id || domainStatus === 'running' || confirmingPublish) return;

    setConfirmingPublish(true);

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
    } catch (error) {
      console.error('Failed to publish chat:', error);
    } finally {
      setConfirmingPublish(false);
    }
  }, [agent?.id, domainStatus, confirmingPublish, setupRemoteAccess, refreshAgents]);

  const handleClosePublishDialog = useCallback(() => {
    if (confirmingPublish) {
      return;
    }
    setIsPublishDialogOpen(false);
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
        throwOnHttpError: true,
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
    try {
      await copyToClipboard(generatedApiKey.key);
      setCopiedGeneratedKey(true);
      setTimeout(() => setCopiedGeneratedKey(false), 2000);
    } catch (error) {
      setGenerateError(error instanceof Error ? error.message : 'Failed to copy API key');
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
    (
      preference: 'showBrowserStream' | 'showTerminalStream' | 'hideToolUse' | 'requireApiKey',
      value: boolean
    ) => {
      if (preference === 'showBrowserStream') {
        void updateChatConfig({ showBrowserStream: value });
      } else if (preference === 'showTerminalStream') {
        void updateChatConfig({ showTerminalStream: value });
      } else if (preference === 'hideToolUse') {
        void updateChatConfig({ hideToolUse: value });
      } else {
        void updateChatConfig({ requireApiKey: value });
      }
    },
    [updateChatConfig]
  );

  const isPreferenceDisabled = useCallback(
    (preference: 'showBrowserStream' | 'showTerminalStream' | 'hideToolUse' | 'requireApiKey') =>
      isLoadingChatConfig || Boolean(updatingPreference[preference]),
    [isLoadingChatConfig, updatingPreference]
  );

  const isThemeCssDirty = themeCssDraft !== (customThemeCss ?? '');
  const isThemeCssTooLarge = themeCssDraft.length > THEME_CSS_CHARACTER_LIMIT;
  const canSaveThemeCss = isThemeCssDirty && !isSavingThemeCss && !isThemeCssTooLarge;

  useEffect(() => {
    if (themeCssFeedback?.type !== 'success') {
      return;
    }
    const timeout = window.setTimeout(() => setThemeCssFeedback(null), 3000);
    return () => window.clearTimeout(timeout);
  }, [themeCssFeedback]);

  const handleThemeCssChange = useCallback((value: string) => {
    setThemeCssDraft(value);
    setThemeCssFeedback(null);
  }, []);

  const handleResetThemeCss = useCallback(() => {
    setThemeCssDraft(customThemeCss ?? '');
    setThemeCssFeedback(null);
  }, [customThemeCss]);

  const handleSaveThemeCss = useCallback(async () => {
    if (!agent?.id) {
      return;
    }

    if (themeCssDraft.length > THEME_CSS_CHARACTER_LIMIT) {
      setThemeCssFeedback({
        type: 'error',
        message: `Custom CSS must be under ${THEME_CSS_CHARACTER_LIMIT.toLocaleString()} characters.`,
      });
      return;
    }

    setIsSavingThemeCss(true);
    setThemeCssFeedback(null);

    try {
      const payloadCss = themeCssDraft.trim().length > 0 ? themeCssDraft : null;
      const response = await api.call<ChatConfigApiResponse>({
        method: 'PUT',
        path: `/remote-access/agent/${agent.id}/chat-config`,
        body: { customThemeCss: payloadCss },
      });

      if (response?.success && response.config) {
        const preferences = response.config.preferences;
        setChatPreferences({
          showBrowserStream:
            typeof preferences?.showBrowserStream === 'boolean'
              ? preferences.showBrowserStream
              : typeof preferences?.showDesktopStream === 'boolean'
                ? preferences.showDesktopStream
                : defaultChatPreferences.showBrowserStream,
          showTerminalStream:
            typeof preferences?.showTerminalStream === 'boolean'
              ? preferences.showTerminalStream
              : defaultChatPreferences.showTerminalStream,
          hideToolUse:
            typeof preferences?.hideToolUse === 'boolean'
              ? preferences.hideToolUse
              : defaultChatPreferences.hideToolUse,
        });
        setRequireApiKey(response.config.requireApiKey !== false);
        const nextCss =
          typeof response.config.customThemeCss === 'string'
            ? response.config.customThemeCss
            : null;
        setCustomThemeCss(nextCss);
        setThemeCssDraft(nextCss ?? '');
        setThemeCssFeedback({ type: 'success', message: 'Custom theme updated.' });
        setConfigRefreshIndex(prev => prev + 1);
      } else {
        throw new Error('Failed to update chat configuration');
      }
    } catch (error) {
      console.error('❌ Failed to update custom chat theme:', error);
      setThemeCssFeedback({
        type: 'error',
        message:
          error instanceof Error ? error.message : 'Failed to update custom theme.',
      });
    } finally {
      setIsSavingThemeCss(false);
    }
  }, [agent?.id, themeCssDraft, defaultChatPreferences]);

  const handleOpenChatBuilder = useCallback(() => {
    if (!agent) {
      return;
    }
    const togglesSummary = [
      `- Browser stream: ${chatPreferences.showBrowserStream ? 'enabled' : 'hidden'}`,
      `- Terminal stream: ${chatPreferences.showTerminalStream ? 'enabled' : 'hidden'}`,
      `- Tool activity: ${chatPreferences.hideToolUse ? 'hidden' : 'visible'}`,
      `- API key required: ${requireApiKey ? 'yes' : 'no'}`,
    ].join('\n');
    const cssExcerpt =
      themeCssDraft.trim().length > 0
        ? `Current CSS:\n${themeCssDraft}`
        : 'There is no custom CSS applied yet.';
    const prompt = `We are configuring the public chat experience for the agent \"${agent.name}\" (id: ${agent.id}).\nCurrent remote chat settings:\n${togglesSummary}\n\n${cssExcerpt}\n\nPlease propose improvements to the chat presentation, and use the 1p_chat_builder_update_chat_config tool to apply any changes (including toggles and CSS). When updating CSS, keep it concise and comment important sections.`;
    setChatBuilderPrompt(prompt);
    setIsChatBuilderOpen(true);
  }, [agent, chatPreferences, requireApiKey, themeCssDraft]);

  const handleChatBuilderClose = useCallback(() => {
    setIsChatBuilderOpen(false);
    setChatBuilderPrompt(null);
    setConfigRefreshIndex(prev => prev + 1);
  }, []);

  const isPublished = remoteChatEnabled && Boolean(publicChatUrl);

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Public Chat Interface"
        description="Share your agent with others via a public chat interface. Anyone with the link can chat with your agent."
      >
        <div className="space-y-6">
          <div
            className={`flex flex-wrap items-center justify-between gap-4 rounded-2xl px-5 py-4 text-white ${
              isPublished
                ? 'bg-gradient-to-r from-emerald-500/90 via-sky-500/90 to-blue-500/90'
                : 'bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900'
            }`}
          >
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-full bg-white/20 backdrop-blur">
                {isPublished ? (
                  <MessageCircle className="h-5 w-5" />
                ) : (
                  <Sparkles className="h-5 w-5" />
                )}
              </div>
              <div>
                <p className="text-sm font-semibold uppercase tracking-wide text-white/90">
                  {isPublished ? 'Public chat live' : 'Publish your public chat'}
                </p>
                <p className="text-xs text-white/80">
                  {isPublished
                    ? 'Share your link and fine-tune what viewers can see in real time.'
                    : 'Configure the experience now—publish when you are ready to share the link.'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 text-sm font-medium">
              <span
                className={`inline-flex h-2.5 w-2.5 rounded-full ${
                  isPublished ? 'animate-pulse bg-emerald-200' : 'bg-amber-300'
                }`}
              ></span>
              {isPublished ? 'Published' : 'Not published'}
            </div>
          </div>

          <div className="space-y-6">
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              <div className="flex items-start justify-between gap-4 rounded-xl border border-slate-200/70 bg-white p-4 shadow-sm dark:border-slate-700/70 dark:bg-slate-950/50">
                <div className="flex items-start gap-3">
                  <div className="mt-1 flex h-8 w-8 items-center justify-center rounded-lg bg-sky-100 text-sky-600 dark:bg-sky-900/40 dark:text-sky-300">
                    <Monitor className="h-4 w-4" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Show Browser Stream
                    </p>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      Allow viewers to follow the agent&apos;s live browsing session.
                    </p>
                  </div>
                </div>
                <ToggleButton
                  value={chatPreferences.showBrowserStream}
                  onChange={value => handlePreferenceToggle('showBrowserStream', value)}
                  disabled={!isPublished || isPreferenceDisabled('showBrowserStream')}
                  ariaLabel="Toggle browser stream visibility"
                />
              </div>
              <div className="flex items-start justify-between gap-4 rounded-xl border border-slate-200/70 bg-white p-4 shadow-sm dark:border-slate-700/70 dark:bg-slate-950/50">
                <div className="flex items-start gap-3">
                  <div className="mt-1 flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-600 dark:bg-slate-800/70 dark:text-slate-300">
                    <TerminalSquare className="h-4 w-4" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Show Terminal Stream
                    </p>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      Share live command output with public viewers.
                    </p>
                  </div>
                </div>
                <ToggleButton
                  value={chatPreferences.showTerminalStream}
                  onChange={value => handlePreferenceToggle('showTerminalStream', value)}
                  disabled={!isPublished || isPreferenceDisabled('showTerminalStream')}
                  ariaLabel="Toggle terminal stream visibility"
                />
              </div>
              <div className="flex items-start justify-between gap-4 rounded-xl border border-slate-200/70 bg-white p-4 shadow-sm dark:border-slate-700/70 dark:bg-slate-950/50">
                <div className="flex items-start gap-3">
                  <div className="mt-1 flex h-8 w-8 items-center justify-center rounded-lg bg-purple-100 text-purple-600 dark:bg-purple-900/40 dark:text-purple-300">
                    <EyeOff className="h-4 w-4" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Hide Tool Activity
                    </p>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      Remove tool execution details from the public conversation timeline.
                    </p>
                  </div>
                </div>
                <ToggleButton
                  value={chatPreferences.hideToolUse}
                  onChange={value => handlePreferenceToggle('hideToolUse', value)}
                  disabled={!isPublished || isPreferenceDisabled('hideToolUse')}
                  ariaLabel="Toggle tool activity visibility"
                />
              </div>
              <div className="flex items-start justify-between gap-4 rounded-xl border border-slate-200/70 bg-white p-4 shadow-sm dark:border-slate-700/70 dark:bg-slate-950/50">
                <div className="flex items-start gap-3">
                  <div className="mt-1 flex h-8 w-8 items-center justify-center rounded-lg bg-blue-100 text-blue-600 dark:bg-blue-900/40 dark:text-blue-300">
                    <Key className="h-4 w-4" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Require API Key
                    </p>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      Enforce authentication before anyone can access this chat.
                    </p>
                  </div>
                </div>
                <ToggleButton
                  value={requireApiKey}
                  onChange={value => handlePreferenceToggle('requireApiKey', value)}
                  disabled={!isPublished || isPreferenceDisabled('requireApiKey')}
                  ariaLabel="Toggle API key requirement"
                />
              </div>
            </div>
            {!isPublished ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Publish your chat to enable these viewer controls.
              </p>
            ) : null}
            {chatConfigError ? (
              <p className="text-xs text-amber-600 dark:text-amber-400">{chatConfigError}</p>
            ) : null}

            <div className="rounded-xl border border-slate-200/70 bg-white p-5 dark:border-slate-700/70 dark:bg-slate-950/50">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-100 text-indigo-600 dark:bg-indigo-900/40 dark:text-indigo-300">
                    <Palette className="h-4 w-4" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Custom Theme CSS
                    </p>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      Style the public chat interface with optional CSS overrides.
                    </p>
                  </div>
                </div>
                {themeCssFeedback ? (
                  <span
                    className={`text-xs font-medium ${
                      themeCssFeedback.type === 'success'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {themeCssFeedback.message}
                  </span>
                ) : null}
              </div>
              <textarea
                value={themeCssDraft}
                onChange={event => handleThemeCssChange(event.target.value)}
                placeholder=".public-chat-container { background: #0b1120; }"
                rows={6}
                className="mt-4 w-full rounded-lg border border-slate-200 bg-white/70 px-3 py-2 text-sm font-mono text-slate-800 shadow-inner transition focus:border-sky-400 focus:outline-none dark:border-slate-700 dark:bg-slate-950/60 dark:text-slate-200 dark:focus:border-sky-500"
              />
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex flex-col gap-1 text-slate-500 dark:text-slate-400 sm:flex-row sm:items-center">
                  <span
                    className={isThemeCssTooLarge ? 'text-amber-600 dark:text-amber-400' : undefined}
                  >
                    {themeCssDraft.length.toLocaleString()} /{' '}
                    {THEME_CSS_CHARACTER_LIMIT.toLocaleString()} characters
                  </span>
                  {isThemeCssTooLarge ? (
                    <span className="text-amber-600 dark:text-amber-400">
                      Trim your CSS to stay within the limit.
                    </span>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleResetThemeCss}
                    disabled={!isThemeCssDirty || isSavingThemeCss}
                    className={`rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-800/70 ${
                      !isThemeCssDirty || isSavingThemeCss ? 'cursor-not-allowed opacity-60' : ''
                    }`}
                  >
                    Reset
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void handleSaveThemeCss();
                    }}
                    disabled={!canSaveThemeCss}
                    className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-sky-500 disabled:cursor-not-allowed disabled:bg-sky-400/50 dark:bg-sky-500 dark:hover:bg-sky-400"
                  >
                    {isSavingThemeCss ? 'Saving…' : 'Save CSS'}
                  </button>
                </div>
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-slate-300 bg-slate-50/70 px-3 py-3 text-xs text-slate-600 dark:border-slate-700/60 dark:bg-slate-900/40 dark:text-slate-400">
                <span>
                  Need a hand designing the public chat? Launch the Chat Builder Agent to iterate on
                  these settings.
                </span>
                <button
                  type="button"
                  onClick={handleOpenChatBuilder}
                  disabled={isChatBuilderOpen}
                  className="inline-flex items-center gap-1 rounded-md bg-slate-900/90 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-slate-800/90 disabled:cursor-not-allowed disabled:bg-slate-700/50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Launch Builder Agent</span>
                </button>
              </div>
            </div>

            <div className="space-y-4 rounded-xl border border-blue-200/80 bg-blue-50/70 p-5 dark:border-blue-900/50 dark:bg-blue-950/30">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-blue-900 dark:text-blue-200">
                  <Share2 className="h-4 w-4" />
                  <span className="text-xs font-semibold uppercase tracking-wide">
                    Public chat URL
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleCopyUrl}
                    disabled={!isPublished || !publicChatUrl}
                    className={`flex items-center gap-1 rounded px-3 py-1 text-xs font-medium transition-colors ${
                      isPublished && publicChatUrl
                        ? 'text-blue-700 hover:bg-blue-200 dark:bg-blue-900/40 dark:text-blue-300 dark:hover:bg-blue-900/60'
                        : 'cursor-not-allowed bg-blue-100/40 text-blue-400 dark:bg-blue-900/20 dark:text-blue-600'
                    }`}
                  >
                    <Share2 className="h-3 w-3" />
                    {copiedUrl ? 'Copied!' : 'Copy'}
                  </button>
                  <button
                    onClick={handleOpenUrl}
                    disabled={!isPublished || !publicChatUrl}
                    className={`flex items-center gap-1 rounded px-3 py-1 text-xs font-medium transition-colors ${
                      isPublished && publicChatUrl
                        ? 'text-blue-700 hover:bg-blue-200 dark:bg-blue-900/40 dark:text-blue-300 dark:hover:bg-blue-900/60'
                        : 'cursor-not-allowed bg-blue-100/40 text-blue-400 dark:bg-blue-900/20 dark:text-blue-600'
                    }`}
                  >
                    <ExternalLink className="h-3 w-3" />
                    Open
                  </button>
                </div>
              </div>
              <code className="block break-all rounded bg-white/70 px-4 py-3 font-mono text-sm text-blue-800 shadow-inner dark:bg-blue-950/60 dark:text-blue-100">
                {isPublished && publicChatUrl
                  ? publicChatUrl
                  : 'Publish to generate a shareable URL'}
              </code>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-xl border border-slate-200/70 bg-white p-5 dark:border-slate-700/70 dark:bg-slate-950/50">
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Share this link with anyone
                </p>
                <div className="mt-3 space-y-3 text-xs text-slate-600 dark:text-slate-400">
                  <div className="flex items-start gap-2">
                    <Sparkles className="mt-0.5 h-3.5 w-3.5 text-sky-500 dark:text-sky-300" />
                    <span>
                      {isPublished
                        ? 'Deliver a full-screen, mobile-friendly chat experience.'
                        : 'Once published, your chat opens in a full-screen, mobile-friendly interface.'}
                    </span>
                  </div>
                  <div className="flex items-start gap-2">
                    <MessageCircle className="mt-0.5 h-3.5 w-3.5 text-emerald-500 dark:text-emerald-300" />
                    <span>
                      {isPublished
                        ? 'The agent uses the same tools and configuration as your local setup.'
                        : 'Everyone will interact with the same tools and configuration as your local agent.'}
                    </span>
                  </div>
                  {subscription.tier === 'free' ? (
                    <div className="flex flex-col gap-2 text-amber-600 dark:text-amber-400">
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5" />
                        <span>Free tier: the URL may rotate when the app restarts.</span>
                      </div>
                      <UpgradePlanDialog
                        currentTier={subscription.tier as any}
                        size="sm"
                        variant="primary-light"
                        className="text-xs font-medium text-amber-700 hover:text-amber-600 transition-colors dark:text-amber-300 dark:hover:text-amber-200"
                      >
                        Upgrade your plan for a permanent public URL
                      </UpgradePlanDialog>
                    </div>
                  ) : (
                    <div className="flex items-start gap-2 text-emerald-600 dark:text-emerald-400">
                      <ShieldCheck className="mt-0.5 h-3.5 w-3.5" />
                      <span>Pro/Business: enjoy a stable URL that persists across restarts.</span>
                    </div>
                  )}
                </div>
              </div>
              <div className="flex h-full flex-col justify-between gap-4 rounded-xl border border-slate-200/70 bg-white p-5 dark:border-slate-700/70 dark:bg-slate-950/50">
                <div className="space-y-3 text-xs text-slate-600 dark:text-slate-400">
                  <div className="flex items-start gap-3">
                    <Key className="mt-0.5 h-4 w-4 text-blue-600 dark:text-blue-300" />
                    <p>
                      Toggle API key protection{' '}
                      {isPublished
                        ? 'whenever you need to adjust access.'
                        : 'as soon as your chat is live to gate access.'}
                    </p>
                  </div>
                  <div className="flex items-start gap-3">
                    <AlertTriangle className="mt-0.5 h-4 w-4 text-amber-500 dark:text-amber-300" />
                    <p>
                      {isPublished
                        ? 'Unpublish instantly if you want to pause access while keeping your configuration.'
                        : 'Publishing sets up secure tunneling automatically; you can unpublish at any time.'}
                    </p>
                  </div>
                </div>
                <div className="flex justify-end">
                  {isPublished ? (
                    <button
                      onClick={handleUnpublish}
                      className="rounded-lg border border-slate-600/50 px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-500/60 dark:text-slate-200 dark:hover:bg-slate-800/60"
                    >
                      Unpublish
                    </button>
                  ) : (
                    <GradientButton
                      variant="primary"
                      onClick={handlePublish}
                      disabled={domainStatus === 'running'}
                    >
                      <Sparkles className="h-4 w-4" />
                      <span>{domainStatus === 'running' ? 'Publishing...' : 'Publish'}</span>
                    </GradientButton>
                  )}
                </div>
              </div>
            </div>

            {domainStatus === 'running' && (
              <div className="rounded-xl border border-blue-200/80 bg-blue-50/70 p-4 text-xs text-blue-900 dark:border-blue-900/60 dark:bg-blue-950/30 dark:text-blue-200">
                <div>{statusMessage || 'Setting up secure public access...'}</div>
                {progress !== undefined && (
                  <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-blue-200/70 dark:bg-blue-900/40">
                    <div
                      className="h-2 rounded-full bg-blue-600 transition-all duration-300 dark:bg-blue-400"
                      style={{ width: `${progress}%` }}
                    ></div>
                  </div>
                )}
              </div>
            )}

            {error && (
              <div className="rounded-xl border border-red-200/70 bg-red-50/70 p-4 text-xs text-red-800 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200">
                Failed to publish: {error}
              </div>
            )}
          </div>
        </div>
      </DetailSectionCard>
      {isChatBuilderOpen ? (
        <AgentSessionDialog
          isOpen={isChatBuilderOpen}
          onClose={handleChatBuilderClose}
          agentId="chat-builder"
          provider="claude"
          initialMessage={chatBuilderPrompt ?? undefined}
          autoLaunch={Boolean(chatBuilderPrompt)}
          shouldPrefillInitialMessage={Boolean(chatBuilderPrompt)}
          inlineModeOverride
          streamPreferencesOverride={{
            browser: chatPreferences.showBrowserStream,
            terminal: chatPreferences.showTerminalStream,
          }}
          hideToolEvents={false}
          agentConfigOverride={agent}
        />
      ) : null}
    </div>
  );
}
