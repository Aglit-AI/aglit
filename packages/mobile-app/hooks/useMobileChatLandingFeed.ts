import { useCallback, useMemo } from 'react';

import {
  buildHomePersonalizationScopeId,
  createRuntimeApiClient,
  RuntimeApiEndpoint,
} from '@aglit-ai/types';
import type { HomePersonalization } from '@aglit-ai/types';
import { normalizeHomePersonalizationSources } from '../components/home/homePersonalizationSourceDisplay';
import { createMobileRemoteRuntimeRequester } from '../lib/mobileRemoteRuntimeRequest';
import { useAnywhereAccessStore } from '../stores/anywhere-access-store';
import { useMobileRemoteAuthStore } from '../stores/mobile-remote-auth-store';

type CachedChatLandingFeed = {
  personalization: HomePersonalization | null;
  taskItems: unknown[];
  useWorkspaceTaskRailOnly: boolean;
};

const chatLandingFeedCache = new Map<string, CachedChatLandingFeed>();
const DEFAULT_HOME_PERSONALIZATION_WORKSPACE_ID = 'default';

const mergeHomePersonalizations = (
  primary: HomePersonalization | null,
  fallback: HomePersonalization | null
): HomePersonalization | null => {
  if (!primary && !fallback) {
    return null;
  }
  const resolvedBackgrounds =
    primary?.backgrounds && primary.backgrounds.length > 0
      ? [...primary.backgrounds]
      : fallback?.backgrounds
        ? [...fallback.backgrounds]
        : undefined;
  const resolvedMusic =
    primary?.music && primary.music.length > 0
      ? [...primary.music]
      : fallback?.music
        ? [...fallback.music]
        : undefined;
  const primaryTheme =
    primary?.theme && Object.keys(primary.theme).length > 0 ? primary.theme : undefined;
  const fallbackTheme =
    fallback?.theme && Object.keys(fallback.theme).length > 0 ? fallback.theme : undefined;

  return normalizeHomePersonalizationSources({
    version: primary?.version ?? fallback?.version ?? 1,
    updatedAt:
      [primary?.updatedAt, fallback?.updatedAt]
        .filter((value): value is string => Boolean(value))
        .sort()
        .at(-1) ?? new Date().toISOString(),
    ...(resolvedBackgrounds ? { backgrounds: resolvedBackgrounds } : {}),
    ...(resolvedMusic ? { music: resolvedMusic } : {}),
    ...(primaryTheme || fallbackTheme ? { theme: primaryTheme ?? fallbackTheme } : {}),
  });
};

const parseHomePersonalizationPayload = (value: unknown): HomePersonalization | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  const updatedAt =
    typeof candidate.updatedAt === 'string' && candidate.updatedAt.trim().length > 0
      ? candidate.updatedAt
      : null;
  const version =
    typeof candidate.version === 'number'
      ? candidate.version
      : typeof candidate.version === 'string' && candidate.version.trim().length > 0
        ? Number(candidate.version)
        : null;
  if (updatedAt === null && version === null && !Array.isArray(candidate.backgrounds)) {
    return null;
  }
  return normalizeHomePersonalizationSources(candidate as unknown as HomePersonalization);
};

const parseHomePersonalizationText = (text: string): HomePersonalization | null => {
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }
  try {
    return parseHomePersonalizationPayload(JSON.parse(trimmed));
  } catch {
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace < 0 || lastBrace <= firstBrace) {
      return null;
    }
    try {
      return parseHomePersonalizationPayload(JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)));
    } catch {
      return null;
    }
  }
};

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
    decryptResponseData,
    parseRemoteJsonResponse,
    homePersonalizationSessionId,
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
        ? DEFAULT_HOME_PERSONALIZATION_WORKSPACE_ID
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
        setChatLandingPersonalization(cachedFeed.personalization);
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
        const resolvedAgent = resolveAgentTarget(
          normalizedAgentId,
          activeRemoteDeviceIdRef.current
        );
        const fetchHomePersonalization = async (): Promise<any | null> => {
          const personalizationScopeId = buildHomePersonalizationScopeId(
            isDefaultWorkspace ? null : normalizedReferenceId
          );
          const personalizationUrl = remoteRuntimeClient.url(
            RuntimeApiEndpoint.GET_WORKSPACE_HOME_PERSONALIZATION,
            { workspaceId: apiWorkspaceId },
            {
              query: {
                agentId: resolvedAgent.baseAgentId,
                scopeId: personalizationScopeId,
                ...(resolvedAgent.deviceId ? { deviceId: resolvedAgent.deviceId } : {}),
              },
            }
          );
          try {
            const response = await remoteRequester.request(personalizationUrl);
            if (!response.ok) {
              throw new Error(
                (await response.text().catch(() => '')).trim() || response.statusText
              );
            }

            const data = await parseRemoteJsonResponse(response).catch(() => null);
            return (
              parseHomePersonalizationPayload(data?.personalization) ??
              parseHomePersonalizationPayload(data) ??
              null
            );
          } catch (error) {
            return null;
          }
        };

        if (isDefaultWorkspace) {
          if (applyCachedFeed()) {
            return;
          }
          const personalization = await fetchHomePersonalization();
          const isStaleDefaultRequest =
            chatLandingFeedRequestIdRef.current !== requestId ||
            selectedChatLandingAgentIdRef.current !== normalizedAgentId ||
            selectedWorkspaceIdRef.current !== defaultWorkspaceId;
          if (isStaleDefaultRequest) {
            return;
          }
          chatLandingFeedCache.set(requestFeedKey, {
            personalization,
            taskItems: [],
            useWorkspaceTaskRailOnly: false,
          });
          console.log('[mobile chat landing feed] request:success-default', {
            requestId,
            workspaceId: normalizedReferenceId || defaultWorkspaceId,
            agentId: normalizedAgentId || null,
            hasPersonalization: Boolean(personalization),
          });
          chatLandingLastResolvedFeedKeyRef.current = requestFeedKey;
          setChatLandingPersonalization(personalization);
          setChatLandingFeedTaskItems([]);
          setChatLandingUseWorkspaceTaskRailOnly(false);
          return;
        }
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
        const [response, primaryPersonalization] = await Promise.all([
          remoteRequester.request(feedUrl),
          fetchHomePersonalization(),
        ]);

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
        const mergedPrimaryPersonalization = mergeHomePersonalizations(
          data?.personalization ?? null,
          primaryPersonalization
        );
        const mergedPersonalization = mergedPrimaryPersonalization;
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
          personalization: mergedPersonalization,
          taskItems: nextTaskItems,
          useWorkspaceTaskRailOnly: nextUseWorkspaceTaskRailOnly,
        });
        console.log('[mobile chat landing feed] request:success', {
          requestId,
          workspaceId: normalizedReferenceId || defaultWorkspaceId,
          agentId: normalizedAgentId || null,
          taskItemCount: nextTaskItems.length,
          useWorkspaceTaskRailOnly: nextUseWorkspaceTaskRailOnly,
          hasPersonalization: Boolean(mergedPersonalization),
          sampleTaskItems: nextTaskItems.slice(0, 5).map((task: any) => ({
            id: typeof task?.id === 'string' ? task.id : null,
            title: typeof task?.title === 'string' ? task.title : null,
            imageUrl: typeof task?.imageUrl === 'string' ? task.imageUrl : null,
            thumbUrl: typeof task?.thumbUrl === 'string' ? task.thumbUrl : null,
          })),
          hasBackgrounds:
            Array.isArray((mergedPersonalization as any)?.backgrounds) &&
            (mergedPersonalization as any).backgrounds.length > 0,
        });
        chatLandingLastResolvedFeedKeyRef.current = requestFeedKey;
        setChatLandingPersonalization(mergedPersonalization);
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
      decryptResponseData,
      defaultWorkspaceId,
      hasSession,
      effectiveRemoteAuthBootstrapReady,
      effectiveHasActiveRemoteSessionContext,
      homePersonalizationSessionId,
      isEncryptionKeyMismatchError,
      parseRemoteJsonResponse,
      prepareRemoteSessionRequest,
      refreshAccessTokenSafely,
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
