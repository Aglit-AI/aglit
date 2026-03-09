import { useCallback } from 'react';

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
    executeFileTool,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl,
    fetchWithRetry,
    buildAuthHeaders,
    refreshAccessTokenSafely,
    handleAccountDeleted,
    decryptResponseData,
    mergeHomePersonalizations,
    parseHomePersonalizationPayload,
    parseHomePersonalizationText,
    mobileMyraPersonalizationAgentId,
    homePersonalizationSessionId,
    defaultChatLandingAglitId,
    getRemoteSessionErrorReason,
    isEncryptionKeyMismatchError,
    remoteCredentialResetReasons,
    resetRemoteAccessCredentials,
  } = props;

  const loadChatLandingFeed = useCallback(
    async (agentId?: string | null, referenceId?: string | null) => {
      const normalizedAgentId = typeof agentId === 'string' ? agentId.trim() : '';
      const requestId = ++chatLandingFeedRequestIdRef.current;
      const normalizedReferenceId =
        typeof referenceId === 'string' && referenceId.trim().length > 0 ? referenceId.trim() : '';
      const requestFeedKey = `${normalizedAgentId}::${normalizedReferenceId || defaultChatLandingAglitId}`;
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
        const fetchHomePersonalization = async (targetAgentId: string): Promise<any | null> => {
          const normalizedTargetAgentId = targetAgentId.trim();
          if (!normalizedTargetAgentId) {
            return null;
          }
          const filePath = `/session-assets/${encodeURIComponent(
            normalizedTargetAgentId
          )}/${encodeURIComponent(homePersonalizationSessionId)}/home-personalization.json`;
          try {
            const result = await executeFileTool(
              {
                action: 'view',
                file_path: filePath,
              },
              `UI: Load mobile chat landing personalization for ${normalizedTargetAgentId}`
            );
            const contentArray = Array.isArray(result.content)
              ? (result.content as Array<Record<string, unknown>>)
              : [];
            const firstText = contentArray.find(
              item => item?.type === 'text' && typeof item.text === 'string'
            ) as { text?: string } | undefined;
            if (!firstText?.text) {
              return null;
            }
            return (
              parseHomePersonalizationPayload(result) ??
              parseHomePersonalizationText(firstText.text)
            );
          } catch (error) {
            console.warn('[mobile chat landing] failed to load personalization via p1_file', {
              agentId: normalizedTargetAgentId,
              error: error instanceof Error ? error.message : String(error),
            });
            return null;
          }
        };

        const query = new URLSearchParams();
        query.set('agentId', resolvedAgent.baseAgentId);
        if (normalizedReferenceId) {
          query.set('referenceId', normalizedReferenceId);
        }
        const feedUrl = appendRemoteAccessDeviceId(
          `${remoteAccessApiUrl}/chats/rail-feed?${query.toString()}`,
          resolvedAgent.deviceId
        );
        const [response, primaryPersonalization, myraPersonalization] = await Promise.all([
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
          fetchHomePersonalization(resolvedAgent.baseAgentId),
          resolvedAgent.baseAgentId === mobileMyraPersonalizationAgentId
            ? Promise.resolve(null)
            : fetchHomePersonalization(mobileMyraPersonalizationAgentId),
        ]);

        if (!response.ok) {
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
        const mergedPersonalization = mergeHomePersonalizations(
          mergedPrimaryPersonalization,
          myraPersonalization
        );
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
          referenceId: normalizedReferenceId || null,
          railBackgroundCount: data?.personalization?.backgrounds?.length ?? 0,
          toolBackgroundCount: primaryPersonalization?.backgrounds?.length ?? 0,
          myraBackgroundCount: myraPersonalization?.backgrounds?.length ?? 0,
          mergedBackgroundCount: mergedPersonalization?.backgrounds?.length ?? 0,
          railMusicCount: data?.personalization?.music?.length ?? 0,
          toolMusicCount: primaryPersonalization?.music?.length ?? 0,
          myraMusicCount: myraPersonalization?.music?.length ?? 0,
          mergedMusicCount: mergedPersonalization?.music?.length ?? 0,
        });
        chatLandingLastResolvedFeedKeyRef.current = requestFeedKey;
        setChatLandingPersonalization(mergedPersonalization);
        setChatLandingFeedTaskItems(Array.isArray(data?.taskItems) ? data.taskItems : []);
        setChatLandingUseWorkspaceTaskRailOnly(
          data?.useWorkspaceTaskRailOnly === true || normalizedReferenceId.length > 0
        );
      } catch (error) {
        console.warn('Failed to load chat landing feed', error);
        const reason = getRemoteSessionErrorReason(error);
        const needsKeyReset =
          (typeof reason === 'string' && remoteCredentialResetReasons.has(reason)) ||
          isEncryptionKeyMismatchError(error);
        if (needsKeyReset) {
          resetRemoteAccessCredentials(reason ?? 'remote_session_required');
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
      executeFileTool,
      fetchWithRetry,
      getRemoteSessionErrorReason,
      handleAccountDeleted,
      hasSession,
      homePersonalizationSessionId,
      isEncryptionKeyMismatchError,
      mergeHomePersonalizations,
      mobileMyraPersonalizationAgentId,
      parseHomePersonalizationPayload,
      parseHomePersonalizationText,
      refreshAccessTokenSafely,
      remoteAccessApiUrl,
      remoteCredentialResetReasons,
      resetRemoteAccessCredentials,
      resolveAgentTarget,
      selectedChatLandingAgentIdRef,
      selectedChatLandingAglitIdRef,
      setChatLandingFeedTaskItems,
      setChatLandingPersonalization,
      setChatLandingUseWorkspaceTaskRailOnly,
    ]
  );

  return { loadChatLandingFeed };
}
