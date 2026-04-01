import { useCallback } from 'react';

import { buildHomePersonalizationScopeId } from '@aglit-ai/types';
import type { HomePersonalization } from '@aglit-ai/types';
import { normalizeHomePersonalizationSources } from '../components/home/homePersonalizationSourceDisplay';

type CachedChatLandingFeed = {
  personalization: HomePersonalization | null;
  taskItems: unknown[];
  useWorkspaceTaskRailOnly: boolean;
};

const chatLandingFeedCache = new Map<string, CachedChatLandingFeed>();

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
    chatLandingFeedRequestIdRef,
    selectedChatLandingAgentIdRef,
    selectedChatLandingAglitIdRef,
    chatLandingLastResolvedFeedKeyRef,
    setChatLandingPersonalization,
    setChatLandingFeedTaskItems,
    setChatLandingUseWorkspaceTaskRailOnly,
    resolveAgentTarget,
    activeRemoteDeviceIdRef,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl,
    fetchWithRetry,
    buildAuthHeaders,
    refreshAccessTokenSafely,
    handleAccountDeleted,
    decryptResponseData,
    homePersonalizationSessionId,
    defaultChatLandingAglitId,
    getRemoteSessionErrorReason,
    isEncryptionKeyMismatchError,
    remoteCredentialResetReasons,
    resetRemoteAccessCredentials,
  } = props;

  const logAuthContext = useCallback(
    () => ({
      hasPublicSessionIdHeader: Boolean(props.publicSessionIdRef?.current),
      hasRemoteSessionToken: Boolean(props.remoteSessionTokenRef?.current),
      hasSigningKey: Boolean(props.signingKeysRef?.current?.privateKeyBase64),
      authProvider: props.oauthProviderRef?.current ?? null,
    }),
    [props.oauthProviderRef, props.publicSessionIdRef, props.remoteSessionTokenRef, props.signingKeysRef]
  );

  const loadChatLandingFeed = useCallback(
    async (agentId?: string | null, workspaceId?: string | null) => {
      const normalizedAgentId = typeof agentId === 'string' ? agentId.trim() : '';
      const requestId = ++chatLandingFeedRequestIdRef.current;
      const normalizedReferenceId =
        typeof workspaceId === 'string' && workspaceId.trim().length > 0 ? workspaceId.trim() : '';
      const requestFeedKey = `${normalizedAgentId}::${normalizedReferenceId || defaultChatLandingAglitId}`;
      const applyCachedFeed = (): boolean => {
        const cachedFeed = chatLandingFeedCache.get(requestFeedKey);
        if (!cachedFeed) {
          return false;
        }
        console.log('[mobile chat landing] restoring cached feed', {
          agentId: normalizedAgentId,
          workspaceId: normalizedReferenceId || null,
          taskItemCount: cachedFeed.taskItems.length,
          hasPersonalization: cachedFeed.personalization !== null,
          useWorkspaceTaskRailOnly: cachedFeed.useWorkspaceTaskRailOnly,
        });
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

      try {
        const resolvedAgent = resolveAgentTarget(
          normalizedAgentId,
          activeRemoteDeviceIdRef.current
        );
        const fetchHomePersonalization = async (): Promise<any | null> => {
          const personalizationScopeId = buildHomePersonalizationScopeId(normalizedReferenceId);
          const personalizationQuery = new URLSearchParams();
          personalizationQuery.set('agentId', resolvedAgent.baseAgentId);
          if (normalizedReferenceId) {
            personalizationQuery.set('workspaceId', normalizedReferenceId);
          }
          const personalizationUrl = appendRemoteAccessDeviceId(
            `${remoteAccessApiUrl}/chats/home-personalization?${personalizationQuery.toString()}`,
            resolvedAgent.deviceId
          );
          try {
            console.log('[mobile chat landing] requesting home personalization', {
              agentId: resolvedAgent.baseAgentId,
              workspaceId: normalizedReferenceId || null,
              deviceId: resolvedAgent.deviceId ?? null,
              url: personalizationUrl,
              ...logAuthContext(),
            });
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
              console.warn('[mobile chat landing] home personalization response not ok', {
                agentId: resolvedAgent.baseAgentId,
                workspaceId: normalizedReferenceId || null,
                deviceId: resolvedAgent.deviceId ?? null,
                status: response.status,
                statusText: response.statusText,
              });
              throw new Error((await response.text().catch(() => '')).trim() || response.statusText);
            }

            const rawData = await response.json().catch(() => null);
            const data = decryptResponseData(rawData);
            console.log('[mobile chat landing] home personalization response summary', {
              agentId: resolvedAgent.baseAgentId,
              workspaceId: normalizedReferenceId || null,
              scopeId: data?.scopeId ?? personalizationScopeId,
              hasPersonalization: Boolean(data?.personalization),
              backgroundCount: data?.personalization?.backgrounds?.length ?? 0,
              musicCount: data?.personalization?.music?.length ?? 0,
            });
            return (
              parseHomePersonalizationPayload(data?.personalization) ??
              parseHomePersonalizationPayload(data) ??
              null
            );
          } catch (error) {
            console.warn('[mobile chat landing] failed to load personalization asset', {
              scopeId: personalizationScopeId,
              error: error instanceof Error ? error.message : String(error),
            });
            return null;
          }
        };

        const query = new URLSearchParams();
        query.set('agentId', resolvedAgent.baseAgentId);
        if (normalizedReferenceId) {
          query.set('workspaceId', normalizedReferenceId);
        }
        const feedUrl = appendRemoteAccessDeviceId(
          `${remoteAccessApiUrl}/chats/rail-feed?${query.toString()}`,
          resolvedAgent.deviceId
        );
        console.log('[mobile chat landing] requesting rail feed', {
          agentId: resolvedAgent.baseAgentId,
          workspaceId: normalizedReferenceId || null,
          deviceId: resolvedAgent.deviceId ?? null,
          url: feedUrl,
          ...logAuthContext(),
        });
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
          console.warn('[mobile chat landing] rail feed response not ok', {
            agentId: resolvedAgent.baseAgentId,
            workspaceId: normalizedReferenceId || null,
            deviceId: resolvedAgent.deviceId ?? null,
            status: response.status,
            statusText: response.statusText,
          });
          if (applyCachedFeed()) {
            return;
          }
          if (normalizedReferenceId.length > 0) {
            console.warn(
              '[mobile chat landing] preserving current workspace feed state after transient rail feed miss',
              {
                agentId: resolvedAgent.baseAgentId,
                workspaceId: normalizedReferenceId,
              }
            );
            return;
          }
          if (chatLandingLastResolvedFeedKeyRef.current !== requestFeedKey) {
            setChatLandingPersonalization(null);
            setChatLandingFeedTaskItems([]);
            setChatLandingUseWorkspaceTaskRailOnly(false);
          }
          return;
        }

        const rawData = await response.json();
        const data = decryptResponseData(rawData);
        const mergedPrimaryPersonalization = mergeHomePersonalizations(
          data?.personalization ?? null,
          primaryPersonalization
        );
        const mergedPersonalization = mergedPrimaryPersonalization;
        const isStaleRequest =
          chatLandingFeedRequestIdRef.current !== requestId ||
          selectedChatLandingAgentIdRef.current !== normalizedAgentId ||
          selectedChatLandingAglitIdRef.current !==
            (normalizedReferenceId.length > 0 ? normalizedReferenceId : defaultChatLandingAglitId);
        if (isStaleRequest) {
          return;
        }

        console.log('[mobile chat landing] feed load summary', {
          agentId: resolvedAgent.baseAgentId,
          workspaceId: normalizedReferenceId || null,
          taskItemCount: Array.isArray(data?.taskItems) ? data.taskItems.length : 0,
          useWorkspaceTaskRailOnly:
            data?.useWorkspaceTaskRailOnly === true || normalizedReferenceId.length > 0,
          railBackgroundCount: data?.personalization?.backgrounds?.length ?? 0,
          toolBackgroundCount: primaryPersonalization?.backgrounds?.length ?? 0,
          myraBackgroundCount: 0,
          mergedBackgroundCount: mergedPersonalization?.backgrounds?.length ?? 0,
          railMusicCount: data?.personalization?.music?.length ?? 0,
          toolMusicCount: primaryPersonalization?.music?.length ?? 0,
          myraMusicCount: 0,
          mergedMusicCount: mergedPersonalization?.music?.length ?? 0,
        });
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
          console.warn(
            '[mobile chat landing] preserving current workspace feed state after transient feed failure',
            {
              agentId: normalizedAgentId,
              workspaceId: normalizedReferenceId,
            }
          );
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
      appendRemoteAccessDeviceId,
      buildAuthHeaders,
      chatLandingFeedRequestIdRef,
      chatLandingLastResolvedFeedKeyRef,
      decryptResponseData,
      defaultChatLandingAglitId,
      fetchWithRetry,
      getRemoteSessionErrorReason,
      handleAccountDeleted,
      hasSession,
      homePersonalizationSessionId,
      isEncryptionKeyMismatchError,
      refreshAccessTokenSafely,
      remoteAccessApiUrl,
      remoteCredentialResetReasons,
      resetRemoteAccessCredentials,
      resolveAgentTarget,
      logAuthContext,
      selectedChatLandingAgentIdRef,
      selectedChatLandingAglitIdRef,
      setChatLandingFeedTaskItems,
      setChatLandingPersonalization,
      setChatLandingUseWorkspaceTaskRailOnly,
    ]
  );

  return { loadChatLandingFeed };
}
