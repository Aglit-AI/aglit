import { useCallback, useEffect, useMemo, useState } from 'react';

import type { ApiAgent } from '../types/api';

import { typedApi } from '../api/desktop-api';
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

const EXACT_EMAIL_PATTERN_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DOMAIN_WILDCARD_PATTERN_RE = /^\*@[a-z0-9.-]+\.[a-z]{2,}$/i;
const COMPANY_DOMAIN_PATTERN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

const normalizeAllowedEmailPatterns = (patterns: string[]): string[] => {
  const unique = new Set<string>();
  for (const raw of patterns) {
    const normalized = raw.trim().toLowerCase();
    if (!normalized) {
      continue;
    }
    if (!EXACT_EMAIL_PATTERN_RE.test(normalized) && !DOMAIN_WILDCARD_PATTERN_RE.test(normalized)) {
      continue;
    }
    unique.add(normalized);
  }
  return Array.from(unique);
};

const resolveWorkspaceAllowedEmailPatterns = (agent: ApiAgent | null): string[] => {
  const managedSource =
    agent && typeof agent === 'object'
      ? ((agent as Record<string, unknown>).managedSource as Record<string, unknown> | null)
      : null;
  const companyIdRaw =
    managedSource && typeof managedSource.companyId === 'string'
      ? managedSource.companyId
      : undefined;
  const companyId = companyIdRaw?.trim().toLowerCase() || '';

  const explicit = normalizeAllowedEmailPatterns(
    Array.isArray(managedSource?.remoteAccessAllowedEmailPatterns)
      ? managedSource.remoteAccessAllowedEmailPatterns.filter(
          (entry: unknown): entry is string => typeof entry === 'string'
        )
      : []
  );
  if (explicit.length > 0) {
    return explicit;
  }
  if (COMPANY_DOMAIN_PATTERN_RE.test(companyId)) {
    return [`*@${companyId}`];
  }
  return [];
};

export function useRemoteChatPublish({ agent }: UseRemoteChatPublishOptions) {
  const workspaceAllowedEmailPatterns = useMemo(
    () => resolveWorkspaceAllowedEmailPatterns(agent),
    [agent]
  );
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
  const [authMode, setAuthMode] = useState<'api_key' | 'email'>('api_key');
  const [allowedEmailPatterns, setAllowedEmailPatterns] = useState<string[]>([]);
  const [updatingEmailPatterns, setUpdatingEmailPatterns] = useState(false);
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
  const { remotePublicChatEnabled, remotePublicChatUrl } = agentStatus || {
    remotePublicChatEnabled: false,
    remotePublicChatUrl: null,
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

  // Use the publicChatUrl from the backend/store directly.
  // Do not derive URLs with hardcoded protocols - the backend knows
  // the correct protocol based on tunnel provider (local vs cloudflare).
  const publicChatUrl = remotePublicChatUrl ?? '';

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
          const response = await typedApi.get('/remote-access/agent/{agentId}/temp-url', {
            params: { agentId: targetAgentId },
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
          // Use the publicChatUrl from the backend (which respects tunnel provider settings)
          // instead of hardcoding https:// URLs
          setAgentRemoteAccess(
            agentId,
            true,
            remoteAccessResult.domain,
            remoteAccessResult.publicKey,
            remoteAccessResult.publicChatUrl ?? null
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

    executeTool({
      toolName: 'p1_chat',
      args: { action: 'get_config', agentId },
      x_aglit_ai_tool_reason: 'UI: Load chat config',
    })
      .then(result => {
        if (!isSubscribed) return;

        if (result.success && result.data) {
          const resultData = result.data as {
            preferences?: {
              showBrowserStream?: boolean;
              showTerminalStream?: boolean;
              hideToolUse?: boolean;
            };
            requireApiKey?: boolean;
            authMode?: unknown;
            allowedEmailPatterns?: unknown;
            customThemeCss?: unknown;
          };
          const preferences = resultData.preferences;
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
          setRequireApiKey(resultData.requireApiKey !== false);
          setAuthMode(resultData.authMode === 'email' ? 'email' : 'api_key');
          const configuredAllowedEmailPatterns = Array.isArray(resultData.allowedEmailPatterns)
            ? normalizeAllowedEmailPatterns(
                resultData.allowedEmailPatterns.filter(
                  (value: unknown): value is string => typeof value === 'string'
                )
              )
            : [];
          setAllowedEmailPatterns(
            configuredAllowedEmailPatterns.length > 0
              ? configuredAllowedEmailPatterns
              : workspaceAllowedEmailPatterns
          );
          const themeCss =
            typeof resultData.customThemeCss === 'string' ? resultData.customThemeCss : null;
          setCustomThemeCss(themeCss);
        } else {
          setChatPreferences({
            showBrowserStream: defaultChatPreferences.showBrowserStream,
            showTerminalStream: defaultChatPreferences.showTerminalStream,
            showToolActivity: defaultChatPreferences.showToolActivity,
          });
          setRequireApiKey(true);
          setAuthMode('api_key');
          setAllowedEmailPatterns(workspaceAllowedEmailPatterns);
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
          setAuthMode('api_key');
          setAllowedEmailPatterns(workspaceAllowedEmailPatterns);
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
  }, [agentId, configRefreshIndex, defaultChatPreferences, workspaceAllowedEmailPatterns]);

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
      const previousAuthMode = authMode;
      const previousAllowedEmailPatterns = [...allowedEmailPatterns];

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
          setAuthMode(changes.requireApiKey ? 'api_key' : 'email');
          if (!changes.requireApiKey) {
            setGeneratedApiKey(null);
            setGenerateError(null);
            setCopiedGeneratedKey(false);
          }
        }
      }

      const nextAuthMode: 'api_key' | 'email' =
        typeof changes.requireApiKey === 'boolean'
          ? changes.requireApiKey
            ? 'api_key'
            : 'email'
          : authMode;
      const effectiveAllowedEmailPatterns =
        nextAuthMode === 'email'
          ? normalizeAllowedEmailPatterns(
              allowedEmailPatterns.length > 0
                ? allowedEmailPatterns
                : workspaceAllowedEmailPatterns
            )
          : [];
      if (
        nextAuthMode === 'email' &&
        allowedEmailPatterns.length === 0 &&
        effectiveAllowedEmailPatterns.length > 0
      ) {
        setAllowedEmailPatterns(effectiveAllowedEmailPatterns);
      }
      if (nextAuthMode === 'email' && effectiveAllowedEmailPatterns.length === 0) {
        setChatConfigError('Add at least one allowed email rule (`user@domain` or `*@domain`).');
        setUpdatingPreference(prev => {
          const next = { ...prev };
          updateKeys.forEach(key => {
            delete next[key];
          });
          return next;
        });
        return;
      }

      try {
        const preferences: Record<string, boolean> = {};
        if (typeof changes.showBrowserStream === 'boolean') {
          preferences.showBrowserStream = changes.showBrowserStream;
        }
        if (typeof changes.showTerminalStream === 'boolean') {
          preferences.showTerminalStream = changes.showTerminalStream;
        }
        if (typeof changes.showToolActivity === 'boolean') {
          preferences.hideToolUse = !changes.showToolActivity;
        }
        const result = await executeTool({
          toolName: 'p1_chat',
          args: {
            action: 'update_config',
            agentId,
            ...(Object.keys(preferences).length > 0 ? { preferences } : {}),
            ...(typeof changes.requireApiKey === 'boolean'
              ? { requireApiKey: changes.requireApiKey }
              : {}),
            authMode: nextAuthMode,
            ...(nextAuthMode === 'email'
              ? { allowedEmailPatterns: effectiveAllowedEmailPatterns }
              : {}),
          },
          x_aglit_ai_tool_reason: 'UI: Update chat config',
        });

        if (result.success && result.data) {
          const resultData = result.data as {
            preferences?: {
              showBrowserStream?: boolean;
              showTerminalStream?: boolean;
              hideToolUse?: boolean;
            };
            requireApiKey?: boolean;
            authMode?: unknown;
            allowedEmailPatterns?: unknown;
            customThemeCss?: unknown;
          };
          const preferences = resultData.preferences;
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
          setRequireApiKey(resultData.requireApiKey !== false);
          setAuthMode(resultData.authMode === 'email' ? 'email' : 'api_key');
          setAllowedEmailPatterns(
            Array.isArray(resultData.allowedEmailPatterns)
              ? normalizeAllowedEmailPatterns(
                  resultData.allowedEmailPatterns.filter(
                    (value: unknown): value is string => typeof value === 'string'
                  )
                )
              : []
          );
          if (Object.prototype.hasOwnProperty.call(resultData, 'customThemeCss')) {
            setCustomThemeCss(
              typeof resultData.customThemeCss === 'string' ? resultData.customThemeCss : null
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
        setAuthMode(previousAuthMode);
        setAllowedEmailPatterns(previousAllowedEmailPatterns);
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
    [
      agentId,
      allowedEmailPatterns,
      authMode,
      chatPreferences,
      defaultChatPreferences,
      requireApiKey,
      workspaceAllowedEmailPatterns,
    ]
  );

  const updateAllowedEmailPatterns = useCallback(
    async (patterns: string[]) => {
      if (!agentId) {
        setChatConfigError('Agent not found.');
        return;
      }
      const normalized = patterns.map(value => value.trim().toLowerCase()).filter(Boolean);
      const invalid = normalized.filter(
        value => !EXACT_EMAIL_PATTERN_RE.test(value) && !DOMAIN_WILDCARD_PATTERN_RE.test(value)
      );
      if (invalid.length > 0) {
        setChatConfigError(
          'Invalid email rules. Use exact emails (`user@domain`) or domain wildcards (`*@domain`).'
        );
        return;
      }
      const validPatterns = normalizeAllowedEmailPatterns(normalized);
      if (validPatterns.length === 0) {
        setChatConfigError('Add at least one allowed email rule (`user@domain` or `*@domain`).');
        return;
      }

      const previousPatterns = [...allowedEmailPatterns];
      setUpdatingEmailPatterns(true);
      setChatConfigError(null);
      setAllowedEmailPatterns(validPatterns);
      setAuthMode('email');
      setRequireApiKey(false);
      try {
        const result = await executeTool({
          toolName: 'p1_chat',
          args: {
            action: 'update_config',
            agentId,
            authMode: 'email',
            requireApiKey: false,
            allowedEmailPatterns: validPatterns,
          },
          x_aglit_ai_tool_reason: 'UI: Update email access patterns',
        });
        if (result.success && result.data) {
          const resultData = result.data as {
            authMode?: unknown;
            requireApiKey?: boolean;
            allowedEmailPatterns?: unknown;
          };
          setAuthMode(resultData.authMode === 'email' ? 'email' : 'api_key');
          setRequireApiKey(resultData.requireApiKey !== false);
          setAllowedEmailPatterns(
            Array.isArray(resultData.allowedEmailPatterns)
              ? normalizeAllowedEmailPatterns(
                  resultData.allowedEmailPatterns.filter(
                    (value: unknown): value is string => typeof value === 'string'
                  )
                )
              : []
          );
          return;
        }
        throw new Error(result.error || 'Failed to update email patterns');
      } catch (caughtError) {
        setAllowedEmailPatterns(previousPatterns);
        setChatConfigError(
          caughtError instanceof Error ? caughtError.message : 'Failed to update email patterns'
        );
      } finally {
        setUpdatingEmailPatterns(false);
      }
    },
    [agentId, allowedEmailPatterns]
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
      const formatted = timestamp.toISOString().replace('T', ' ').replace('Z', '');
      const name = `Remote Chat ${formatted}`;

      const result = await executeTool({
        toolName: 'p1_agent',
        args: {
          action: 'create_api_key' as const,
          agentId,
          apiKeyName: name,
        },
        x_aglit_ai_tool_reason: 'UI: Generate agent API key for remote chat',
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to generate API key');
      }

      // result.data is typed as P1Agent_CreateApiKeyOutput via InferToolOutput
      setGeneratedApiKey({
        id: result.data.keyId ?? '',
        key: result.data.apiKey ?? '',
        name: result.data.name ?? '',
        createdAt: result.data.createdAt ?? '',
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

  const handleCopyUrl = useCallback(
    (overrideUrl?: string) => {
      const target = (overrideUrl ?? publicChatUrl)?.trim();
      if (target) {
        copyToClipboard(target);
        setCopiedUrl(true);
        setTimeout(() => setCopiedUrl(false), 2000);
      }
    },
    [publicChatUrl]
  );

  const handleOpenUrl = useCallback(
    (overrideUrl?: string) => {
      const target = (overrideUrl ?? publicChatUrl)?.trim();
      if (target) {
        window.open(target, '_blank');
      }
    },
    [publicChatUrl]
  );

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
    authMode,
    setAuthMode,
    allowedEmailPatterns,
    setAllowedEmailPatterns,
    updatingEmailPatterns,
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
    updateAllowedEmailPatterns,
    refreshAgents,
    resetDomainSetup,
    remotePublicChatEnabled,
  };
}
