import { useCallback, useMemo } from 'react';

import {
  buildHomePersonalizationScopeId,
  createRuntimeApiClient,
  RuntimeApiEndpoint,
} from '@aglit-ai/types';
import type { HomePersonalization } from '@aglit-ai/types';
import { normalizeHomePersonalizationSources } from '../components/home/homePersonalizationSourceDisplay';
import { useAnywhereAccessStore } from '../stores/anywhere-access-store';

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
  const {
    hasSession,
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
    fetchWithRetry,
    buildAuthHeaders,
    refreshAccessTokenSafely,
    handleAccountDeleted,
    decryptResponseData,
    parseRemoteJsonResponse,
    homePersonalizationSessionId,
    defaultWorkspaceId,
    getRemoteSessionErrorReason,
    isEncryptionKeyMismatchError,
    remoteCredentialResetReasons,
    resetRemoteAccessCredentials,
  } = props;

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
      const requestFeedKey = `${normalizedAgentId}::${normalizedReferenceId || defaultWorkspaceId}`;
      const applyCachedFeed = (): boolean => {
        const cachedFeed = chatLandingFeedCache.get(requestFeedKey);
        if (!cachedFeed) {
          return false;
        }
        chatLandingLastResolvedFeedKeyRef.current = requestFeedKey;
        setChatLandingPersonalization(cachedFeed.personalization);
        setChatLandingFeedTaskItems(cachedFeed.taskItems as any[]);
        setChatLandingUseWorkspaceTaskRailOnly(cachedFeed.useWorkspaceTaskRailOnly);
        return true;
      };
      if (!hasSession || !normalizedAgentId) {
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
      if (activeRemoteDeviceIdRef.current && !hasActiveRemoteSessionContext) {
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
            const response = await fetchWithRetry(
              personalizationUrl,
              () => ({
                method: 'GET',
                headers: {
                  'Content-Type': 'application/json',
                  ...buildAuthHeaders({}),
                },
                credentials: 'include',
              }),
              {
                onRetry: async (_: number, res: Response | undefined) => {
                  if (res?.status === 401) {
                    await refreshAccessTokenSafely();
                  }
                },
                onAccountDeleted: handleAccountDeleted,
              }
            );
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
          fetchWithRetry(
            feedUrl,
            () => ({
              method: 'GET',
              headers: {
                'Content-Type': 'application/json',
                ...buildAuthHeaders({}),
              },
              credentials: 'include',
            }),
            {
              onRetry: async (_: number, res: Response | undefined) => {
                if (res?.status === 401) {
                  await refreshAccessTokenSafely();
                }
              },
              onAccountDeleted: handleAccountDeleted,
            }
          ),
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
        chatLandingLastResolvedFeedKeyRef.current = requestFeedKey;
        setChatLandingPersonalization(mergedPersonalization);
        setChatLandingFeedTaskItems(nextTaskItems);
        setChatLandingUseWorkspaceTaskRailOnly(nextUseWorkspaceTaskRailOnly);
      } catch (error) {
        console.warn('Failed to load chat landing feed', error);
        const reason = getRemoteSessionErrorReason(error);
        const needsKeyReset =
          (typeof reason === 'string' && remoteCredentialResetReasons.has(reason)) ||
          isEncryptionKeyMismatchError(error);
        if (needsKeyReset) {
          resetRemoteAccessCredentials(reason ?? 'remote_session_required');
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
      buildAuthHeaders,
      chatLandingFeedRequestIdRef,
      chatLandingLastResolvedFeedKeyRef,
      decryptResponseData,
      defaultWorkspaceId,
      fetchWithRetry,
      getRemoteSessionErrorReason,
      handleAccountDeleted,
      hasSession,
      hasActiveRemoteSessionContext,
      homePersonalizationSessionId,
      isEncryptionKeyMismatchError,
      parseRemoteJsonResponse,
      refreshAccessTokenSafely,
      remoteRuntimeClient,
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
