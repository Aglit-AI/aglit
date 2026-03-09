import { useCallback } from 'react';

export function useMobileHomeResources(props: any) {
  const {
    hasSession,
    chatLandingAglitRefreshing,
    executeTaskTool,
    fetchWithRetry,
    appendRemoteAccessDeviceId,
    buildAuthHeaders,
    decryptResponseData,
    handleAccountDeleted,
    refreshAccessTokenSafely,
    resetRemoteAccessCredentials,
    getRemoteSessionErrorReason,
    isEncryptionKeyMismatchError,
    remoteCredentialResetReasons,
    setTasks,
    setTasksLoading,
    setAvailableHomeReferences,
    setChatLandingAglitRefreshing,
    setHomeWidgets,
    setHomeWidgetsLoading,
    homeWidgetsRefreshInFlightRef,
    loadAgents,
    resolveAgentTarget,
    dedupeHomeReferences,
    normalizeExamplePhrasePrompt,
    toTrimmedString,
    activeRemoteDeviceIdRef,
    remoteAccessApiUrl,
    rootAgentId,
  } = props;

  const loadTasks = useCallback(async () => {
    if (!hasSession) {
      setTasks([]);
      return;
    }

    setTasksLoading(true);
    try {
      const result = await executeTaskTool({ action: 'list' }, 'UI: List mobile home tasks');
      const nextTasks = Array.isArray(result.tasks) ? result.tasks : [];
      setTasks(nextTasks);
    } catch (error) {
      console.warn('Failed to load tasks', error);
      const reason = getRemoteSessionErrorReason(error);
      const needsKeyReset =
        (typeof reason === 'string' && remoteCredentialResetReasons.has(reason)) ||
        isEncryptionKeyMismatchError(error);
      if (needsKeyReset) {
        resetRemoteAccessCredentials(reason ?? 'remote_session_required');
      }
      setTasks([]);
    } finally {
      setTasksLoading(false);
    }
  }, [
    executeTaskTool,
    getRemoteSessionErrorReason,
    hasSession,
    isEncryptionKeyMismatchError,
    remoteCredentialResetReasons,
    resetRemoteAccessCredentials,
    setTasks,
    setTasksLoading,
  ]);

  const loadHomeReferences = useCallback(async () => {
    if (!hasSession) {
      setAvailableHomeReferences([]);
      return;
    }

    try {
      const referencesUrl = appendRemoteAccessDeviceId(
        `${remoteAccessApiUrl}/system/package-resources/references`,
        activeRemoteDeviceIdRef.current
      );
      const response = await fetchWithRetry(
        referencesUrl,
        () => ({
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
            ...buildAuthHeaders({}),
          },
          credentials: 'include',
        }),
        {
          onRetry: async (_attempt: number, res: Response | undefined) => {
            if (res?.status === 401) {
              await refreshAccessTokenSafely();
            }
          },
          onAccountDeleted: handleAccountDeleted,
        }
      );
      if (!response.ok) {
        setAvailableHomeReferences([]);
        return;
      }

      const rawData = await response.json();
      const data = decryptResponseData(rawData);
      const normalized = (Array.isArray(data?.references) ? data.references : [])
        .map((reference: any) => {
          const id = toTrimmedString(reference?.id) || '';
          const slug = toTrimmedString(reference?.slug) || '';
          const scopeType =
            reference?.scopeType === 'company' ||
            reference?.scopeType === 'organization' ||
            reference?.scopeType === 'team'
              ? reference.scopeType
              : undefined;
          const scopeId = toTrimmedString(reference?.scopeId);
          const companyId =
            toTrimmedString(reference?.companyId) ||
            (scopeType === 'company' ? scopeId : undefined);
          const organizationId =
            toTrimmedString(reference?.organizationId) ||
            (scopeType === 'organization' ? scopeId : undefined);
          const teamId =
            toTrimmedString(reference?.teamId) || (scopeType === 'team' ? scopeId : undefined);
          const displayName = toTrimmedString(reference?.displayName);
          const companyName = toTrimmedString(reference?.companyName) || displayName;
          const organizationName = toTrimmedString(reference?.organizationName);
          const teamName = toTrimmedString(reference?.teamName);
          const companyLogoUrl = toTrimmedString(reference?.companyLogoUrl);
          const primaryAssistantAgentId = toTrimmedString(reference?.primaryAssistantAgentId);
          const primaryAssistantName = toTrimmedString(reference?.primaryAssistantName);
          const primaryAssistantShortDescription = toTrimmedString(
            reference?.primaryAssistantShortDescription
          );
          const primaryAssistantExamplePhrases = Array.isArray(
            reference?.primaryAssistantExamplePhrases
          )
            ? reference.primaryAssistantExamplePhrases
                .filter((phrase: unknown): phrase is string => typeof phrase === 'string')
                .map((phrase: string) => normalizeExamplePhrasePrompt(phrase))
                .filter(Boolean)
            : [];
          return {
            ...reference,
            id,
            slug,
            scopeType,
            scopeId,
            companyId,
            organizationId,
            teamId,
            displayName,
            companyName,
            organizationName,
            teamName,
            companyLogoUrl,
            primaryAssistantAgentId,
            primaryAssistantName,
            primaryAssistantShortDescription,
            primaryAssistantExamplePhrases,
          };
        })
        .filter((reference: any) => reference.id.length > 0 && reference.slug.length > 0)
        .sort((left: any, right: any) =>
          (left.displayName || left.slug || left.id).localeCompare(
            right.displayName || right.slug || right.id
          )
        );
      setAvailableHomeReferences(dedupeHomeReferences(normalized));
    } catch (error) {
      console.warn('Failed to load home references', error);
      const reason = getRemoteSessionErrorReason(error);
      const needsKeyReset =
        (typeof reason === 'string' && remoteCredentialResetReasons.has(reason)) ||
        isEncryptionKeyMismatchError(error);
      if (needsKeyReset) {
        resetRemoteAccessCredentials(reason ?? 'remote_session_required');
      }
      setAvailableHomeReferences([]);
    }
  }, [
    activeRemoteDeviceIdRef,
    appendRemoteAccessDeviceId,
    buildAuthHeaders,
    dedupeHomeReferences,
    decryptResponseData,
    fetchWithRetry,
    getRemoteSessionErrorReason,
    hasSession,
    isEncryptionKeyMismatchError,
    normalizeExamplePhrasePrompt,
    refreshAccessTokenSafely,
    remoteAccessApiUrl,
    remoteCredentialResetReasons,
    resetRemoteAccessCredentials,
    setAvailableHomeReferences,
    toTrimmedString,
  ]);

  const refreshChatLandingAglits = useCallback(async () => {
    if (!hasSession || chatLandingAglitRefreshing) {
      return;
    }

    setChatLandingAglitRefreshing(true);

    try {
      const requestBody = {};
      const syncUrl = appendRemoteAccessDeviceId(
        `${remoteAccessApiUrl}/system/package-resources/references/sync-server`,
        activeRemoteDeviceIdRef.current
      );
      const response = await fetchWithRetry(
        syncUrl,
        () => ({
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...buildAuthHeaders(requestBody),
          },
          credentials: 'include',
          body: JSON.stringify(requestBody),
        }),
        {
          onRetry: async (_attempt: number, res: Response | undefined) => {
            if (res?.status === 401) {
              await refreshAccessTokenSafely();
            }
          },
          onAccountDeleted: handleAccountDeleted,
        }
      );

      if (!response.ok) {
        const errorPayload = await response.json().catch(() => null);
        const error = new Error(
          errorPayload?.message ||
            errorPayload?.error ||
            `Reference sync failed (${response.status})`
        ) as Error & { status?: number; body?: unknown };
        error.status = response.status;
        error.body = errorPayload;
        throw error;
      }

      const rawData = await response.json().catch(() => null);
      const data = decryptResponseData(rawData) as { success?: boolean; error?: string };
      if (data?.success === false) {
        throw new Error(data.error || 'Failed to refresh workspaces.');
      }

      const [referencesResult, agentsResult] = await Promise.allSettled([
        loadHomeReferences(),
        loadAgents(),
      ]);

      if (referencesResult.status === 'rejected') {
        throw referencesResult.reason;
      }

      if (agentsResult.status === 'rejected') {
        console.warn(
          '[refreshChatLandingAglits] Failed to refresh agents after reference sync:',
          agentsResult.reason
        );
      }
    } catch (error) {
      console.warn('[refreshChatLandingAglits] Failed to refresh workspaces:', error);
      const reason = getRemoteSessionErrorReason(error);
      const needsKeyReset =
        (typeof reason === 'string' && remoteCredentialResetReasons.has(reason)) ||
        isEncryptionKeyMismatchError(error);
      if (needsKeyReset) {
        resetRemoteAccessCredentials(reason ?? 'remote_session_required');
      }

      void loadHomeReferences().catch((reloadError: unknown) => {
        console.warn(
          '[refreshChatLandingAglits] Failed to reload references after sync error:',
          reloadError
        );
      });
    } finally {
      setChatLandingAglitRefreshing(false);
    }
  }, [
    activeRemoteDeviceIdRef,
    appendRemoteAccessDeviceId,
    buildAuthHeaders,
    chatLandingAglitRefreshing,
    decryptResponseData,
    fetchWithRetry,
    getRemoteSessionErrorReason,
    hasSession,
    isEncryptionKeyMismatchError,
    loadAgents,
    loadHomeReferences,
    refreshAccessTokenSafely,
    remoteAccessApiUrl,
    remoteCredentialResetReasons,
    resetRemoteAccessCredentials,
    setChatLandingAglitRefreshing,
  ]);

  const loadHomeWidgets = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!hasSession) {
        setHomeWidgets([]);
        setHomeWidgetsLoading(false);
        return;
      }
      if (homeWidgetsRefreshInFlightRef.current) {
        return;
      }

      homeWidgetsRefreshInFlightRef.current = true;
      const silent = options?.silent === true;

      if (!silent) {
        setHomeWidgetsLoading(true);
      }
      try {
        const resolvedAgent = resolveAgentTarget(rootAgentId, activeRemoteDeviceIdRef.current);
        const widgetsUrl = appendRemoteAccessDeviceId(
          `${remoteAccessApiUrl}/system/package-resources/home-widgets?agentId=${encodeURIComponent(
            resolvedAgent.baseAgentId
          )}`,
          resolvedAgent.deviceId
        );
        const response = await fetchWithRetry(
          widgetsUrl,
          () => ({
            method: 'GET',
            headers: {
              'Content-Type': 'application/json',
              ...buildAuthHeaders({}),
            },
            credentials: 'include',
          }),
          {
            onRetry: async (_attempt: number, res: Response | undefined) => {
              if (res?.status === 401) {
                await refreshAccessTokenSafely();
              }
            },
            onAccountDeleted: handleAccountDeleted,
          }
        );

        if (!response.ok) {
          const errorPayload = await response.json().catch(() => null);
          const error = new Error(
            errorPayload?.message ||
              errorPayload?.error ||
              `Widget request failed (${response.status})`
          ) as Error & { status?: number; body?: unknown };
          error.status = response.status;
          error.body = errorPayload;
          throw error;
        }

        const rawData = await response.json();
        const data = decryptResponseData(rawData);
        const nextWidgets = Array.isArray(data?.widgets) ? data.widgets : [];
        if (__DEV__) {
          const primitiveCounts = nextWidgets.reduce((acc: Record<string, number>, widget: any) => {
            const primitive = typeof widget?.primitive === 'string' ? widget.primitive : 'unknown';
            acc[primitive] = (acc[primitive] ?? 0) + 1;
            return acc;
          }, {});
          console.log('[home-widgets] Loaded widgets', {
            count: nextWidgets.length,
            primitiveCounts,
          });
        }
        setHomeWidgets(nextWidgets);
      } catch (error) {
        console.warn('Failed to load home widgets', error);
        const reason = getRemoteSessionErrorReason(error);
        const needsKeyReset =
          (typeof reason === 'string' && remoteCredentialResetReasons.has(reason)) ||
          isEncryptionKeyMismatchError(error);
        if (needsKeyReset) {
          resetRemoteAccessCredentials(reason ?? 'remote_session_required');
        }
      } finally {
        if (!silent) {
          setHomeWidgetsLoading(false);
        }
        homeWidgetsRefreshInFlightRef.current = false;
      }
    },
    [
      activeRemoteDeviceIdRef,
      appendRemoteAccessDeviceId,
      buildAuthHeaders,
      decryptResponseData,
      fetchWithRetry,
      getRemoteSessionErrorReason,
      hasSession,
      homeWidgetsRefreshInFlightRef,
      isEncryptionKeyMismatchError,
      refreshAccessTokenSafely,
      remoteAccessApiUrl,
      remoteCredentialResetReasons,
      resetRemoteAccessCredentials,
      resolveAgentTarget,
      rootAgentId,
      setHomeWidgets,
      setHomeWidgetsLoading,
    ]
  );

  return {
    loadTasks,
    loadHomeReferences,
    refreshChatLandingAglits,
    loadHomeWidgets,
  };
}
