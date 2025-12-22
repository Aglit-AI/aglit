import { useCallback, useEffect, useMemo, useState } from 'react';

import type { ApiAgent } from '../types/api';

import api from '../api/api-client';
import { executeTool } from '../hooks/useToolsAPI';
import { type RemoteAccessResult, useDomainSetup } from '../hooks/useDomainSetup';
import { useUserContext } from '../hooks/useUser';
import { useAgentStatusStore } from '../stores/agentStatusStore';
import { useAgentStore } from '../stores/agentStore';
import { copyToClipboard } from '../utils/urlUtils';

export interface GeneratedApiKey {
  id: string;
  name: string;
  key: string;
  createdAt: string;
  lastUsed?: string;
}

export type PublishPreference =
  | 'showBrowserStream'
  | 'showTerminalStream'
  | 'showToolActivity'
  | 'requireApiKey';

// PublishDialogTab removed - no longer using tabs

interface UseRemoteChatPublishOptions {
  agent: ApiAgent | null;
}

export function useRemoteChatPublish({ agent }: UseRemoteChatPublishOptions) {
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
  const [customThemeCss, setCustomThemeCss] = useState<string | null>(null);
  const [configRefreshIndex, setConfigRefreshIndex] = useState(0);

  const { subscription, syncSubscriptionStatus } = useUserContext();
  const subscriptionTier = subscription?.tier ?? 'free';

  const agentId = typeof agent?.id === 'string' ? agent.id : undefined;
  const agentStatus = useAgentStatusStore(state =>
    agentId ? state.getAgentStatus(agentId) : null
  );
  const { remotePublicChatEnabled, remotePublicChatDomain, remotePublicChatUrl, tunnelUrl } =
    agentStatus || {
      remotePublicChatEnabled: false,
      remotePublicChatDomain: null,
      remotePublicChatUrl: null,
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
  } = useDomainSetup(agentId);

  const publicChatUrl =
    remotePublicChatUrl ??
    (subscriptionTier !== 'free' && remotePublicChatDomain
      ? `https://${remotePublicChatDomain}/chats`
      : tunnelUrl
        ? `https://${tunnelUrl}/chats`
        : remotePublicChatDomain
          ? `https://${remotePublicChatDomain}/chats`
          : '');

  const pollForTempUrl = useCallback(
    async (targetAgentId: string) => {
      if (pollingTempUrl) return;

      setPollingTempUrl(true);
      const maxAttempts = 12;
      let attempts = 0;

      const poll = async (): Promise<void> => {
        if (attempts >= maxAttempts) {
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
            path: `/remote-access/agent/${targetAgentId}/temp-url`,
          });

          if (response.success && response.tunnelUrl) {
            if (targetAgentId) {
              useAgentStatusStore.getState().refreshAgent(targetAgentId);
            }
            setPollingTempUrl(false);
            if (agentId) {
              setAgentRemoteAccess(agentId, true, undefined, undefined, undefined);
            }
            return;
          }

          setTimeout(poll, 5000);
        } catch (caughtError) {
          console.error('❌ [useRemoteChatPublish] Error polling for temp URL:', caughtError);
          setTimeout(poll, 5000);
        }
      };

      void poll();
    },
    [agent, pollingTempUrl, setAgentRemoteAccess]
  );

  useEffect(() => {
    syncSubscriptionStatus().catch(syncError => {
      console.warn('Failed to sync subscription on publishing tab:', syncError);
    });

    if (agentId) {
      useAgentStatusStore.getState().refreshAgent(agentId);
    }
  }, [agentId, syncSubscriptionStatus]);

  useEffect(() => {
    if (domainStatus === 'idle') return;

    if (domainStatus === 'success') {
      if (agentId) {
        useAgentStatusStore.getState().refreshAgent(agentId);
      }
      const timer = setTimeout(() => {
        if (subscriptionTier === 'free') {
          if (agentId) {
            useAgentStatusStore.getState().refreshAgent(agentId);
            void pollForTempUrl(agentId);
          }
        } else if (remoteAccessResult && agentId) {
          const derivedPublicUrl = remoteAccessResult.domain
            ? `https://${remoteAccessResult.domain}/chats`
            : remoteAccessResult.tunnel?.url
              ? `https://${remoteAccessResult.tunnel.url}/chats`
              : null;
          setAgentRemoteAccess(
            agentId,
            true,
            remoteAccessResult.domain,
            remoteAccessResult.publicKey,
            derivedPublicUrl
          );
        }
      }, 1000);

      return () => {
        clearTimeout(timer);
      };
    }
  }, [
    agent,
    domainStatus,
    pollForTempUrl,
    remoteAccessResult,
    setAgentRemoteAccess,
    subscriptionTier,
  ]);

  useEffect(() => {
    setCopiedUrl(false);
  }, [publicChatUrl]);

  useEffect(() => {
    if (!agentId) {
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
            showDesktopStream?: boolean;
            showTerminalStream?: boolean;
            hideToolUse?: boolean;
          };
          requireApiKey?: boolean;
          customThemeCss?: string | null;
        };
      }>({
        method: 'GET',
        path: `/remote-access/agent/${agentId}/chat-config`,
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
          const themeCss =
            typeof response.config.customThemeCss === 'string'
              ? response.config.customThemeCss
              : null;
          setCustomThemeCss(themeCss);
        } else {
          setChatPreferences({
            showBrowserStream: defaultChatPreferences.showBrowserStream,
            showTerminalStream: defaultChatPreferences.showTerminalStream,
            showToolActivity: defaultChatPreferences.showToolActivity,
          });
          setRequireApiKey(true);
          setCustomThemeCss(null);
        }
      })
      .catch(caughtError => {
        if (!isSubscribed) return;
        const message = caughtError instanceof Error ? caughtError.message : String(caughtError);
        if (message.includes('404')) {
          setChatPreferences({
            showBrowserStream: defaultChatPreferences.showBrowserStream,
            showTerminalStream: defaultChatPreferences.showTerminalStream,
            showToolActivity: defaultChatPreferences.showToolActivity,
          });
          setRequireApiKey(true);
          setCustomThemeCss(null);
        } else {
          console.warn('⚠️ Failed to load chat stream preferences:', caughtError);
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
  }, [agentId, configRefreshIndex, defaultChatPreferences]);

  const updateChatConfig = useCallback(
    async (changes: Partial<Record<PublishPreference, boolean>>) => {
      if (!agentId) {
        setChatConfigError('Agent not found.');
        return;
      }

      const updateKeys = Object.keys(changes) as PublishPreference[];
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

        const response = await api.call<{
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
        }>({
          method: 'PUT',
          path: `/remote-access/agent/${agentId}/chat-config`,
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
      } catch (caughtError) {
        console.error('Failed to update chat stream preferences:', caughtError);
        setChatConfigError(
          caughtError instanceof Error ? caughtError.message : 'Failed to update stream preferences'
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
    [agentId, chatPreferences, defaultChatPreferences, requireApiKey]
  );

  const handlePublish = useCallback(() => {
    if (domainStatus === 'running' || confirmingPublish) {
      return;
    }
    setGeneratedApiKey(null);
    setGenerateError(null);
    setCopiedGeneratedKey(false);
    setCopiedUrl(false);
    setIsPublishDialogOpen(true);
  }, [confirmingPublish, domainStatus]);

  const handleConfirmPublish = useCallback(async () => {
    if (!agentId || domainStatus === 'running' || confirmingPublish) return;

    setConfirmingPublish(true);

    try {
      setGenerateError(null);
      setCopiedGeneratedKey(false);
      const result = await setupRemoteAccess('public-chat');
      if (result) {
        setRemoteAccessResult(result);
      }

      await refreshAgents();
      await useAgentStatusStore.getState().refreshAgent(agentId);
    } catch (caughtError) {
      console.error('Failed to publish chat:', caughtError);
    } finally {
      setConfirmingPublish(false);
    }
  }, [agentId, confirmingPublish, domainStatus, refreshAgents, setupRemoteAccess]);

  const handleClosePublishDialog = useCallback(() => {
    if (confirmingPublish || domainStatus === 'running') {
      return;
    }
    setIsPublishDialogOpen(false);
    setGenerateError(null);
    setCopiedGeneratedKey(false);
    resetDomainSetup();
  }, [confirmingPublish, domainStatus, resetDomainSetup]);

  const handleGenerateApiKey = useCallback(async () => {
    if (!agentId) {
      return;
    }

    setGeneratingApiKey(true);
    setGenerateError(null);
    setCopiedGeneratedKey(false);

    try {
      const timestamp = new Date();
      const formatted = timestamp.toISOString().replace('T', ' ').replace(/\..+$/, '');
      const name = `Remote Chat ${formatted}`;

      const result = await executeTool({
        toolName: 'p1_system_create_api_key',
        args: {
          agentId,
          name,
        },
        reason: 'UI: Generate API key for remote chat',
        agentId,
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to generate API key');
      }

      setGeneratedApiKey({
        id: result.data.keyId,
        key: result.data.key,
        name: result.data.name,
        createdAt: result.data.createdAt,
      });
    } catch (caughtError) {
      setGenerateError(
        caughtError instanceof Error ? caughtError.message : 'Failed to generate API key'
      );
    } finally {
      setGeneratingApiKey(false);
    }
  }, [agentId]);

  const handleCopyGeneratedKey = useCallback(async () => {
    if (!generatedApiKey) {
      return;
    }
    try {
      await copyToClipboard(generatedApiKey.key);
      setCopiedGeneratedKey(true);
      setTimeout(() => setCopiedGeneratedKey(false), 2000);
    } catch (caughtError) {
      setGenerateError(
        caughtError instanceof Error ? caughtError.message : 'Failed to copy API key'
      );
    }
  }, [generatedApiKey]);

  const handleUnpublish = useCallback(async () => {
    if (!agentId || domainStatus === 'running') {
      return;
    }

    try {
      const success = await unpublishRemoteAccess();
      if (success) {
        setCopiedUrl(false);
        await refreshAgents();
        await useAgentStatusStore.getState().refreshAgent(agentId);
      }
    } catch (caughtError) {
      console.error('Failed to unpublish chat:', caughtError);
    }
  }, [agentId, domainStatus, refreshAgents, unpublishRemoteAccess]);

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
    (preference: PublishPreference, value: boolean) => {
      void updateChatConfig({ [preference]: value });
    },
    [updateChatConfig]
  );

  const isPreferenceDisabled = useCallback(
    (preference: PublishPreference) =>
      isLoadingChatConfig || Boolean(updatingPreference[preference]),
    [isLoadingChatConfig, updatingPreference]
  );

  const incrementConfigRefresh = useCallback(() => {
    setConfigRefreshIndex(prev => prev + 1);
  }, []);

  const isPublished = remotePublicChatEnabled && Boolean(publicChatUrl);

  return {
    // subscription / agent metadata
    subscription,
    subscriptionTier,
    syncSubscriptionStatus,
    agent,
    defaultChatPreferences,
    // publication status
    isPublished,
    domainStatus,
    statusMessage,
    progress,
    publishError: error,
    publicChatUrl,
    // dialog state
    isPublishDialogOpen,
    setIsPublishDialogOpen,
    confirmingPublish,
    setConfirmingPublish,
    // chat configuration state
    chatPreferences,
    setChatPreferences,
    requireApiKey,
    setRequireApiKey,
    isLoadingChatConfig,
    chatConfigError,
    setChatConfigError,
    updatingPreference,
    setUpdatingPreference,
    customThemeCss,
    setCustomThemeCss,
    configRefreshIndex,
    incrementConfigRefresh,
    // API key state
    generatingApiKey,
    setGeneratingApiKey,
    generateError,
    setGenerateError,
    generatedApiKey,
    setGeneratedApiKey,
    copiedGeneratedKey,
    setCopiedGeneratedKey,
    // url copy state
    copiedUrl,
    setCopiedUrl,
    // derived results
    remoteAccessResult,
    setRemoteAccessResult,
    pollingTempUrl,
    setPollingTempUrl,
    // handlers
    handlePublish,
    handleConfirmPublish,
    handleClosePublishDialog,
    handleGenerateApiKey,
    handleCopyGeneratedKey,
    handleUnpublish,
    handleCopyUrl,
    handleOpenUrl,
    handlePreferenceToggle,
    isPreferenceDisabled,
    updateChatConfig,
    refreshAgents,
    resetDomainSetup,
    remotePublicChatEnabled,
  };
}
