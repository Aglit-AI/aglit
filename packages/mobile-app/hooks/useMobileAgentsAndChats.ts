import { useCallback, useEffect, useMemo, useRef } from 'react';
import { RuntimeApiEndpoint, createRuntimeApiClient } from '@aglit-ai/types';
import { DEFAULT_CHAT_LANDING_AGLIT_ID } from '../config/mobileAppConstants';
import { createMobileRemoteRuntimeRequester } from '../lib/mobileRemoteRuntimeRequest';
import { useAnywhereAccessStore } from '../stores/anywhere-access-store';
import { useMobileRemoteAuthStore } from '../stores/mobile-remote-auth-store';
import { useMobileRemoteSelectionStore } from '../stores/mobile-remote-selection-store';

const REMOTE_SESSION_BOOTSTRAP_TIMEOUT_MS = 5000;
const MOBILE_LIST_REQUEST_TIMEOUT_MS = 12000;
const DESKTOP_UNREACHABLE_ERROR_TOKENS = [
  'tunnel_unreachable',
  'device_not_found',
  'desktop device is offline',
  'offline or unreachable',
  'anywhere_access_disabled',
] as const;
const CHAT_LIST_TIMEOUT_MESSAGE = 'Recent chats did not finish loading. Tap to reconnect.';

const isAbortLikeError = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === 'AbortError' || error.message.trim().toLowerCase() === 'aborted');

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
  } = props;
  const chatsLengthRef = useRef(Array.isArray(chats) ? chats.length : 0);
  const agentsFetchInFlightRef = useRef(false);
  const agentsRequestGenerationRef = useRef(0);
  const chatsRequestGenerationRef = useRef(0);
  const chatsFetchRequestKeyRef = useRef<string | null>(null);
  const lastSuccessfulChatsContextKeyRef = useRef<string | null>(null);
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
  const buildRemoteRuntimeUrl = useCallback(
    (
      endpoint: typeof RuntimeApiEndpoint.LIST_CHATS | typeof RuntimeApiEndpoint.LIST_AGENTS,
      query: Record<string, string | number | boolean | null | undefined>
    ) => remoteRuntimeClient.url(endpoint, {}, { query }),
    [remoteRuntimeClient]
  );
  const parseOkRemoteJsonResponseWithRepair = useCallback(
    async <T>(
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
  const isCurrentListContext = useCallback(
    (deviceId: string | null | undefined, workspaceId: string | null | undefined): boolean => {
      const currentDeviceId = activeRemoteDeviceIdRef.current?.trim() || null;
      const requestDeviceId =
        typeof deviceId === 'string' && deviceId.trim().length > 0 ? deviceId.trim() : null;
      return (
        currentDeviceId === requestDeviceId &&
        resolveAgentListWorkspaceId() === (workspaceId ?? null)
      );
    },
    [activeRemoteDeviceIdRef, resolveAgentListWorkspaceId]
  );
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

  const requestRemoteList = useCallback(
    async (url: string): Promise<Response> => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), MOBILE_LIST_REQUEST_TIMEOUT_MS);
      try {
        const response = await remoteRequester.request(url, {
          signal: controller.signal,
        });

        if (response.status === 403) {
          const body = await response
            .clone()
            .json()
            .catch(() => null);
          if (body?.error === 'account_deleted' || body?.code === 'account_deleted') {
            await handleAccountDeleted();
          }
        }

        return response;
      } finally {
        clearTimeout(timeout);
      }
    },
    [handleAccountDeleted, remoteRequester]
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
  const ensureRemoteSessionContextForDevice = useCallback(
    async (deviceId: string | null | undefined, source: string): Promise<boolean> => {
      const normalizedDeviceId =
        typeof deviceId === 'string' && deviceId.trim().length > 0 ? deviceId.trim() : null;
      if (!normalizedDeviceId) {
        return false;
      }
      if (activeRemoteDeviceIdRef.current !== normalizedDeviceId) {
        applyRemoteSessionForDevice(normalizedDeviceId, { reloadWebView: false });
      }
      return bootstrapActiveRemoteSessionContext(source);
    },
    [activeRemoteDeviceIdRef, applyRemoteSessionForDevice, bootstrapActiveRemoteSessionContext]
  );

  const loadAgents = useCallback(async () => {
    const requestGeneration = ++agentsRequestGenerationRef.current;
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
      const bootstrapped = await ensureRemoteSessionContextForDevice(
        activeRemoteDeviceIdRef.current,
        'loadAgents'
      );
      if (!bootstrapped) {
        setAgentsLoading(false);
        return;
      }
    }

    agentsFetchInFlightRef.current = true;
    setAgentsLoading(true);

    let attemptedDeviceIdForRequest: string | null = null;
    const requestWorkspaceId = resolveAgentListWorkspaceId();

    try {
      const fetchAgentsWithDevice = async (deviceIdOverride: string) => {
        const agentsUrl = buildRemoteRuntimeUrl(RuntimeApiEndpoint.LIST_AGENTS, {
          deviceId: deviceIdOverride,
          ...(requestWorkspaceId ? { workspaceId: requestWorkspaceId } : {}),
        });
        if (__DEV__) {
          console.log('[loadAgents] requesting agents list', {
            activeDeviceId: activeRemoteDeviceIdRef.current,
            deviceId: deviceIdOverride,
            workspaceId: requestWorkspaceId,
            url: agentsUrl,
          });
        }
        return requestRemoteList(agentsUrl);
      };

      const initialDeviceId = activeRemoteDeviceIdRef.current;
      const preferredInitialDeviceId = initialDeviceId ?? selectFallbackRemoteDeviceId(null);
      if (preferredInitialDeviceId && preferredInitialDeviceId !== initialDeviceId) {
        applyRemoteSessionForDevice(preferredInitialDeviceId, { reloadWebView: false });
      }

      let attemptedDeviceId = preferredInitialDeviceId ?? initialDeviceId;
      attemptedDeviceIdForRequest = attemptedDeviceId ?? null;
      if (!attemptedDeviceId) {
        setAgents([]);
        setAgentsError(null);
        return;
      }
      const bootstrapped = await ensureRemoteSessionContextForDevice(
        attemptedDeviceId,
        'loadAgents'
      );
      if (!bootstrapped) {
        setAgentsLoading(false);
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
            attemptedDeviceIdForRequest = fallbackDeviceId;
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
      }>(response, () => fetchAgentsWithDevice(attemptedDeviceId), 'loadAgents');
      response = parsedAgentsResponse.response;
      const data = parsedAgentsResponse.data;

      if (
        requestGeneration !== agentsRequestGenerationRef.current ||
        !isCurrentListContext(attemptedDeviceId, requestWorkspaceId)
      ) {
        console.info('[loadAgents] Ignoring stale agents response', {
          attemptedDeviceId,
          currentDeviceId: activeRemoteDeviceIdRef.current,
          requestWorkspaceId,
          currentWorkspaceId: resolveAgentListWorkspaceId(),
        });
        return;
      }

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
      if (
        requestGeneration !== agentsRequestGenerationRef.current ||
        !isCurrentListContext(attemptedDeviceIdForRequest, requestWorkspaceId)
      ) {
        console.info('[loadAgents] Ignoring stale agents error', {
          attemptedDeviceId: attemptedDeviceIdForRequest,
          currentDeviceId: activeRemoteDeviceIdRef.current,
          requestWorkspaceId,
          currentWorkspaceId: resolveAgentListWorkspaceId(),
        });
        return;
      }
      const requiresSetup = isRemoteSessionSetupRequiredError(error);
      const timedOut = isAbortLikeError(error);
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
      if (timedOut) {
        console.info('[loadAgents] Ignoring agents request timeout', {
          activeDeviceId: activeRemoteDeviceIdRef.current,
          attemptedDeviceId: attemptedDeviceIdForRequest,
          requestWorkspaceId,
          hasOpenChatTarget,
        });
        logAppEvent('agent_list_load_failed', {
          error_type: 'request_timeout',
          error_name: error instanceof Error ? error.name : 'unknown',
        });
        return;
      }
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
      if (requestGeneration === agentsRequestGenerationRef.current) {
        agentsFetchInFlightRef.current = false;
        setAgentsLoading(false);
      }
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
    hasSession,
    effectiveRemoteAuthBootstrapReady,
    effectiveHasActiveRemoteSessionContext,
    buildRemoteRuntimeUrl,
    ensureRemoteSessionContextForDevice,
    isCurrentListContext,
    isEncryptionKeyMismatchError,
    isRemoteSessionSetupRequiredError,
    parseRemoteJsonResponse,
    parseOkRemoteJsonResponseWithRepair,
    parseCompositeAgentId,
    repairRemoteSessionAuth,
    requestRemoteList,
    remoteCredentialResetReasons,
    remoteSessionIdRef,
    remoteSessionTokenRef,
    resetRemoteAccessCredentials,
    resolveAgentListWorkspaceId,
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
      if (useAnywhereAccessStore.getState().showAnywhereAccessDialog) {
        return;
      }

      const requestGeneration = ++chatsRequestGenerationRef.current;
      if (!hasSession || !effectiveRemoteAuthBootstrapReady) {
        // Keep any previously cached chats (store is the cache) instead of wiping on transient
        // no-session (e.g. during remote auth repair or device switch). The current fetch
        // lifecycle will still run when ready and overwrite with fresh data.
        setChatFetchLimit(chatFetchLimitDefault);
        setChatsLoading(false);
        setIsLoadingMoreChats(false);
        chatFetchInFlightRef.current = false;
        return;
      }

      const effectiveLimit = typeof limit === 'number' ? limit : chatFetchLimit;
      const incremental = options.incremental === true;
      const reset = options.reset === true;
      const existingChatCount = incremental && !reset ? chatsLengthRef.current : 0;
      const requestOffset = existingChatCount;
      const requestLimit =
        incremental && !reset ? Math.max(1, effectiveLimit - existingChatCount) : effectiveLimit;
      const requestWorkspaceId = resolveAgentListWorkspaceId();
      const initialDeviceIdForRequest =
        activeRemoteDeviceIdRef.current ?? selectFallbackRemoteDeviceId(null);
      const requestContextKey = `${initialDeviceIdForRequest ?? ''}::${requestWorkspaceId ?? ''}`;
      const requestKey = JSON.stringify({
        context: requestContextKey,
        incremental,
        reset,
        requestLimit,
        requestOffset,
      });

      if (chatFetchInFlightRef.current && chatsFetchRequestKeyRef.current === requestKey) {
        console.info('[loadChats] Skipping duplicate in-flight chats request', {
          activeDeviceId: activeRemoteDeviceIdRef.current,
          requestWorkspaceId,
          incremental,
          reset,
          requestLimit,
          requestOffset,
        });
        return;
      }

      chatFetchInFlightRef.current = true;
      chatsFetchRequestKeyRef.current = requestKey;
      if (activeRemoteDeviceIdRef.current && !effectiveHasActiveRemoteSessionContext) {
        const bootstrapped = await ensureRemoteSessionContextForDevice(
          activeRemoteDeviceIdRef.current,
          'loadChats'
        );
        if (!bootstrapped) {
          setChatsLoading(false);
          setIsLoadingMoreChats(false);
          chatFetchInFlightRef.current = false;
          chatsFetchRequestKeyRef.current = null;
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
        // Cache support for chats (like tasks): if the store already has previous data from a prior
        // successful load (the store persists across navigations/mounts as the in-memory cache),
        // skip the full loading state so the UI keeps showing the cached recent chats immediately.
        // We still perform the exact same fetch/request lifecycle for fresh data (per current
        // polling/mount/scope-change logic) and update the store on success. This makes the
        // remote workspace chat lists feel cached/snappy while keeping the existing data
        // fetching behavior unchanged.
        const currentChats = chats || [];
        if (currentChats.length > 0) {
          setChatsLoading(false);
        } else {
          setChatsLoading(true);
        }
      }

      let attemptedDeviceIdForRequest: string | null = null;

      try {
        const fetchChatsWithDevice = async (deviceIdOverride: string) => {
          const chatsInput = {
            limit: requestLimit,
            offset: requestOffset,
            deviceId: deviceIdOverride,
            ...(requestWorkspaceId ? { workspaceId: requestWorkspaceId } : {}),
          };
          const chatsUrl = buildRemoteRuntimeUrl(RuntimeApiEndpoint.LIST_CHATS, chatsInput);

          return requestRemoteList(chatsUrl);
        };

        const initialDeviceId = activeRemoteDeviceIdRef.current;
        const preferredInitialDeviceId = initialDeviceId ?? selectFallbackRemoteDeviceId(null);
        if (preferredInitialDeviceId && preferredInitialDeviceId !== initialDeviceId) {
          applyRemoteSessionForDevice(preferredInitialDeviceId, { reloadWebView: false });
        }

        let attemptedDeviceId = preferredInitialDeviceId ?? initialDeviceId;
        attemptedDeviceIdForRequest = attemptedDeviceId ?? null;
        if (!attemptedDeviceId) {
          if (!incremental) {
            setChats([]);
            setTotalChatCount(0);
            setChatsError(null);
          }
          return;
        }
        const bootstrapped = await ensureRemoteSessionContextForDevice(
          attemptedDeviceId,
          'loadChats'
        );
        if (!bootstrapped) {
          setChatsLoading(false);
          setIsLoadingMoreChats(false);
          chatFetchInFlightRef.current = false;
          chatsFetchRequestKeyRef.current = null;
          return;
        }
        let response = await fetchChatsWithDevice(attemptedDeviceId);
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
              attemptedDeviceIdForRequest = fallbackDeviceId;
              response = await fetchChatsWithDevice(fallbackDeviceId);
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
        }>(response, () => fetchChatsWithDevice(attemptedDeviceId), 'loadChats');
        response = parsedChatsResponse.response;
        const data = parsedChatsResponse.data;

        if (
          requestGeneration !== chatsRequestGenerationRef.current ||
          !isCurrentListContext(attemptedDeviceId, requestWorkspaceId)
        ) {
          console.info('[loadChats] Ignoring stale chats response', {
            attemptedDeviceId,
            currentDeviceId: activeRemoteDeviceIdRef.current,
            requestWorkspaceId,
            currentWorkspaceId: resolveAgentListWorkspaceId(),
            incremental,
          });
          return;
        }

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
        lastSuccessfulChatsContextKeyRef.current = requestContextKey;
        logAppEvent('chat_list_loaded', {
          fetch_limit: effectiveLimit,
          request_limit: requestLimit,
          request_offset: requestOffset,
          incremental,
          result_count: normalized.length,
          total_count: totalCount,
        });
      } catch (error) {
        if (
          requestGeneration !== chatsRequestGenerationRef.current ||
          !isCurrentListContext(attemptedDeviceIdForRequest, requestWorkspaceId)
        ) {
          console.info('[loadChats] Ignoring stale chats error', {
            attemptedDeviceId: attemptedDeviceIdForRequest,
            currentDeviceId: activeRemoteDeviceIdRef.current,
            requestWorkspaceId,
            currentWorkspaceId: resolveAgentListWorkspaceId(),
            incremental,
          });
          return;
        }
        const requiresSetup = isRemoteSessionSetupRequiredError(error);
        const timedOut = isAbortLikeError(error);
        const canPreserveExistingChatsForContext =
          chatsLengthRef.current > 0 &&
          lastSuccessfulChatsContextKeyRef.current === requestContextKey;
        if (timedOut && (incremental || canPreserveExistingChatsForContext)) {
          console.info('[loadChats] Ignoring background chats request timeout', {
            activeDeviceId: activeRemoteDeviceIdRef.current,
            attemptedDeviceId: attemptedDeviceIdForRequest,
            requestWorkspaceId,
            incremental,
            preservedExistingChats: canPreserveExistingChatsForContext,
          });
          logAppEvent('chat_list_load_failed', {
            fetch_limit: effectiveLimit,
            incremental,
            error_type: 'request_timeout',
            error_name: error instanceof Error ? error.name : 'unknown',
          });
          return;
        }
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
          error_type: requiresSetup
            ? 'setup_required'
            : timedOut
              ? 'request_timeout'
              : 'request_error',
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
          if (!canPreserveExistingChatsForContext) {
            setChats([]);
            setTotalChatCount(0);
          }
          return;
        }
        if (needsKeyReset && hasRemoteCredentials && !isRetryable) {
          console.warn('[loadChats] Remote auth mismatch detected, attempting silent repair');
          const repaired = await repairRemoteSessionAuth(reason ?? 'remote_session_required');
          if (!repaired) {
            resetRemoteAccessCredentials?.(reason ?? 'remote_session_required');
          }
          setChatsError(deviceSetupRequired);
          if (!canPreserveExistingChatsForContext) {
            setChats([]);
            setTotalChatCount(0);
          }
          return;
        }
        const message = requiresSetup
          ? deviceSetupRequired
          : timedOut
            ? CHAT_LIST_TIMEOUT_MESSAGE
            : error instanceof Error
              ? error.message
              : 'Unable to load chats. Please try again.';
        if (!incremental) {
          setChatsError(message);
          if (!canPreserveExistingChatsForContext) {
            setChats([]);
            setTotalChatCount(0);
          }
        } else {
          setChatsError((prev: string | null) => prev ?? message);
        }
      } finally {
        if (requestGeneration === chatsRequestGenerationRef.current) {
          if (incremental) {
            setIsLoadingMoreChats(false);
          } else {
            setChatsLoading(false);
          }
          chatFetchInFlightRef.current = false;
          chatsFetchRequestKeyRef.current = null;
        }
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
      hasSession,
      effectiveRemoteAuthBootstrapReady,
      effectiveHasActiveRemoteSessionContext,
      hasOpenChatTarget,
      buildRemoteRuntimeUrl,
      ensureRemoteSessionContextForDevice,
      isCurrentListContext,
      isEncryptionKeyMismatchError,
      isRemoteSessionSetupRequiredError,
      logAppEvent,
      parseRemoteJsonResponse,
      parseOkRemoteJsonResponseWithRepair,
      previewDebug,
      repairRemoteSessionAuth,
      requestRemoteList,
      remoteCredentialResetReasons,
      remoteSessionIdRef,
      remoteSessionTokenRef,
      resetRemoteAccessCredentials,
      resolveAgentListWorkspaceId,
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
