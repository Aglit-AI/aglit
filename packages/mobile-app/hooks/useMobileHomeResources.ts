import { useCallback } from 'react';
import * as SecureStore from 'expo-secure-store';
import { useChatLandingPickerStateStore } from '../stores/chat-landing-picker-state-store';
import { DEFAULT_CHAT_LANDING_AGLIT_ID } from '../config/mobileAppConstants';

const LAST_KNOWN_HOME_REFERENCES_STORAGE_KEY = 'aglit_last_known_home_references';

const toTrimmedString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const normalizeExamplePhrasePrompt = (value: string): string => {
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed) {
    return '';
  }
  const withoutQuestion = trimmed.replace(/\?+$/g, '').trim();
  const rewrites: Array<[RegExp, string]> = [
    [/^ask me to\s+/i, ''],
    [/^ask me\s+/i, ''],
    [/^help me\s+/i, ''],
    [/^can you\s+/i, ''],
    [/^could you\s+/i, ''],
    [/^would you\s+/i, ''],
    [/^please\s+/i, ''],
  ];

  let normalized = withoutQuestion;
  for (const [pattern, replacement] of rewrites) {
    normalized = normalized.replace(pattern, replacement).trim();
  }
  if (!normalized) {
    return '';
  }
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
};

const readReferenceString = (reference: Record<string, unknown>, key: string): string =>
  toTrimmedString(reference[key]) ?? '';

const buildScopeIdentity = (reference: Record<string, unknown>): string | null => {
  const slug = readReferenceString(reference, 'slug').toLowerCase();
  const companyId = readReferenceString(reference, 'companyId').toLowerCase();
  const organizationId = readReferenceString(reference, 'organizationId').toLowerCase();
  const teamId = readReferenceString(reference, 'teamId').toLowerCase();

  if (!slug && !companyId && !organizationId && !teamId) {
    return null;
  }

  return `slug=${slug}|company=${companyId}|organization=${organizationId}|team=${teamId}`;
};

const shouldPreferHomeReference = (
  candidate: Record<string, unknown>,
  current: Record<string, unknown>
): boolean => {
  const candidateHasPrimaryAssistant =
    readReferenceString(candidate, 'primaryAssistantAgentId').length > 0;
  const currentHasPrimaryAssistant =
    readReferenceString(current, 'primaryAssistantAgentId').length > 0;
  if (candidateHasPrimaryAssistant !== currentHasPrimaryAssistant) {
    return candidateHasPrimaryAssistant;
  }

  const candidateSpecificity =
    Number(
      Boolean(
        readReferenceString(candidate, 'teamId') || readReferenceString(candidate, 'teamName')
      )
    ) *
      4 +
    Number(
      Boolean(
        readReferenceString(candidate, 'organizationId') ||
        readReferenceString(candidate, 'organizationName')
      )
    ) *
      2 +
    Number(
      Boolean(
        readReferenceString(candidate, 'companyId') || readReferenceString(candidate, 'companyName')
      )
    );
  const currentSpecificity =
    Number(
      Boolean(readReferenceString(current, 'teamId') || readReferenceString(current, 'teamName'))
    ) *
      4 +
    Number(
      Boolean(
        readReferenceString(current, 'organizationId') ||
        readReferenceString(current, 'organizationName')
      )
    ) *
      2 +
    Number(
      Boolean(
        readReferenceString(current, 'companyId') || readReferenceString(current, 'companyName')
      )
    );

  if (candidateSpecificity !== currentSpecificity) {
    return candidateSpecificity > currentSpecificity;
  }

  return readReferenceString(candidate, 'id').localeCompare(readReferenceString(current, 'id')) > 0;
};

const dedupeHomeReferences = (
  references: Array<Record<string, unknown>>
): Array<Record<string, unknown>> => {
  const deduped = new Map<string, Record<string, unknown>>();

  for (const reference of references) {
    const scopeIdentity = buildScopeIdentity(reference) || readReferenceString(reference, 'id');
    if (!scopeIdentity) {
      continue;
    }
    const existing = deduped.get(scopeIdentity);
    if (!existing || shouldPreferHomeReference(reference, existing)) {
      deduped.set(scopeIdentity, reference);
    }
  }

  return Array.from(deduped.values());
};

export function useMobileHomeResources(props: any) {
  const {
    hasSession,
    executeTaskTool,
    selectedChatLandingAglitIdRef,
    selectedChatLandingAglitId,
    preferredChatLandingAglitId,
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
    setHomeWidgets,
    setHomeWidgetsLoading,
    setAgentsError,
    setChatsError,
    homeWidgetsRefreshInFlightRef,
    loadAgents,
    resolveAgentTarget,
    activeRemoteDeviceIdRef,
    remoteAccessApiUrl,
    rootAgentId,
    desktopUnreachable,
  } = props;
  const chatLandingAglitRefreshing = useChatLandingPickerStateStore(
    state => state.chatLandingAglitRefreshing
  );
  const setChatLandingAglitRefreshing = useChatLandingPickerStateStore(
    state => state.setChatLandingAglitRefreshing
  );

  const clearDesktopUnreachableIfHealthy = useCallback(() => {
    if (typeof setAgentsError === 'function') {
      setAgentsError((current: string | null) => (current === desktopUnreachable ? null : current));
    }
    if (typeof setChatsError === 'function') {
      setChatsError((current: string | null) => (current === desktopUnreachable ? null : current));
    }
  }, [desktopUnreachable, setAgentsError, setChatsError]);

  const appendRootAgentId = useCallback(
    (url: string): string => {
      const trimmedRootAgentId = typeof rootAgentId === 'string' ? rootAgentId.trim() : '';
      if (!trimmedRootAgentId) {
        return url;
      }
      try {
        const nextUrl = new URL(url);
        if (!nextUrl.searchParams.get('agentId')) {
          nextUrl.searchParams.set('agentId', trimmedRootAgentId);
        }
        return nextUrl.toString();
      } catch {
        const separator = url.includes('?') ? '&' : '?';
        return `${url}${separator}agentId=${encodeURIComponent(trimmedRootAgentId)}`;
      }
    },
    [rootAgentId]
  );

  const loadTasks = useCallback(async () => {
    if (!hasSession) {
      setTasks([]);
      return;
    }

    setTasksLoading(true);
    try {
      const workspaceCandidates = [
        typeof selectedChatLandingAglitIdRef?.current === 'string'
          ? selectedChatLandingAglitIdRef.current
          : null,
        typeof selectedChatLandingAglitId === 'string' ? selectedChatLandingAglitId : null,
        typeof preferredChatLandingAglitId === 'string' ? preferredChatLandingAglitId : null,
      ];
      const selectedWorkspaceId =
        workspaceCandidates
          .map(value => (typeof value === 'string' ? value.trim() : ''))
          .find(value => value.length > 0 && value !== DEFAULT_CHAT_LANDING_AGLIT_ID) ?? null;
      const result = await executeTaskTool(
        {
          action: 'list',
          ...(selectedWorkspaceId ? { workspaceId: selectedWorkspaceId } : {}),
        },
        'UI: List mobile home tasks'
      );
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
    preferredChatLandingAglitId,
    selectedChatLandingAglitId,
    selectedChatLandingAglitIdRef,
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
        appendRootAgentId(`${remoteAccessApiUrl}/system/package-resources/references`),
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
      if (response.status === 304) {
        console.log('[home-references] Preserving cached references after 304', {
          deviceId: activeRemoteDeviceIdRef.current || null,
          rootAgentId,
        });
        clearDesktopUnreachableIfHealthy();
        return;
      }
      if (!response.ok) {
        console.warn('[home-references] Failed to load references', {
          status: response.status,
          statusText: response.statusText,
          deviceId: activeRemoteDeviceIdRef.current || null,
          rootAgentId,
        });
        try {
          const stored = await SecureStore.getItemAsync(LAST_KNOWN_HOME_REFERENCES_STORAGE_KEY);
          if (stored) {
            const parsed = JSON.parse(stored);
            if (Array.isArray(parsed)) {
              setAvailableHomeReferences(parsed);
            }
          }
        } catch {
          // Ignore stale cache parse errors and leave current references intact.
        }
        return;
      }

      const rawData = await response.json();
      const data = decryptResponseData(rawData);
      const normalized = (Array.isArray(data?.references) ? data.references : [])
        .map((reference: any) => {
          const metadata =
            reference?.metadata && typeof reference.metadata === 'object' ? reference.metadata : {};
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
          const companyName =
            toTrimmedString(reference?.companyName) ||
            toTrimmedString(metadata.companyName) ||
            displayName;
          const organizationName =
            toTrimmedString(reference?.organizationName) ||
            toTrimmedString(metadata.organizationName);
          const teamName =
            toTrimmedString(reference?.teamName) || toTrimmedString(metadata.teamName);
          const companyLogoUrl =
            toTrimmedString(reference?.companyLogoUrl) || toTrimmedString(metadata.companyLogoUrl);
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
      console.log('[home-references] Loaded references', {
        count: normalized.length,
        deviceId: activeRemoteDeviceIdRef.current || null,
        rootAgentId,
        workspaceIds: normalized.map((reference: any) => reference.id),
      });
      clearDesktopUnreachableIfHealthy();
      const deduped = dedupeHomeReferences(normalized);
      setAvailableHomeReferences(deduped);
      void SecureStore.setItemAsync(
        LAST_KNOWN_HOME_REFERENCES_STORAGE_KEY,
        JSON.stringify(deduped)
      ).catch(() => {});
    } catch (error) {
      console.warn('Failed to load home references', error);
      const reason = getRemoteSessionErrorReason(error);
      const needsKeyReset =
        (typeof reason === 'string' && remoteCredentialResetReasons.has(reason)) ||
        isEncryptionKeyMismatchError(error);
      if (needsKeyReset) {
        resetRemoteAccessCredentials(reason ?? 'remote_session_required');
      }
      try {
        const stored = await SecureStore.getItemAsync(LAST_KNOWN_HOME_REFERENCES_STORAGE_KEY);
        if (stored) {
          const parsed = JSON.parse(stored);
          if (Array.isArray(parsed)) {
            setAvailableHomeReferences(parsed);
          }
        }
      } catch {
        // Ignore stale cache parse errors and leave current references intact.
      }
    }
  }, [
    activeRemoteDeviceIdRef,
    appendRootAgentId,
    appendRemoteAccessDeviceId,
    buildAuthHeaders,
    dedupeHomeReferences,
    decryptResponseData,
    clearDesktopUnreachableIfHealthy,
    fetchWithRetry,
    getRemoteSessionErrorReason,
    hasSession,
    isEncryptionKeyMismatchError,
    refreshAccessTokenSafely,
    remoteAccessApiUrl,
    remoteCredentialResetReasons,
    resetRemoteAccessCredentials,
    setAvailableHomeReferences,
    setAgentsError,
    setChatsError,
    rootAgentId,
  ]);

  const refreshChatLandingAglits = useCallback(async () => {
    if (!hasSession || chatLandingAglitRefreshing) {
      return;
    }

    setChatLandingAglitRefreshing(true);

    try {
      const requestBody = {};
      const syncUrl = appendRemoteAccessDeviceId(
        appendRootAgentId(`${remoteAccessApiUrl}/system/package-resources/references/sync-server`),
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
    appendRootAgentId,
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
        clearDesktopUnreachableIfHealthy();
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
      clearDesktopUnreachableIfHealthy,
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
