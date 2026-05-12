import { useCallback, useMemo } from 'react';
import { RuntimeApiEndpoint, createRuntimeApiClient } from '@aglit-ai/types';
import { DEFAULT_CHAT_LANDING_AGLIT_ID } from '../config/mobileAppConstants';
import { createMobileRemoteRuntimeRequester } from '../lib/mobileRemoteRuntimeRequest';
import { useAnywhereAccessStore } from '../stores/anywhere-access-store';
import { useMobileRemoteSelectionStore } from '../stores/mobile-remote-selection-store';

export function useMobileAgentsAndChats(props: any) {
  const {
    hasSession,
    remoteAuthBootstrapReady,
    hasActiveRemoteSessionContext,
    chatFetchLimit,
    chatFetchLimitDefault,
    builderAgentIds,
    appendRemoteAccessDeviceId,
    buildAuthHeaders,
    parseRemoteJsonResponse,
    prepareRemoteSessionRequest,
    refreshAccessTokenSafely,
    repairRemoteSessionAuth,
    handleAccountDeleted,
    applyRemoteSessionForDevice,
    activeRemoteDeviceIdRef,
    selectFallbackRemoteDeviceId,
    parseCompositeAgentId,
    logAppEvent,
    previewDebug,
    firstNonEmptyString,
    truncatePreviewDebugText,
    resolveConversationPreviewParts,
    resolveConversationPreviewFramePath,
    isRemoteSessionSetupRequiredError,
    getRemoteSessionErrorReason,
    isEncryptionKeyMismatchError,
    remoteCredentialResetReasons,
    resetRemoteAccessCredentials,
    applyChallengeTargetFromPayload,
    remoteSessionTokenRef,
    remoteSessionIdRef,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
    forceNewChallengeRef,
    remoteSessionByDeviceRef,
    hasStoredRemoteSessionForDevice,
    setAgentsPage,
    setAgents,
    setAgentsLoading,
    setAgentsError,
    chats,
    setChats,
    setTotalChatCount,
    setChatFetchLimit,
    setChatsLoading,
    setIsLoadingMoreChats,
    setChatsError,
    chatFetchInFlightRef,
    remoteAccessApiUrl,
    desktopUnreachable,
    deviceSetupRequired,
    hasOpenChatTarget,
    defaultWorkspaceId,
  } = props;
  const remoteAccessRootUrl = useMemo(
    () => String(remoteAccessApiUrl || '').replace(/\/remote-access\/api\/?$/, ''),
    [remoteAccessApiUrl]
  );
  const remoteRuntimeClient = useMemo(
    () =>
      createRuntimeApiClient({
        baseUrl: remoteAccessRootUrl,
        context: 'remote',
      }),
    [remoteAccessRootUrl]
  );
  const selectedRemoteWorkspaceId = useMobileRemoteSelectionStore(
    state => state.selectedWorkspaceId
  );
  const buildRemoteRuntimeUrl = useCallback(
    (
      endpoint: typeof RuntimeApiEndpoint.LIST_CHATS,
      query: Record<string, string | number | boolean | null | undefined>
    ) => remoteRuntimeClient.url(endpoint, {}, { query }),
    [remoteRuntimeClient]
  );
  const buildRemoteRuntimeUrlFromInput = useCallback(
    (
      endpoint: typeof RuntimeApiEndpoint.LIST_AGENTS,
      input: { workspaceId: string },
      query: Record<string, string | number | boolean | null | undefined>
    ) => remoteRuntimeClient.urlFromInput(endpoint, input, { query }),
    [remoteRuntimeClient]
  );
  const buildRemoteAgentDetailsUrl = useCallback(
    (
      agentId: string,
      query: Record<string, string | number | boolean | null | undefined>
    ) =>
      remoteRuntimeClient.urlFromInput(
        RuntimeApiEndpoint.GET_AGENT,
        { agentId },
        { query }
      ),
    [remoteRuntimeClient]
  );
  const resolveAgentListWorkspaceId = useCallback(() => {
    const reservedDefaultId =
      typeof defaultWorkspaceId === 'string' ? defaultWorkspaceId.trim() : '';
    const resolvedWorkspaceId =
      typeof selectedRemoteWorkspaceId === 'string' ? selectedRemoteWorkspaceId.trim() : '';
    if (
      resolvedWorkspaceId &&
      resolvedWorkspaceId !== reservedDefaultId &&
      resolvedWorkspaceId !== DEFAULT_CHAT_LANDING_AGLIT_ID
    ) {
      return resolvedWorkspaceId;
    }
    return resolvedWorkspaceId || 'personal';
  }, [defaultWorkspaceId, selectedRemoteWorkspaceId]);
  const remoteRequester = useMemo(
    () =>
      createMobileRemoteRuntimeRequester({
        client: remoteRuntimeClient,
        prepareRemoteSessionRequest,
        parseRemoteJsonResponse,
        refreshAccessTokenSafely,
        repairRemoteSessionAuth,
      }),
    [
      parseRemoteJsonResponse,
      prepareRemoteSessionRequest,
      refreshAccessTokenSafely,
      repairRemoteSessionAuth,
      remoteRuntimeClient,
    ]
  );

  const loadAgents = useCallback(async () => {
    if (!hasSession || !remoteAuthBootstrapReady) {
      setAgentsPage(0);
      setAgents([]);
      setAgentsLoading(false);
      return;
    }
    if (useAnywhereAccessStore.getState().showAnywhereAccessDialog) {
      return;
    }
    setAgentsLoading(true);

    try {
      const fetchAgentsWithDevice = async (deviceIdOverride: string) => {
        const workspaceId = resolveAgentListWorkspaceId();
        const agentsUrl = buildRemoteRuntimeUrlFromInput(
          RuntimeApiEndpoint.LIST_AGENTS,
          { workspaceId },
          {
            deviceId: deviceIdOverride,
          }
        );
        if (__DEV__) {
          console.log('[loadAgents] requesting agents list', {
            activeDeviceId: activeRemoteDeviceIdRef.current,
            deviceId: deviceIdOverride,
            workspaceId,
            url: agentsUrl,
          });
        }
        const attempts = 3;
        let response: Response | null = null;
        for (let attempt = 0; attempt < attempts; attempt += 1) {
          response = await remoteRequester.request(agentsUrl);

          if (response.status === 403) {
            const body = await response
              .clone()
              .json()
              .catch(() => null);
            if (body?.error === 'account_deleted' || body?.code === 'account_deleted') {
              await handleAccountDeleted();
              return response;
            }
          }

          if (response.status !== 401 || attempt === attempts - 1) {
            return response;
          }

          await refreshAccessTokenSafely();
          console.warn('[loadAgents] retrying agents list after 401', {
            attempt: attempt + 1,
            url: agentsUrl,
          });
        }

        return response ?? (await remoteRequester.request(agentsUrl));
      };

      const initialDeviceId = activeRemoteDeviceIdRef.current;
      const preferredInitialDeviceId = initialDeviceId ?? selectFallbackRemoteDeviceId(null);
      if (preferredInitialDeviceId && preferredInitialDeviceId !== initialDeviceId) {
        applyRemoteSessionForDevice(preferredInitialDeviceId, { reloadWebView: false });
      }

      let attemptedDeviceId = preferredInitialDeviceId ?? initialDeviceId;
      if (!attemptedDeviceId) {
        setAgents([]);
        setAgentsError(null);
        return;
      }
      let response = await fetchAgentsWithDevice(attemptedDeviceId);
      let errorBody: any = null;
      const allowFallbackDeviceSelection = false;

      if (!response.ok) {
        errorBody = await parseRemoteJsonResponse(response.clone()).catch(() => null);
        if (allowFallbackDeviceSelection && (response.status === 400 || response.status >= 500)) {
          const fallbackDeviceId = selectFallbackRemoteDeviceId(
            attemptedDeviceId,
            errorBody?.availableDevices
          );
          if (fallbackDeviceId && fallbackDeviceId !== attemptedDeviceId) {
            console.warn('[loadAgents] Switching active device after failure', {
              status: response.status,
              from: attemptedDeviceId,
              to: fallbackDeviceId,
            });
            applyRemoteSessionForDevice(fallbackDeviceId, { reloadWebView: false });
            attemptedDeviceId = fallbackDeviceId;
            response = await fetchAgentsWithDevice(fallbackDeviceId);
            if (!response.ok) {
              errorBody = await parseRemoteJsonResponse(response.clone()).catch(() => null);
            }
          }
        }
      }

      if (!response.ok) {
        if (response.status === 404) {
          console.warn('[loadAgents] Ignoring 404 from agents list for current device context', {
            activeDeviceId: activeRemoteDeviceIdRef.current,
            reason: errorBody?.reason ?? null,
            message: errorBody?.message ?? null,
            hasOpenChatTarget,
          });
          if (!hasOpenChatTarget) {
            setAgents([]);
          }
          setAgentsError(null);
          return;
        }
        if (response.status >= 500) {
          console.warn('[loadAgents] Marking desktop unreachable after server error', {
            status: response.status,
            statusText: response.statusText,
            activeDeviceId: activeRemoteDeviceIdRef.current,
            reason: errorBody?.reason ?? null,
            message: errorBody?.message ?? null,
          });
          setAgents([]);
          setAgentsError(desktopUnreachable);
          return;
        }
        if (!errorBody) {
          try {
            errorBody = await parseRemoteJsonResponse(response.clone());
          } catch {}
        }
        const error = new Error(
          errorBody?.message ||
            errorBody?.error ||
            `HTTP ${response.status}: ${response.statusText}`
        ) as Error & { status: number; body: any };
        error.status = response.status;
        error.body = errorBody;
        throw error;
      }

      const data = (await parseRemoteJsonResponse(response.clone())) as {
        agents?: any[];
        publishedAgents?: any[];
        availableAgents?: any[];
      };

      console.info('[loadAgents] success', {
        activeDeviceId: activeRemoteDeviceIdRef.current,
        keys: Object.keys(data ?? {}),
      });

      const listCandidates =
        (Array.isArray(data?.agents) && data.agents) ||
        (Array.isArray(data?.publishedAgents) && data.publishedAgents) ||
        (Array.isArray(data?.availableAgents) && data.availableAgents) ||
        [];

      let filteredAgents = listCandidates.filter((agent: any) => {
        const { agentId: baseId } = parseCompositeAgentId(agent.id);
        return !builderAgentIds.has(baseId) && agent?.hidden !== true;
      });

      const workspaceId = resolveAgentListWorkspaceId();
      const rootAgentCandidate =
        filteredAgents.find((agent: any) => parseCompositeAgentId(agent.id).agentId === 'root-agent') ??
        null;
      const rootAgentNeedsHydration =
        rootAgentCandidate &&
        typeof rootAgentCandidate === 'object' &&
        !String(rootAgentCandidate.shortDescription ?? '').trim() &&
        !String(rootAgentCandidate.description ?? '').trim();

      if (rootAgentNeedsHydration) {
        try {
          const rootAgentUrl = buildRemoteAgentDetailsUrl('root-agent', {
            workspaceId,
            deviceId: attemptedDeviceId,
          });
          const rootAgentResponse = await remoteRequester.request(rootAgentUrl);
          if (rootAgentResponse.ok) {
            const rootAgentData = (await parseRemoteJsonResponse(rootAgentResponse.clone())) as {
              agent?: any;
            };
            const hydratedRootAgent = rootAgentData?.agent;
            if (hydratedRootAgent && typeof hydratedRootAgent === 'object') {
              filteredAgents = filteredAgents.map((agent: any) => {
                if (parseCompositeAgentId(agent.id).agentId !== 'root-agent') {
                  return agent;
                }
                return {
                  ...agent,
                  ...hydratedRootAgent,
                };
              });
            }
          } else {
            console.warn('[loadAgents] root-agent hydration failed', {
              status: rootAgentResponse.status,
              workspaceId,
              attemptedDeviceId,
            });
          }
        } catch (rootAgentHydrationError) {
          console.warn('[loadAgents] root-agent hydration error', {
            workspaceId,
            attemptedDeviceId,
            message:
              rootAgentHydrationError instanceof Error
                ? rootAgentHydrationError.message
                : String(rootAgentHydrationError),
          });
        }
      }

      if (__DEV__) {
        const rootAgentCandidate =
          filteredAgents.find((agent: any) => parseCompositeAgentId(agent.id).agentId === 'root-agent') ??
          null;
        console.log('[agents] fetched', {
          total: listCandidates.length,
          keys: Object.keys(data ?? {}),
          rootAgentCandidate: rootAgentCandidate
            ? {
                id: rootAgentCandidate.id ?? null,
                name: rootAgentCandidate.name ?? null,
                shortDescription: rootAgentCandidate.shortDescription ?? null,
                description: rootAgentCandidate.description ?? null,
              }
            : null,
        });
      }

      setAgentsError(null);
      setAgents(filteredAgents);
      setAgentsPage(0);
    } catch (error) {
      const requiresSetup = isRemoteSessionSetupRequiredError(error);
      if (requiresSetup) {
        console.warn('[loadAgents] setup required', {
          activeDeviceId: activeRemoteDeviceIdRef.current,
          message: error instanceof Error ? error.message : String(error),
          body: (error as any)?.body ?? null,
        });
      } else {
        console.error('Failed to load agents', error);
        console.warn('[loadAgents] catch details', {
          activeDeviceId: activeRemoteDeviceIdRef.current,
          message: error instanceof Error ? error.message : String(error),
          body: (error as any)?.body ?? null,
        });
      }
      applyChallengeTargetFromPayload((error as any)?.body, 'loadAgents');
      const reason = getRemoteSessionErrorReason(error);
      const needsKeyReset =
        (typeof reason === 'string' && remoteCredentialResetReasons.has(reason)) ||
        isEncryptionKeyMismatchError(error);
      const isRetryable = (error as any)?.body?.retryable === true;
      const hasRemoteCredentials =
        !!remoteSessionTokenRef.current ||
        !!remoteSessionIdRef.current ||
        !!signingKeysRef.current ||
        !!encryptionKeysRef.current ||
        !!derivedAesKeyRef.current;
      if (needsKeyReset && hasRemoteCredentials && isRetryable) {
        console.warn(
          '[loadAgents] Retryable signature mismatch detected, forcing fresh challenge without wiping credentials'
        );
        forceNewChallengeRef.current = true;
        setAgentsError(deviceSetupRequired);
        setAgents([]);
        return;
      }
      if (needsKeyReset && hasRemoteCredentials && !isRetryable) {
        console.warn(
          '[loadAgents] Remote auth mismatch detected, clearing credentials and forcing fresh 2FA'
        );
        resetRemoteAccessCredentials?.(reason ?? 'remote_session_required');
        setAgentsError(deviceSetupRequired);
        setAgents([]);
        return;
      }
      if (requiresSetup) {
        setAgentsError(deviceSetupRequired);
      } else {
        setAgentsError(
          error instanceof Error ? error.message : 'Unable to load agents. Please try again.'
        );
      }
      setAgents([]);
    } finally {
      setAgentsLoading(false);
    }
  }, [
    activeRemoteDeviceIdRef,
    appendRemoteAccessDeviceId,
    applyChallengeTargetFromPayload,
    applyRemoteSessionForDevice,
    builderAgentIds,
    desktopUnreachable,
    deviceSetupRequired,
    forceNewChallengeRef,
    getRemoteSessionErrorReason,
    handleAccountDeleted,
    hasSession,
    remoteAuthBootstrapReady,
    hasActiveRemoteSessionContext,
    buildRemoteRuntimeUrl,
    isEncryptionKeyMismatchError,
    isRemoteSessionSetupRequiredError,
    parseRemoteJsonResponse,
    parseCompositeAgentId,
    prepareRemoteSessionRequest,
    refreshAccessTokenSafely,
    remoteRequester,
    remoteCredentialResetReasons,
    remoteSessionIdRef,
    remoteSessionTokenRef,
    resetRemoteAccessCredentials,
    selectFallbackRemoteDeviceId,
    setAgents,
    setAgentsError,
    setAgentsLoading,
    setAgentsPage,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
  ]);

  const loadChats = useCallback(
    async (limit?: number, options: { incremental?: boolean; reset?: boolean } = {}) => {
      if (!hasSession || !remoteAuthBootstrapReady) {
        setChats([]);
        setTotalChatCount(0);
        setChatFetchLimit(chatFetchLimitDefault);
        setChatsLoading(false);
        setIsLoadingMoreChats(false);
        chatFetchInFlightRef.current = false;
        return;
      }
      if (useAnywhereAccessStore.getState().showAnywhereAccessDialog) {
        return;
      }

      const effectiveLimit = typeof limit === 'number' ? limit : chatFetchLimit;
      const incremental = options.incremental === true;
      const reset = options.reset === true;
      const existingChatCount = incremental && !reset ? chats.length : 0;
      const requestOffset = existingChatCount;
      const requestLimit =
        incremental && !reset ? Math.max(1, effectiveLimit - existingChatCount) : effectiveLimit;

      if (chatFetchInFlightRef.current) {
        return;
      }
      chatFetchInFlightRef.current = true;
      logAppEvent('chat_list_load_started', {
        fetch_limit: effectiveLimit,
        request_limit: requestLimit,
        request_offset: requestOffset,
        incremental,
        reset,
      });

      if (reset) {
        setChatFetchLimit(effectiveLimit);
      } else {
        setChatFetchLimit((prev: number) => (prev === effectiveLimit ? prev : effectiveLimit));
      }

      if (incremental) {
        setIsLoadingMoreChats(true);
      } else {
        setChatsLoading(true);
      }

      try {
        const fetchChatsWithDevice = async (deviceIdOverride: string) => {
          const chatsInput = {
            limit: requestLimit,
            offset: requestOffset,
            deviceId: deviceIdOverride,
          };
          const chatsUrl = buildRemoteRuntimeUrl(RuntimeApiEndpoint.LIST_CHATS, chatsInput);
          if (__DEV__) {
            console.log('[loadChats] requesting chats list', {
              activeDeviceId: activeRemoteDeviceIdRef.current,
              deviceId: deviceIdOverride,
              url: chatsUrl,
              limit: requestLimit,
              offset: requestOffset,
            });
          }

          const attempts = 3;
          let response: Response | null = null;
          for (let attempt = 0; attempt < attempts; attempt += 1) {
            response = await remoteRequester.request(chatsUrl);

            if (response.status === 403) {
              const body = await response
                .clone()
                .json()
                .catch(() => null);
              if (body?.error === 'account_deleted' || body?.code === 'account_deleted') {
                await handleAccountDeleted();
                return response;
              }
            }

            if (response.status !== 401 || attempt === attempts - 1) {
              return response;
            }

            await refreshAccessTokenSafely();
            console.warn('[loadChats] retrying chats list after 401', {
              attempt: attempt + 1,
              url: chatsUrl,
            });
          }

          return response ?? (await remoteRequester.request(chatsUrl));
        };

        const chatsFetchTimeoutMs = 60000;
        const withTimeout = async (promise: Promise<Response>) => {
          const timeout = new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Chats request timeout')), chatsFetchTimeoutMs)
          );
          return await Promise.race([promise, timeout]);
        };

        const initialDeviceId = activeRemoteDeviceIdRef.current;
        const preferredInitialDeviceId = initialDeviceId
          ? !hasStoredRemoteSessionForDevice(remoteSessionByDeviceRef.current, initialDeviceId)
            ? selectFallbackRemoteDeviceId(initialDeviceId)
            : initialDeviceId
          : selectFallbackRemoteDeviceId(null);
        if (preferredInitialDeviceId && preferredInitialDeviceId !== initialDeviceId) {
          applyRemoteSessionForDevice(preferredInitialDeviceId, { reloadWebView: false });
        }

        let attemptedDeviceId = preferredInitialDeviceId ?? initialDeviceId;
        if (!attemptedDeviceId) {
          if (!incremental) {
            setChats([]);
            setTotalChatCount(0);
            setChatsError(null);
          }
          return;
        }
        let response = await withTimeout(fetchChatsWithDevice(attemptedDeviceId));
        let errorBody: any = null;
        const allowFallbackDeviceSelection = false;
        if (!response.ok) {
          errorBody = await parseRemoteJsonResponse(response.clone()).catch(() => null);
          const shouldRetryOnMissingSession =
            response.status === 401 && errorBody?.reason === 'missing_session';
          if (
            (allowFallbackDeviceSelection && (response.status === 400 || response.status >= 500)) ||
            shouldRetryOnMissingSession
          ) {
            const fallbackDeviceId = selectFallbackRemoteDeviceId(
              attemptedDeviceId,
              errorBody?.availableDevices
            );
            if (fallbackDeviceId && fallbackDeviceId !== attemptedDeviceId) {
              console.warn('[loadChats] Switching active device after failure', {
                status: response.status,
                from: attemptedDeviceId,
                to: fallbackDeviceId,
                reason: errorBody?.reason ?? null,
              });
              applyRemoteSessionForDevice(fallbackDeviceId, { reloadWebView: false });
              attemptedDeviceId = fallbackDeviceId;
              response = await withTimeout(fetchChatsWithDevice(fallbackDeviceId));
              if (!response.ok) {
                errorBody = await parseRemoteJsonResponse(response.clone()).catch(() => null);
              }
            }
          }
        }

        if (!response.ok) {
          if (response.status === 404) {
            console.warn('[loadChats] Ignoring 404 from chats list for current device context', {
              activeDeviceId: activeRemoteDeviceIdRef.current,
              attemptedDeviceId,
              reason: errorBody?.reason ?? null,
              message: errorBody?.message ?? null,
              incremental,
              hasOpenChatTarget,
            });
            if (!incremental && !hasOpenChatTarget) {
              setChats([]);
              setTotalChatCount(0);
              setChatsError(null);
            }
            logAppEvent('chat_list_load_failed', {
              fetch_limit: effectiveLimit,
              incremental,
              status_code: response.status,
              error_type: 'empty_chat_list',
            });
            return;
          }
          if (response.status >= 500) {
            console.warn('[loadChats] Marking desktop unreachable after server error', {
              status: response.status,
              statusText: response.statusText,
              activeDeviceId: activeRemoteDeviceIdRef.current,
              attemptedDeviceId,
              reason: errorBody?.reason ?? null,
              message: errorBody?.message ?? null,
              incremental,
            });
            if (!incremental) {
              setChats([]);
              setTotalChatCount(0);
              setChatsError(desktopUnreachable);
            }
            logAppEvent('chat_list_load_failed', {
              fetch_limit: effectiveLimit,
              incremental,
              status_code: response.status,
              error_type: 'server_error',
            });
            return;
          }
          if (!errorBody) {
            try {
              errorBody = await parseRemoteJsonResponse(response.clone());
            } catch {}
          }
          const error = new Error(
            errorBody?.message ||
              errorBody?.error ||
              `HTTP ${response.status}: ${response.statusText}`
          ) as Error & { status: number; body: any };
          error.status = response.status;
          error.body = errorBody;
          throw error;
        }

        const data = (await parseRemoteJsonResponse(response.clone())) as {
          conversations?: any[];
          summaries?: any[];
          totalCount?: number;
        };

        console.info('[loadChats] success', {
          activeDeviceId: activeRemoteDeviceIdRef.current,
          attemptedDeviceId,
          incremental,
          requestLimit,
          requestOffset,
          totalCount: typeof data?.totalCount === 'number' ? data.totalCount : null,
          keys: Object.keys(data ?? {}),
        });

        const listRaw: any[] = Array.isArray(data?.conversations)
          ? data.conversations
          : Array.isArray(data?.summaries)
            ? data.summaries
            : [];
        previewDebug('recent chats raw payload', {
          requestedLimit: effectiveLimit,
          rawCount: listRaw.length,
          totalCount: typeof data?.totalCount === 'number' ? data.totalCount : null,
          usedConversationsArray: Array.isArray(data?.conversations),
          usedSummariesArray: Array.isArray(data?.summaries),
          withPreviewText: listRaw.filter(conv => typeof conv?.preview === 'string').length,
          withRecentPreviewFramePath: listRaw.filter(
            conv =>
              typeof conv?.sessionContext?.recentPreviewFramePath === 'string' ||
              typeof conv?.recentPreviewFramePath === 'string'
          ).length,
          withLatestPreviewMessage: listRaw.filter(
            conv => typeof conv?.sessionContext?.recentPreviewLatestMessage === 'string'
          ).length,
        });

        const normalized = listRaw.map((conv: any) => {
          const rawStatus = conv?.status;
          const previewFramePath = firstNonEmptyString(
            conv?.sessionContext?.recentPreviewFramePath,
            conv?.recentPreviewFramePath,
            conv?.previewFramePath,
            conv?.latestPreviewFramePath,
            conv?.latestFramePath
          );
          const status =
            rawStatus === 'active' || rawStatus === 'paused' || rawStatus === 'completed'
              ? rawStatus
              : undefined;
          return {
            id: conv.id,
            agentId: conv.agentId,
            agentName: conv.agentName ?? '',
            title: conv.title ?? '',
            lastActivity: conv.lastActivity ?? new Date().toISOString(),
            messageCount: typeof conv.messageCount === 'number' ? conv.messageCount : 0,
            toolExecutionCount:
              typeof conv.toolExecutionCount === 'number' ? conv.toolExecutionCount : 0,
            hasPendingApproval: conv.hasPendingApproval,
            preview: conv.preview ?? null,
            hasErrors: conv.hasErrors ?? false,
            status,
            sessionContext: conv.sessionContext ?? undefined,
            ...(previewFramePath ? { recentPreviewFramePath: previewFramePath } : {}),
          };
        });
        const normalizedPreviewSamples = normalized.slice(0, 12).map((conversation: any) => {
          const previewParts = resolveConversationPreviewParts(conversation);
          const previewFramePath = resolveConversationPreviewFramePath(conversation);
          return {
            sessionId: conversation.id,
            title: truncatePreviewDebugText(conversation.title, 72),
            firstMessage: truncatePreviewDebugText(previewParts.firstMessage),
            latestMessage: truncatePreviewDebugText(previewParts.latestMessage),
            latestIsReasoning: previewParts.latestIsReasoning,
            fallbackPreview: truncatePreviewDebugText(previewParts.fallbackText),
            framePath: previewFramePath,
          };
        });
        previewDebug('recent chats normalized preview diagnostics', {
          normalizedCount: normalized.length,
          withLatestMessage: normalized.filter((conversation: any) =>
            Boolean(resolveConversationPreviewParts(conversation).latestMessage)
          ).length,
          withFirstMessage: normalized.filter((conversation: any) =>
            Boolean(resolveConversationPreviewParts(conversation).firstMessage)
          ).length,
          withFramePath: normalized.filter((conversation: any) =>
            Boolean(resolveConversationPreviewFramePath(conversation))
          ).length,
          samples: normalizedPreviewSamples,
        });

        normalized.sort((a: any, b: any) => {
          const aTime = new Date(a.lastActivity).getTime();
          const bTime = new Date(b.lastActivity).getTime();
          return bTime - aTime;
        });

        const totalCount =
          typeof data?.totalCount === 'number'
            ? data.totalCount
            : Array.isArray(data?.conversations)
              ? data.conversations.length
              : normalized.length;
        setChatsError(null);
        setTotalChatCount(totalCount);
        setChats((previous: any[]) => {
          if (!incremental || reset) {
            return normalized;
          }
          const merged = [...previous];
          const seenSessionIds = new Set(previous.map(chat => chat?.id).filter(Boolean));
          for (const conversation of normalized) {
            if (conversation?.id && !seenSessionIds.has(conversation.id)) {
              seenSessionIds.add(conversation.id);
              merged.push(conversation);
            }
          }
          merged.sort((a: any, b: any) => {
            const aTime = new Date(a.lastActivity).getTime();
            const bTime = new Date(b.lastActivity).getTime();
            return bTime - aTime;
          });
          return merged;
        });
        logAppEvent('chat_list_loaded', {
          fetch_limit: effectiveLimit,
          request_limit: requestLimit,
          request_offset: requestOffset,
          incremental,
          result_count: normalized.length,
          total_count: totalCount,
        });
      } catch (error) {
        const requiresSetup = isRemoteSessionSetupRequiredError(error);
        if (requiresSetup) {
          console.warn('[loadChats] setup required', {
            activeDeviceId: activeRemoteDeviceIdRef.current,
            incremental,
            message: error instanceof Error ? error.message : String(error),
            body: (error as any)?.body ?? null,
          });
        } else {
          console.error('Failed to load chats', error);
          console.warn('[loadChats] catch details', {
            activeDeviceId: activeRemoteDeviceIdRef.current,
            incremental,
            message: error instanceof Error ? error.message : String(error),
            body: (error as any)?.body ?? null,
          });
        }
        logAppEvent('chat_list_load_failed', {
          fetch_limit: effectiveLimit,
          incremental,
          error_type: isRemoteSessionSetupRequiredError(error) ? 'setup_required' : 'request_error',
          error_name: error instanceof Error ? error.name : 'unknown',
        });
        applyChallengeTargetFromPayload((error as any)?.body, 'loadChats');
        const reason = getRemoteSessionErrorReason(error);
        const needsKeyReset =
          (typeof reason === 'string' && remoteCredentialResetReasons.has(reason)) ||
          isEncryptionKeyMismatchError(error);
        const isRetryable = (error as any)?.body?.retryable === true;
        const hasRemoteCredentials =
          !!remoteSessionTokenRef.current ||
          !!remoteSessionIdRef.current ||
          !!signingKeysRef.current ||
          !!encryptionKeysRef.current ||
          !!derivedAesKeyRef.current;
        if (needsKeyReset && hasRemoteCredentials && isRetryable) {
          console.warn(
            '[loadChats] Retryable signature mismatch detected, forcing fresh challenge without wiping credentials'
          );
          forceNewChallengeRef.current = true;
          setChatsError(deviceSetupRequired);
          setChats([]);
          setTotalChatCount(0);
          return;
        }
        if (needsKeyReset && hasRemoteCredentials && !isRetryable) {
          console.warn(
            '[loadChats] Remote auth mismatch detected, clearing credentials and forcing fresh 2FA'
          );
          resetRemoteAccessCredentials?.(reason ?? 'remote_session_required');
          setChatsError(deviceSetupRequired);
          setChats([]);
          setTotalChatCount(0);
          return;
        }
        const message = requiresSetup
          ? deviceSetupRequired
          : error instanceof Error
            ? error.message
            : 'Unable to load chats. Please try again.';
        if (!incremental) {
          setChatsError(message);
          setChats([]);
          setTotalChatCount(0);
        } else {
          setChatsError((prev: string | null) => prev ?? message);
        }
      } finally {
        if (incremental) {
          setIsLoadingMoreChats(false);
        } else {
          setChatsLoading(false);
        }
        chatFetchInFlightRef.current = false;
      }
    },
    [
      activeRemoteDeviceIdRef,
      appendRemoteAccessDeviceId,
      applyChallengeTargetFromPayload,
      applyRemoteSessionForDevice,
      chatFetchInFlightRef,
      chatFetchLimit,
      chatFetchLimitDefault,
      chats.length,
      desktopUnreachable,
      deviceSetupRequired,
      firstNonEmptyString,
      forceNewChallengeRef,
      getRemoteSessionErrorReason,
      handleAccountDeleted,
      hasSession,
      remoteAuthBootstrapReady,
      hasActiveRemoteSessionContext,
      hasOpenChatTarget,
      hasStoredRemoteSessionForDevice,
      buildRemoteRuntimeUrl,
      isEncryptionKeyMismatchError,
      isRemoteSessionSetupRequiredError,
      logAppEvent,
      parseRemoteJsonResponse,
      previewDebug,
      prepareRemoteSessionRequest,
      refreshAccessTokenSafely,
      remoteRequester,
      remoteCredentialResetReasons,
      remoteSessionByDeviceRef,
      remoteSessionIdRef,
      remoteSessionTokenRef,
      resetRemoteAccessCredentials,
      resolveConversationPreviewFramePath,
      resolveConversationPreviewParts,
      selectFallbackRemoteDeviceId,
      setChatFetchLimit,
      setChats,
      setChatsError,
      setChatsLoading,
      setIsLoadingMoreChats,
      setTotalChatCount,
      signingKeysRef,
      encryptionKeysRef,
      derivedAesKeyRef,
      truncatePreviewDebugText,
    ]
  );

  return {
    loadAgents,
    loadChats,
  };
}
