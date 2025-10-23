import { useCallback, useEffect, useMemo, useState } from 'react';

import { AgentConfig } from '@aglit-ai/types';
import { ExternalLink, Key, Loader2, Share2, Sparkles } from 'lucide-react';

import { GradientButton } from '../../../../components/GradientButton';
import api from '../../../../hooks/api';
import { type RemoteAccessResult, useDomainSetup } from '../../../../hooks/useDomainSetup';
import { useUserContext } from '../../../../hooks/useUser';
import { useAgentStatusStore } from '../../../../stores/agentStatusStore';
import { useAgentStore } from '../../../../stores/agentStore';
import { copyToClipboard } from '../../../../utils/urlUtils';
import { PublishConfiguratorDialog } from '../shared/PublishConfiguratorDialog';
import { PublishModal } from '../shared/PublishModal';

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

type TabId = 'public' | 'anywhere';

type StatusDotState = 'active' | 'pending' | 'inactive';

const PUBLISH_TABS: Array<{ id: TabId; label: string }> = [
  { id: 'public', label: 'Public Chat' },
  { id: 'anywhere', label: 'Anywhere Access' },
];

const StatusDot = ({ state }: { state: StatusDotState }) => {
  const baseClasses = 'absolute inset-0 rounded-full';

  if (state === 'active') {
    return (
      <span className="relative inline-flex h-2.5 w-2.5 flex-shrink-0 items-center justify-center">
        <span className={`${baseClasses} bg-emerald-500`} />
        <span className={`${baseClasses} bg-emerald-500 opacity-60 animate-ping`} />
        <span className={`${baseClasses} bg-emerald-400 opacity-40 animate-pulse`} />
      </span>
    );
  }

  if (state === 'pending') {
    return (
      <span className="relative inline-flex h-2.5 w-2.5 flex-shrink-0 items-center justify-center">
        <span className={`${baseClasses} bg-amber-400 animate-pulse`} />
      </span>
    );
  }

  return (
    <span className="relative inline-flex h-2.5 w-2.5 flex-shrink-0 items-center justify-center">
      <span className={`${baseClasses} bg-slate-500`} />
    </span>
  );
};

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

export default ChatTab;
export { ChatTab };
function ChatTab({ item }: ChatTabProps) {
  const agent = item;
  const [remoteAccessResult, setRemoteAccessResult] = useState<RemoteAccessResult | null>(null);
  const [pollingTempUrl, setPollingTempUrl] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const defaultChatPreferences = useMemo(
    () => ({
      showBrowserStream: true,
      showTerminalStream: true,
      showToolActivity: true,
    }),
    []
  );
  const [chatPreferences, setChatPreferences] = useState(() => ({
    showBrowserStream: defaultChatPreferences.showBrowserStream,
    showTerminalStream: defaultChatPreferences.showTerminalStream,
    showToolActivity: defaultChatPreferences.showToolActivity,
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
  const [publishDialogTab, setPublishDialogTab] = useState<TabId>('public');
  const handlePublishDialogTabChange = useCallback((tab: TabId) => {
    setPublishDialogTab(tab);
  }, []);

  const [activeTab, setActiveTab] = useState<TabId>('public');
  const [anywhereError, setAnywhereError] = useState<string | null>(null);
  const [updatingAnywhere, setUpdatingAnywhere] = useState(false);
  const [copiedAnywhereUrl, setCopiedAnywhereUrl] = useState(false);
  const [anywhereLoading, setAnywhereLoading] = useState(false);

  // Get user subscription info
  const { subscription, syncSubscriptionStatus } = useUserContext();
  const subscriptionTier = subscription?.tier ?? 'free';

  // Get agent status from store
  const agentStatus = useAgentStatusStore(state =>
    agent?.id ? state.getAgentStatus(agent.id) : null
  );
  const {
    remotePublicChatEnabled,
    remotePublicChatDomain,
    remotePublicChatUrl,
    remoteUserChatEnabled,
    remoteUserChatUrl,
    tunnelUrl,
  } = agentStatus || {
    remotePublicChatEnabled: false,
    remotePublicChatDomain: null,
    remotePublicChatUrl: null,
    remoteUserChatEnabled: false,
    remoteUserChatUrl: null,
    tunnelUrl: null,
  };

  const { setAgentRemoteAccess, refreshAgents } = useAgentStore();
  const { setupRemoteAccess, reset: resetDomainSetup, status: domainStatus, progress, statusMessage, error } =
    useDomainSetup(agent?.id);

  // Derive the public chat URL
  const publicChatUrl =
    remotePublicChatUrl ??
    (subscriptionTier !== 'free' && remotePublicChatDomain
      ? `https://${remotePublicChatDomain}/chat`
      : tunnelUrl
        ? `https://${tunnelUrl}/chat`
        : remotePublicChatDomain
          ? `https://${remotePublicChatDomain}/chat`
          : '');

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
              setAgentRemoteAccess(agent.id, true, undefined, undefined, undefined);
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

  const anywhereEnabled = remoteUserChatEnabled;
  const anywhereDisplayUrl = useMemo(() => {
    if (remoteUserChatUrl && remoteUserChatUrl.length > 0) {
      return remoteUserChatUrl;
    }
    if (!agent?.id) {
      return '';
    }
    return `https://app.aglit.ai/chat?agentId=${encodeURIComponent(agent.id)}`;
  }, [remoteUserChatUrl, agent?.id]);

  const handleUpdateAnywhereAccess = useCallback(
    async (enable: boolean) => {
      if (!agent?.id) {
        return;
      }

      setUpdatingAnywhere(true);
       setAnywhereLoading(true);
      setAnywhereError(null);
      try {
        if (enable) {
          await api.call({
            method: 'POST',
            path: '/remote-access/configure',
            body: { agentId: agent.id, type: 'user-chat' },
          });
        } else {
          await api.call({
            method: 'POST',
            path: '/remote-access/unpublish',
            body: { agentId: agent.id, type: 'user-chat' },
          });
        }

        await useAgentStatusStore.getState().refreshAgent(agent.id);
        await refreshAgents();
      } catch (error) {
        console.error('Failed to update Anywhere Access:', error);
        setAnywhereError(
          error instanceof Error ? error.message : 'Failed to update Anywhere Access'
        );
      } finally {
        setUpdatingAnywhere(false);
        setAnywhereLoading(false);
      }
    },
    [agent?.id, refreshAgents]
  );

  const handleCopyAnywhereUrl = useCallback(() => {
    if (!anywhereDisplayUrl) {
      return;
    }
    copyToClipboard(anywhereDisplayUrl);
    setCopiedAnywhereUrl(true);
    setTimeout(() => setCopiedAnywhereUrl(false), 2000);
  }, [anywhereDisplayUrl]);

  const handleOpenAnywhereUrl = useCallback(() => {
    if (!anywhereDisplayUrl) {
      return;
    }
    window.open(anywhereDisplayUrl, '_blank');
  }, [anywhereDisplayUrl]);

  const handleRefreshAnywhere = useCallback(() => {
    if (!agent?.id) {
      return;
    }
    setAnywhereLoading(true);
    void useAgentStatusStore
      .getState()
      .refreshAgent(agent.id)
      .catch(error => {
        console.error('Failed to refresh Anywhere Access status:', error);
      })
      .finally(() => {
        setAnywhereLoading(false);
      });
  }, [agent?.id]);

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
        if (subscriptionTier === 'free') {
          if (agent?.id) {
            useAgentStatusStore.getState().refreshAgent(agent.id);
          }
          pollForTempUrl(agent.id);
        } else {
          if (remoteAccessResult && agent) {
            const derivedPublicUrl = remoteAccessResult.domain
              ? `https://${remoteAccessResult.domain}/chat`
              : remoteAccessResult.tunnel?.url
                ? `https://${remoteAccessResult.tunnel.url}/chat`
                : null;
            setAgentRemoteAccess(
              agent.id,
              true,
              remoteAccessResult.domain,
              remoteAccessResult.publicKey,
              derivedPublicUrl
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
    subscriptionTier,
    pollForTempUrl,
  ]);

  useEffect(() => {
    setCopiedUrl(false);
  }, [publicChatUrl]);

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
            showToolActivity:
              typeof preferences?.hideToolUse === 'boolean'
                ? !preferences.hideToolUse
                : defaultChatPreferences.showToolActivity,
          });
          setRequireApiKey(response.config.requireApiKey !== false);
        } else {
          setChatPreferences({
            showBrowserStream: defaultChatPreferences.showBrowserStream,
            showTerminalStream: defaultChatPreferences.showTerminalStream,
            showToolActivity: defaultChatPreferences.showToolActivity,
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
            showToolActivity: defaultChatPreferences.showToolActivity,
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
      showToolActivity?: boolean;
      requireApiKey?: boolean;
    }) => {
      if (!agent?.id) {
        return;
      }

      const updateKeys = Object.keys(changes) as Array<
        'showBrowserStream' | 'showTerminalStream' | 'showToolActivity' | 'requireApiKey'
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
      if (Object.prototype.hasOwnProperty.call(changes, 'showToolActivity')) {
        setChatPreferences(prev => ({
          ...prev,
          showToolActivity:
            typeof changes.showToolActivity === 'boolean'
              ? changes.showToolActivity
              : prev.showToolActivity,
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
        const payload: Record<string, unknown> = {};
        if (typeof changes.showBrowserStream === 'boolean') {
          payload.showBrowserStream = changes.showBrowserStream;
        }
        if (typeof changes.showTerminalStream === 'boolean') {
          payload.showTerminalStream = changes.showTerminalStream;
        }
        if (typeof changes.showToolActivity === 'boolean') {
          payload.hideToolUse = !changes.showToolActivity;
        }
        if (typeof changes.requireApiKey === 'boolean') {
          payload.requireApiKey = changes.requireApiKey;
        }

        const response = await api.call<ChatConfigApiResponse>({
          method: 'PUT',
          path: `/remote-access/agent/${agent.id}/chat-config`,
          body: payload,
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
            showToolActivity:
              typeof preferences?.hideToolUse === 'boolean'
                ? !preferences.hideToolUse
                : defaultChatPreferences.showToolActivity,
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
    setCopiedUrl(false);
    setPublishDialogTab('public');
    setIsPublishDialogOpen(true);
  }, [confirmingPublish, domainStatus]);

  const handleConfirmPublish = useCallback(async () => {
    if (!agent?.id || domainStatus === 'running' || confirmingPublish) return;

    setConfirmingPublish(true);

    try {
      setGenerateError(null);
      setCopiedGeneratedKey(false);
      const result = await setupRemoteAccess('public-chat');
      if (result) {
        setRemoteAccessResult(result);
      }

      await refreshAgents();
      await useAgentStatusStore.getState().refreshAgent(agent.id);
    } catch (error) {
      console.error('Failed to publish chat:', error);
    } finally {
      setConfirmingPublish(false);
    }
  }, [agent?.id, domainStatus, confirmingPublish, setupRemoteAccess, refreshAgents]);

  const handleClosePublishDialog = useCallback(() => {
    if (confirmingPublish || domainStatus === 'running') {
      return;
    }
    setIsPublishDialogOpen(false);
    setGenerateError(null);
    setCopiedGeneratedKey(false);
    setPublishDialogTab('public');
    resetDomainSetup();
  }, [confirmingPublish, domainStatus, resetDomainSetup]);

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
      await api.call({
        method: 'POST',
        path: '/remote-access/unpublish',
        body: { agentId: agent.id, type: 'public-chat' },
      });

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
      preference: 'showBrowserStream' | 'showTerminalStream' | 'showToolActivity' | 'requireApiKey',
      value: boolean
    ) => {
      if (preference === 'showBrowserStream') {
        void updateChatConfig({ showBrowserStream: value });
      } else if (preference === 'showTerminalStream') {
        void updateChatConfig({ showTerminalStream: value });
      } else if (preference === 'showToolActivity') {
        void updateChatConfig({ showToolActivity: value });
      } else {
        void updateChatConfig({ requireApiKey: value });
      }
    },
    [updateChatConfig]
  );

  const isPreferenceDisabled = useCallback(
    (preference: 'showBrowserStream' | 'showTerminalStream' | 'showToolActivity' | 'requireApiKey') =>
      isLoadingChatConfig || Boolean(updatingPreference[preference]),
    [isLoadingChatConfig, updatingPreference]
  );

  const isPublished = remotePublicChatEnabled && Boolean(publicChatUrl);
  const publicStatusState: StatusDotState =
    domainStatus === 'running'
      ? 'pending'
      : isPublished
        ? 'active'
        : 'inactive';

  const anywhereStatusState: StatusDotState =
    anywhereLoading || updatingAnywhere
      ? 'pending'
      : anywhereEnabled
        ? 'active'
        : 'inactive';
  const tabs: Array<{ id: TabId; label: string; subtitle: string }> = [
    {
      id: 'public',
      label: 'Public Chat',
      subtitle: 'Share a simple chat link that anyone can use.',
    },
    {
      id: 'anywhere',
      label: 'Anywhere Access',
      subtitle: 'Reach this agent from app.aglit.ai with your Aglit account.',
    },
  ];

  const activeTabMeta = tabs.find(tab => tab.id === activeTab);

  const renderPublicTab = () => {
    const statusLabel =
      domainStatus === 'running'
        ? 'Publishing…'
        : isPublished
          ? 'Public chat live'
          : 'Public chat offline';

    const helperText =
      domainStatus === 'running'
        ? statusMessage || 'Provisioning a secure tunnel…'
        : isPublished
          ? 'Share this link with anyone to let them chat with your agent.'
          : 'Publish to spin up a secure remote chat experience.';

    return (
      <div className="rounded-2xl border border-slate-700/50 bg-slate-900/40 p-5 space-y-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-300/80">
              <StatusDot state={publicStatusState} />
              <span>{statusLabel}</span>
            </div>
            <p className="mt-2 text-sm text-slate-300/80">{helperText}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isPublished ? (
              <button
                type="button"
                onClick={handleUnpublish}
                disabled={domainStatus === 'running'}
                className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
              >
                Unpublish
              </button>
            ) : null}
            <GradientButton
              variant="primary"
              onClick={handlePublish}
              disabled={domainStatus === 'running' || confirmingPublish}
              className="px-4 py-2"
            >
              {domainStatus === 'running' || confirmingPublish ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              <span>
                {isPublished
                  ? 'Manage publishing'
                  : domainStatus === 'running'
                    ? 'Publishing…'
                    : 'Publish'}
              </span>
            </GradientButton>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-300/80">
            <Share2 className="h-3 w-3" />
            <span>Public link</span>
          </div>
          <div className="rounded-lg border border-dashed border-slate-600/60 bg-slate-950/60 px-4 py-3 font-mono text-sm text-slate-100">
            {isPublished && publicChatUrl ? publicChatUrl : 'Publish to generate a shareable URL.'}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCopyUrl}
              disabled={!isPublished || !publicChatUrl}
              className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Share2 className="h-3 w-3" />
              {copiedUrl ? 'Copied!' : 'Copy'}
            </button>
            <button
              type="button"
              onClick={handleOpenUrl}
              disabled={!isPublished || !publicChatUrl}
              className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <ExternalLink className="h-3 w-3" />
              Open
            </button>
          </div>
        </div>

        {domainStatus === 'running' ? (
          <div className="rounded-lg border border-slate-700/40 bg-slate-900/50 px-4 py-3 text-xs text-slate-300/90">
            <div>{statusMessage || 'Provisioning secure tunnel…'}</div>
            {typeof progress === 'number' ? (
              <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-800/60">
                <div
                  className="h-full rounded-full bg-cyan-400 transition-all duration-300"
                  style={{ width: `${Math.min(Math.max(progress, 8), 100)}%` }}
                />
              </div>
            ) : null}
          </div>
        ) : null}

        {error ? (
          <div className="text-xs text-rose-300">Failed to publish: {error}</div>
        ) : null}
      </div>
    );
  };

  const renderAnywhereTab = () => {
    const statusLabel = anywhereLoading || updatingAnywhere
      ? 'Updating status…'
      : anywhereEnabled
        ? 'Anywhere Access enabled'
        : 'Anywhere Access disabled';

    const helperText = anywhereEnabled
      ? 'Use this signed link from app.aglit.ai while the desktop app stays online.'
      : 'Enable this to access the agent securely from app.aglit.ai/chat.';

    const hasUrl = anywhereEnabled && Boolean(anywhereDisplayUrl);
    const displayUrl = hasUrl
      ? anywhereDisplayUrl
      : 'Enable Anywhere Access to generate a signed URL.';

    return (
      <div className="rounded-2xl border border-slate-700/50 bg-slate-900/40 p-5 space-y-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-300/80">
              <StatusDot state={anywhereStatusState} />
              <span>{statusLabel}</span>
            </div>
            <p className="mt-2 text-sm text-slate-300/80">{helperText}</p>
            {subscriptionTier === 'free' ? (
              <p className="mt-2 text-xs text-amber-400/90">
                Upgrade to Pro to keep Anywhere Access running outside your network.
              </p>
            ) : null}
            {anywhereError ? (
              <p className="mt-2 text-xs text-rose-300">{anywhereError}</p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {anywhereEnabled ? (
              <button
                type="button"
                onClick={() => handleUpdateAnywhereAccess(false)}
                disabled={updatingAnywhere}
                className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
              >
                Disable
              </button>
            ) : (
              <GradientButton
                variant="primary"
                onClick={() => handleUpdateAnywhereAccess(true)}
                disabled={updatingAnywhere || subscriptionTier === 'free'}
                className="px-4 py-2"
              >
                {updatingAnywhere ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Key className="h-4 w-4" />
                )}
                <span>{updatingAnywhere ? 'Updating…' : 'Enable Anywhere Access'}</span>
              </GradientButton>
            )}
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-300/80">
            <Share2 className="h-3 w-3" />
            <span>Signed link</span>
            {anywhereLoading || updatingAnywhere ? (
              <Loader2 className="h-3 w-3 animate-spin text-slate-300" />
            ) : null}
          </div>
          <div className="rounded-lg border border-dashed border-slate-600/60 bg-slate-950/60 px-4 py-3 font-mono text-sm text-slate-100">
            {displayUrl}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCopyAnywhereUrl}
              disabled={!hasUrl || anywhereLoading || updatingAnywhere}
              className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Share2 className="h-3 w-3" />
              {copiedAnywhereUrl ? 'Copied!' : 'Copy'}
            </button>
            <button
              type="button"
              onClick={handleOpenAnywhereUrl}
              disabled={!hasUrl || anywhereLoading || updatingAnywhere}
              className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <ExternalLink className="h-3 w-3" />
              Open
            </button>
            <button
              type="button"
              onClick={handleRefreshAnywhere}
              disabled={anywhereLoading || updatingAnywhere}
              className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {anywhereLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
              <span>{anywhereLoading ? 'Refreshing…' : 'Refresh status'}</span>
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6 py-6">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-2">
          {tabs.map(tab => {
            const tabState = tab.id === 'public' ? publicStatusState : anywhereStatusState;
            const isActiveTab = activeTab === tab.id;

            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-medium transition ${
                  isActiveTab
                    ? 'border-slate-500 bg-slate-800 text-white shadow'
                    : 'border-slate-700 bg-slate-900/40 text-slate-300 hover:bg-slate-800/40'
                }`}
              >
                <StatusDot state={tabState} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
        {activeTabMeta ? (
          <p className="text-xs text-slate-400">{activeTabMeta.subtitle}</p>
        ) : null}
      </div>

      {activeTab === 'public' ? renderPublicTab() : renderAnywhereTab()}

      <PublishModal
        isOpen={isPublishDialogOpen}
        onClose={handleClosePublishDialog}
        onConfirm={handleConfirmPublish}
        confirming={confirmingPublish}
        status={domainStatus}
        statusMessage={statusMessage}
        progress={progress}
        errorMessage={error}
        agentName={agent?.name ?? null}
        isPublished={isPublished}
        publicChatUrl={publicChatUrl}
        onCopyUrl={handleCopyUrl}
        onOpenUrl={handleOpenUrl}
        copiedUrl={copiedUrl}
        onUnpublish={handleUnpublish}
        tabs={PUBLISH_TABS}
        activeTabId={publishDialogTab}
        onTabChange={(tabId: string) => handlePublishDialogTabChange(tabId as TabId)}
      >
        <PublishConfiguratorDialog
          isPublished={isPublished}
          subscriptionTier={subscriptionTier}
          generatingApiKey={generatingApiKey}
          generatedApiKey={generatedApiKey}
          copiedGeneratedKey={copiedGeneratedKey}
          generateError={generateError}
          onGenerateApiKey={handleGenerateApiKey}
          onCopyGeneratedKey={handleCopyGeneratedKey}
          chatPreferences={chatPreferences}
          requireApiKey={requireApiKey}
          onTogglePreference={handlePreferenceToggle}
          isPreferenceDisabled={isPreferenceDisabled}
          chatConfigError={chatConfigError}
          activeTab={publishDialogTab}
          anywhereEnabled={anywhereEnabled}
          anywhereLoading={anywhereLoading}
          anywhereError={anywhereError}
          anywhereDisplayUrl={anywhereDisplayUrl}
          copiedAnywhereUrl={copiedAnywhereUrl}
          updatingAnywhere={updatingAnywhere}
          onToggleAnywhere={handleUpdateAnywhereAccess}
          onCopyAnywhereUrl={handleCopyAnywhereUrl}
          onOpenAnywhereUrl={handleOpenAnywhereUrl}
          onRefreshAnywhere={handleRefreshAnywhere}
        />
      </PublishModal>

    </div>
  );
}
