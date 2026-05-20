import { useCallback, useEffect, useMemo, useRef } from 'react';
import { RuntimeApiEndpoint, createRuntimeApiClient } from '@aglit-ai/types';
import { DEFAULT_CHAT_LANDING_AGLIT_ID } from '../config/mobileAppConstants';
import { createMobileRemoteRuntimeRequester } from '../lib/mobileRemoteRuntimeRequest';
import { useAnywhereAccessStore } from '../stores/anywhere-access-store';
import { useMobileRemoteAuthStore } from '../stores/mobile-remote-auth-store';
import { useMobileRemoteSelectionStore } from '../stores/mobile-remote-selection-store';

const REMOTE_SESSION_BOOTSTRAP_TIMEOUT_MS = 15000;
const DESKTOP_UNREACHABLE_ERROR_TOKENS = [
  'tunnel_unreachable',
  'device_not_found',
  'desktop device is offline',
  'offline or unreachable',
  'anywhere_access_disabled',
] as const;

const isDesktopUnreachablePayload = (
  status: number,
  payload: Record<string, any> | null | undefined
): boolean => {
  if (status < 500 && status !== 404) {
    return false;
  }
  const text = [payload?.code, payload?.reason, payload?.error, payload?.message]
    .filter(value => typeof value === 'string' && value.trim().length > 0)
    .join(' ')
    .toLowerCase();
  return DESKTOP_UNREACHABLE_ERROR_TOKENS.some(token => text.includes(token));
};

const normalizeRemoteAuthUserEmailFilter = (value?: string | null): string | undefined => {
  const trimmed = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return trimmed.length > 0 ? trimmed : undefined;
};

export function useMobileAgentsAndChats(props: any) {
  const storeRemoteAuthBootstrapReady = useMobileRemoteAuthStore(
    state => state.remoteAuthBootstrapReady
  );
  const storeHasActiveRemoteSessionContext = useMobileRemoteAuthStore(
    state => state.hasActiveRemoteSessionContext
  );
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
    userEmail,
  } = props;
  const chatsLengthRef = useRef(Array.isArray(chats) ? chats.length : 0);
  const effectiveRemoteAuthBootstrapReady =
    storeRemoteAuthBootstrapReady || remoteAuthBootstrapReady;
  const effectiveHasActiveRemoteSessionContext =
    storeHasActiveRemoteSessionContext || hasActiveRemoteSessionContext;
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
  const remoteAuthUserEmail = useMemo(
    () => normalizeRemoteAuthUserEmailFilter(userEmail),
    [userEmail]
  );
  const buildRemoteRuntimeUrl = useCallback(
    (
      endpoint: typeof RuntimeApiEndpoint.LIST_CHATS | typeof RuntimeApiEndpoint.LIST_AGENTS,
      query: Record<string, string | number | boolean | null | undefined>
    ) => remoteRuntimeClient.url(endpoint, {}, { query }),
    [remoteRuntimeClient]
  );
  const parseOkRemoteJsonResponseWithRepair = useCallback(
    async <T,>(
      response: Response,
      retryRequest: () => Promise<Response>,
      source: string
    ): Promise<{ response: Response; data: T }> => {
      try {
        return {
          response,
          data: (await parseRemoteJsonResponse(response.clone())) as T,
        };
      } catch (error) {
        const reason = getRemoteSessionErrorReason(error);
        const repairable =
          (typeof reason === 'string' && remoteCredentialResetReasons.has(reason)) ||
          isEncryptionKeyMismatchError(error);
        if (!repairable) {
          throw error;
        }

        console.warn(`[${source}] Remote response parse failed; attempting session repair`, {
          reason,
        });
        const repaired = await repairRemoteSessionAuth(reason ?? 'remote_session_required');
        if (!repaired) {
          throw error;
        }

        const retryResponse = await retryRequest();
        if (!retryResponse.ok) {
          const errorBody = await parseRemoteJsonResponse(retryResponse.clone()).catch(() => null);
          const retryError = new Error(
            (errorBody as any)?.message ||
              (errorBody as any)?.error ||
              `HTTP ${retryResponse.status}: ${retryResponse.statusText}`
          ) as Error & { status: number; body: unknown };
          retryError.status = retryResponse.status;
          retryError.body = errorBody;
          throw retryError;
        }

        return {
          response: retryResponse,
          data: (await parseRemoteJsonResponse(retryResponse.clone())) as T,
        };
      }
    },
    [
      getRemoteSessionErrorReason,
      isEncryptionKeyMismatchError,
      parseRemoteJsonResponse,
      remoteCredentialResetReasons,
      repairRemoteSessionAuth,
    ]
  );
  const resolveAgentListWorkspaceId = useCallback(() => {
    const reservedDefaultId =
      typeof defaultWorkspaceId === 'string' ? defaultWorkspaceId.trim() : '';
    const currentSelection = useMobileRemoteSelectionStore.getState().selectedWorkspaceId.trim();
    if (
      currentSelection.length === 0 ||
      currentSelection === reservedDefaultId ||
      currentSelection === DEFAULT_CHAT_LANDING_AGLIT_ID
    ) {
      return null;
    }
    return currentSelection;
  }, [defaultWorkspaceId]);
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

  useEffect(() => {
    chatsLengthRef.current = Array.isArray(chats) ? chats.length : 0;
  }, [chats]);
  const bootstrapActiveRemoteSessionContext = useCallback(
    async (source: string): Promise<boolean> => {
      if (!activeRemoteDeviceIdRef.current || effectiveHasActiveRemoteSessionContext) {
        return true;
      }
      console.log(`[${source}] remote session context missing; bootstrapping`, {
        activeDeviceId: activeRemoteDeviceIdRef.current,
      });
      const bootstrapKeys = useAnywhereAccessStore.getState().dialogBindings.bootstrapKeys;
      if (typeof bootstrapKeys !== 'function') {
        return false;
      }
      const bootstrapped = await Promise.race([
        bootstrapKeys(),
        new Promise<boolean>(resolve => {
          setTimeout(() => resolve(false), REMOTE_SESSION_BOOTSTRAP_TIMEOUT_MS);
        }),
      ]);
      if (!bootstrapped) {
        console.log(`[${source}] remote session context bootstrap did not complete`, {
          activeDeviceId: activeRemoteDeviceIdRef.current,
        });
      }
      return bootstrapped;
    },
    [activeRemoteDeviceIdRef, effectiveHasActiveRemoteSessionContext]
  );

  const loadAgents = useCallback(async () => {
    if (!hasSession || !effectiveRemoteAuthBootstrapReady) {
      setAgentsPage(0);
      setAgents([]);
      setAgentsLoading(false);
      return;
    }
    if (useAnywhereAccessStore.getState().showAnywhereAccessDialog) {
      return;
    }
    if (activeRemoteDeviceIdRef.current && !effectiveHasActiveRemoteSessionContext) {
      const bootstrapped = await bootstrapActiveRemoteSessionContext('loadAgents');
      if (!bootstrapped) {
        setAgentsLoading(false);
        return;
      }
    }

    setAgentsLoading(true);

    try {
      const fetchAgentsWithDevice = async (deviceIdOverride: string) => {
        const workspaceId = resolveAgentListWorkspaceId();
        const agentsUrl = buildRemoteRuntimeUrl(RuntimeApiEndpoint.LIST_AGENTS, {
          deviceId: deviceIdOverride,
          ...(workspaceId ? { workspaceId } : {}),
        });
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
        if (response.status === 400 && errorBody?.code === 'AGENT_RESOLUTION_FAILED') {
          console.info('[loadAgents] No resolvable agent for current device context', {
            activeDeviceId: activeRemoteDeviceIdRef.current,
            message: errorBody?.message ?? null,
          });
          if (!hasOpenChatTarget) {
            setAgents([]);
          }
          setAgentsError(null);
          return;
        }
        if (response.status >= 500) {
          const desktopUnreachableResponse = isDesktopUnreachablePayload(
            response.status,
            errorBody
          );
          const logServerError = desktopUnreachableResponse ? console.warn : console.info;
          logServerError(
            desktopUnreachableResponse
              ? '[loadAgents] Marking desktop unreachable after server error'
              : '[loadAgents] Leaving desktop status unchanged after transient server error',
            {
              status: response.status,
              statusText: response.statusText,
              activeDeviceId: activeRemoteDeviceIdRef.current,
              reason: errorBody?.reason ?? null,
              message: errorBody?.message ?? null,
            }
          );
          if (desktopUnreachableResponse) {
            setAgents([]);
            setAgentsError(desktopUnreachable);
          }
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

      const parsedAgentsResponse = await parseOkRemoteJsonResponseWithRepair<{
        agents?: any[];
        publishedAgents?: any[];
        availableAgents?: any[];
      }>(
        response,
        () => fetchAgentsWithDevice(attemptedDeviceId),
        'loadAgents'
      );
      response = parsedAgentsResponse.response;
      const data = parsedAgentsResponse.data;

      console.info('[loadAgents] success', {
        activeDeviceId: activeRemoteDeviceIdRef.current,
        keys: Object.keys(data ?? {}),
      });

      const listCandidates =
        (Array.isArray(data?.agents) && data.agents) ||
        (Array.isArray(data?.publishedAgents) && data.publishedAgents) ||
        (Array.isArray(data?.availableAgents) && data.availableAgents) ||
        [];

      if (__DEV__) {
        console.log('[agents] fetched', {
          total: listCandidates.length,
          keys: Object.keys(data ?? {}),
        });
      }

      const filteredAgents = listCandidates.filter((agent: any) => {
        const { agentId: baseId } = parseCompositeAgentId(agent.id);
        return !builderAgentIds.has(baseId) && agent?.hidden !== true;
      });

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
        console.warn('[loadAgents] Remote auth mismatch detected, attempting silent repair');
        const repaired = await repairRemoteSessionAuth(reason ?? 'remote_session_required');
        if (!repaired) {
          resetRemoteAccessCredentials?.(reason ?? 'remote_session_required');
        }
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
    bootstrapActiveRemoteSessionContext,
    buildRemoteRuntimeUrl,
    isEncryptionKeyMismatchError,
    isRemoteSessionSetupRequiredError,
    parseRemoteJsonResponse,
    parseOkRemoteJsonResponseWithRepair,
    parseCompositeAgentId,
    prepareRemoteSessionRequest,
    refreshAccessTokenSafely,
    repairRemoteSessionAuth,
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
      if (!hasSession || !effectiveRemoteAuthBootstrapReady) {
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
      const existingChatCount = incremental && !reset ? chatsLengthRef.current : 0;
      const requestOffset = existingChatCount;
      const requestLimit =
        incremental && !reset ? Math.max(1, effectiveLimit - existingChatCount) : effectiveLimit;

      if (chatFetchInFlightRef.current) {
        return;
      }
      chatFetchInFlightRef.current = true;
      if (activeRemoteDeviceIdRef.current && !effectiveHasActiveRemoteSessionContext) {
        const bootstrapped = await bootstrapActiveRemoteSessionContext('loadChats');
        if (!bootstrapped) {
          setChatsLoading(false);
          setIsLoadingMoreChats(false);
          chatFetchInFlightRef.current = false;
          return;
        }
      }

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
            remoteAuthUserEmail,
          };
          const chatsUrl = buildRemoteRuntimeUrl(RuntimeApiEndpoint.LIST_CHATS, chatsInput);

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
        const preferredInitialDeviceId = initialDeviceId ?? selectFallbackRemoteDeviceId(null);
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
            const desktopUnreachableResponse = isDesktopUnreachablePayload(
              response.status,
              errorBody
            );
            const logServerError = desktopUnreachableResponse ? console.warn : console.info;
            logServerError(
              desktopUnreachableResponse
                ? '[loadChats] Marking desktop unreachable after server error'
                : '[loadChats] Leaving desktop status unchanged after transient server error',
              {
                status: response.status,
                statusText: response.statusText,
                activeDeviceId: activeRemoteDeviceIdRef.current,
                attemptedDeviceId,
                reason: errorBody?.reason ?? null,
                message: errorBody?.message ?? null,
                incremental,
              }
            );
            if (!incremental && desktopUnreachableResponse) {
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

        const parsedChatsResponse = await parseOkRemoteJsonResponseWithRepair<{
          conversations?: any[];
          summaries?: any[];
          totalCount?: number;
        }>(
          response,
          () => withTimeout(fetchChatsWithDevice(attemptedDeviceId)),
          'loadChats'
        );
        response = parsedChatsResponse.response;
        const data = parsedChatsResponse.data;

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
            workspaceId: firstNonEmptyString(
              conv.workspaceId,
              conv.workspace_id,
              conv.sessionContext?.workspaceId,
              conv.sessionContext?.workspace_id,
              conv.metadata?.workspaceId,
              conv.metadata?.workspace_id
            ),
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
          console.warn('[loadChats] Remote auth mismatch detected, attempting silent repair');
          const repaired = await repairRemoteSessionAuth(reason ?? 'remote_session_required');
          if (!repaired) {
            resetRemoteAccessCredentials?.(reason ?? 'remote_session_required');
          }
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
      desktopUnreachable,
      deviceSetupRequired,
      firstNonEmptyString,
      forceNewChallengeRef,
      getRemoteSessionErrorReason,
      handleAccountDeleted,
      hasSession,
      effectiveRemoteAuthBootstrapReady,
      effectiveHasActiveRemoteSessionContext,
      bootstrapActiveRemoteSessionContext,
      hasOpenChatTarget,
      buildRemoteRuntimeUrl,
      isEncryptionKeyMismatchError,
      isRemoteSessionSetupRequiredError,
      logAppEvent,
      parseRemoteJsonResponse,
      parseOkRemoteJsonResponseWithRepair,
      previewDebug,
      prepareRemoteSessionRequest,
      refreshAccessTokenSafely,
      repairRemoteSessionAuth,
      remoteRequester,
      remoteCredentialResetReasons,
      remoteAuthUserEmail,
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
