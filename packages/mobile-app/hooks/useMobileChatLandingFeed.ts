import { useCallback, useMemo } from 'react';

import { createRuntimeApiClient, RuntimeApiEndpoint } from '@aglit-ai/types';
import { createMobileRemoteRuntimeRequester } from '../lib/mobileRemoteRuntimeRequest';
import { useAnywhereAccessStore } from '../stores/anywhere-access-store';
import { useMobileRemoteAuthStore } from '../stores/mobile-remote-auth-store';

type CachedChatLandingFeed = {
  taskItems: unknown[];
  useWorkspaceTaskRailOnly: boolean;
};

const chatLandingFeedCache = new Map<string, CachedChatLandingFeed>();
const DEFAULT_RAIL_FEED_WORKSPACE_ID = 'default';

export function useMobileChatLandingFeed(props: any) {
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
    chatLandingFeedRequestIdRef,
    selectedChatLandingAgentIdRef,
    selectedWorkspaceIdRef,
    chatLandingLastResolvedFeedKeyRef,
    setChatLandingPersonalization,
    setChatLandingFeedTaskItems,
    setChatLandingUseWorkspaceTaskRailOnly,
    resolveAgentTarget,
    activeRemoteDeviceIdRef,
    remoteAccessApiUrl,
    prepareRemoteSessionRequest,
    refreshAccessTokenSafely,
    repairRemoteSessionAuth,
    parseRemoteJsonResponse,
    defaultWorkspaceId,
    getRemoteSessionErrorReason,
    isEncryptionKeyMismatchError,
    remoteCredentialResetReasons,
    resetRemoteAccessCredentials,
  } = props;
  const effectiveRemoteAuthBootstrapReady =
    storeRemoteAuthBootstrapReady || remoteAuthBootstrapReady;
  const effectiveHasActiveRemoteSessionContext =
    storeHasActiveRemoteSessionContext || hasActiveRemoteSessionContext;

  const remoteRuntimeBaseUrl = useMemo(() => {
    try {
      return new URL(String(remoteAccessApiUrl || '')).origin;
    } catch {
      return String(remoteAccessApiUrl || '').replace(/\/remote-access\/api\/?$/i, '');
    }
  }, [remoteAccessApiUrl]);
  const remoteRuntimeClient = useMemo(
    () =>
      createRuntimeApiClient({
        baseUrl: remoteRuntimeBaseUrl,
        context: 'remote',
      }),
    [remoteRuntimeBaseUrl]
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

  const loadChatLandingFeed = useCallback(
    async (agentId?: string | null, workspaceId?: string | null) => {
      const normalizedAgentId = typeof agentId === 'string' ? agentId.trim() : '';
      const requestId = ++chatLandingFeedRequestIdRef.current;
      const normalizedReferenceId =
        typeof workspaceId === 'string' && workspaceId.trim().length > 0 ? workspaceId.trim() : '';
      const isDefaultWorkspace =
        normalizedReferenceId.length === 0 || normalizedReferenceId === defaultWorkspaceId;
      const apiWorkspaceId = isDefaultWorkspace
        ? DEFAULT_RAIL_FEED_WORKSPACE_ID
        : normalizedReferenceId;
      const activeDeviceFeedKey =
        typeof activeRemoteDeviceIdRef.current === 'string'
          ? activeRemoteDeviceIdRef.current.trim()
          : '';
      const requestFeedKey = `${activeDeviceFeedKey || 'local'}::${normalizedAgentId}::${
        normalizedReferenceId || defaultWorkspaceId
      }`;
      console.log('[mobile chat landing feed] request:start', {
        requestId,
        agentId: normalizedAgentId || null,
        workspaceId: normalizedReferenceId || defaultWorkspaceId,
        selectedWorkspaceId: selectedWorkspaceIdRef.current ?? null,
        activeRemoteDeviceId: activeRemoteDeviceIdRef.current ?? null,
        hasSession,
        effectiveRemoteAuthBootstrapReady,
        effectiveHasActiveRemoteSessionContext,
      });
      const applyCachedFeed = (): boolean => {
        const cachedFeed = chatLandingFeedCache.get(requestFeedKey);
        if (!cachedFeed) {
          return false;
        }
        console.log('[mobile chat landing feed] request:cache-hit', {
          requestId,
          activeRemoteDeviceId: activeDeviceFeedKey || null,
          workspaceId: normalizedReferenceId || defaultWorkspaceId,
          agentId: normalizedAgentId || null,
        });
        chatLandingLastResolvedFeedKeyRef.current = requestFeedKey;
        setChatLandingPersonalization(null);
        setChatLandingFeedTaskItems(cachedFeed.taskItems as any[]);
        setChatLandingUseWorkspaceTaskRailOnly(cachedFeed.useWorkspaceTaskRailOnly);
        return true;
      };
      if (!hasSession || !effectiveRemoteAuthBootstrapReady || !normalizedAgentId) {
        setChatLandingPersonalization(null);
        setChatLandingFeedTaskItems([]);
        setChatLandingUseWorkspaceTaskRailOnly(false);
        chatLandingLastResolvedFeedKeyRef.current = null;
        return;
      }

      if (useAnywhereAccessStore.getState().showAnywhereAccessDialog) {
        if (applyCachedFeed()) {
          return;
        }
        return;
      }
      if (activeRemoteDeviceIdRef.current && !effectiveHasActiveRemoteSessionContext) {
        if (applyCachedFeed()) {
          return;
        }
        return;
      }

      try {
        if (isDefaultWorkspace) {
          if (applyCachedFeed()) {
            return;
          }
          const isStaleDefaultRequest =
            chatLandingFeedRequestIdRef.current !== requestId ||
            selectedChatLandingAgentIdRef.current !== normalizedAgentId ||
            selectedWorkspaceIdRef.current !== defaultWorkspaceId;
          if (isStaleDefaultRequest) {
            return;
          }
          chatLandingFeedCache.set(requestFeedKey, {
            taskItems: [],
            useWorkspaceTaskRailOnly: false,
          });
          console.log('[mobile chat landing feed] request:success-default', {
            requestId,
            workspaceId: normalizedReferenceId || defaultWorkspaceId,
            agentId: normalizedAgentId || null,
          });
          chatLandingLastResolvedFeedKeyRef.current = requestFeedKey;
          setChatLandingPersonalization(null);
          setChatLandingFeedTaskItems([]);
          setChatLandingUseWorkspaceTaskRailOnly(false);
          return;
        }

        const resolvedAgent = resolveAgentTarget(
          normalizedAgentId,
          activeRemoteDeviceIdRef.current
        );
        const feedUrl = remoteRuntimeClient.url(
          RuntimeApiEndpoint.GET_WORKSPACE_RAIL_FEED,
          { workspaceId: apiWorkspaceId },
          {
            query: {
              agentId: resolvedAgent.baseAgentId,
              ...(resolvedAgent.deviceId ? { deviceId: resolvedAgent.deviceId } : {}),
            },
          }
        );
        const response = await remoteRequester.request(feedUrl);

        if (!response.ok) {
          if (applyCachedFeed()) {
            return;
          }
          if (normalizedReferenceId.length > 0) {
            return;
          }
          if (chatLandingLastResolvedFeedKeyRef.current !== requestFeedKey) {
            setChatLandingPersonalization(null);
            setChatLandingFeedTaskItems([]);
            setChatLandingUseWorkspaceTaskRailOnly(false);
          }
          return;
        }

        const data = await parseRemoteJsonResponse(response);
        const isStaleRequest =
          chatLandingFeedRequestIdRef.current !== requestId ||
          selectedChatLandingAgentIdRef.current !== normalizedAgentId ||
          selectedWorkspaceIdRef.current !==
            (normalizedReferenceId.length > 0 ? normalizedReferenceId : defaultWorkspaceId);
        if (isStaleRequest) {
          return;
        }

        const nextTaskItems = Array.isArray(data?.taskItems) ? data.taskItems : [];
        const nextUseWorkspaceTaskRailOnly =
          data?.useWorkspaceTaskRailOnly === true || normalizedReferenceId.length > 0;
        chatLandingFeedCache.set(requestFeedKey, {
          taskItems: nextTaskItems,
          useWorkspaceTaskRailOnly: nextUseWorkspaceTaskRailOnly,
        });
        console.log('[mobile chat landing feed] request:success', {
          requestId,
          workspaceId: normalizedReferenceId || defaultWorkspaceId,
          agentId: normalizedAgentId || null,
          taskItemCount: nextTaskItems.length,
          useWorkspaceTaskRailOnly: nextUseWorkspaceTaskRailOnly,
          sampleTaskItems: nextTaskItems.slice(0, 5).map((task: any) => ({
            id: typeof task?.id === 'string' ? task.id : null,
            title: typeof task?.title === 'string' ? task.title : null,
            imageUrl: typeof task?.imageUrl === 'string' ? task.imageUrl : null,
            thumbUrl: typeof task?.thumbUrl === 'string' ? task.thumbUrl : null,
          })),
        });
        chatLandingLastResolvedFeedKeyRef.current = requestFeedKey;
        setChatLandingPersonalization(null);
        setChatLandingFeedTaskItems(nextTaskItems);
        setChatLandingUseWorkspaceTaskRailOnly(nextUseWorkspaceTaskRailOnly);
      } catch (error) {
        console.warn('Failed to load chat landing feed', error);
        console.log('[mobile chat landing feed] request:error', {
          requestId,
          workspaceId: normalizedReferenceId || defaultWorkspaceId,
          agentId: normalizedAgentId || null,
          selectedWorkspaceId: selectedWorkspaceIdRef.current ?? null,
          message: error instanceof Error ? error.message : String(error ?? ''),
        });
        const reason = getRemoteSessionErrorReason(error);
        const needsKeyReset =
          (typeof reason === 'string' && remoteCredentialResetReasons.has(reason)) ||
          isEncryptionKeyMismatchError(error);
        if (needsKeyReset) {
          const repaired = await repairRemoteSessionAuth(reason ?? 'remote_session_required');
          if (!repaired) {
            resetRemoteAccessCredentials?.(reason ?? 'remote_session_required');
          }
        }
        if (applyCachedFeed()) {
          return;
        }
        if (normalizedReferenceId.length > 0) {
          return;
        }
        if (
          chatLandingFeedRequestIdRef.current === requestId &&
          chatLandingLastResolvedFeedKeyRef.current !== requestFeedKey
        ) {
          setChatLandingPersonalization(null);
          setChatLandingFeedTaskItems([]);
          setChatLandingUseWorkspaceTaskRailOnly(false);
        }
      }
    },
    [
      activeRemoteDeviceIdRef,
      chatLandingFeedRequestIdRef,
      chatLandingLastResolvedFeedKeyRef,
      defaultWorkspaceId,
      hasSession,
      effectiveRemoteAuthBootstrapReady,
      effectiveHasActiveRemoteSessionContext,
      isEncryptionKeyMismatchError,
      parseRemoteJsonResponse,
      repairRemoteSessionAuth,
      remoteRuntimeClient,
      remoteRequester,
      getRemoteSessionErrorReason,
      remoteCredentialResetReasons,
      resetRemoteAccessCredentials,
      resolveAgentTarget,
      selectedChatLandingAgentIdRef,
      selectedWorkspaceIdRef,
      setChatLandingFeedTaskItems,
      setChatLandingPersonalization,
      setChatLandingUseWorkspaceTaskRailOnly,
    ]
  );

  return { loadChatLandingFeed };
}
