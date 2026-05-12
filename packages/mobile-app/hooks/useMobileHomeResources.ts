import { useCallback, useEffect, useMemo } from 'react';
import * as SecureStore from 'expo-secure-store';
import { createRuntimeApiClient, RuntimeApiEndpoint } from '@aglit-ai/types';
import { createMobileRemoteRuntimeRequester } from '../lib/mobileRemoteRuntimeRequest';
import { useAnywhereAccessStore } from '../stores/anywhere-access-store';
import { useChatLandingPickerStateStore } from '../stores/chat-landing-picker-state-store';
import { DEFAULT_CHAT_LANDING_AGLIT_ID } from '../config/mobileAppConstants';
import { useMobileRemoteSelectionStore } from '../stores/mobile-remote-selection-store';

const LAST_KNOWN_HOME_REFERENCES_STORAGE_KEY = 'aglit_last_known_home_references';

type RemotePackageReferencesResponse = {
  effectiveReferences?: Array<Record<string, unknown>>;
  references?: Array<Record<string, unknown>>;
};

const isExpectedHomeWidgetBootstrapError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return (
    message.includes('We couldn’t reach the remote tunnel for this agent') ||
    message.includes("We couldn't reach the remote tunnel for this agent") ||
    message.includes('may still be starting up')
  );
};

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
    remoteAuthBootstrapReady,
    hasActiveRemoteSessionContext,
    executeTaskTool,
    parseRemoteJsonResponse,
    prepareRemoteSessionRequest,
    refreshAccessTokenSafely,
    repairRemoteSessionAuth,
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
    remoteDevicesCount,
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
  const selectedRemoteWorkspaceId = useMobileRemoteSelectionStore(
    state => state.selectedWorkspaceId
  );
  const showAnywhereAccessDialog = useAnywhereAccessStore(state => state.showAnywhereAccessDialog);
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
  const clearDesktopUnreachableIfHealthy = useCallback(() => {
    if (typeof setAgentsError === 'function') {
      setAgentsError((current: string | null) => (current === desktopUnreachable ? null : current));
    }
    if (typeof setChatsError === 'function') {
      setChatsError((current: string | null) => (current === desktopUnreachable ? null : current));
    }
  }, [desktopUnreachable, setAgentsError, setChatsError]);

  useEffect(() => {
    if (!hasSession) {
      return;
    }
    if (remoteDevicesCount > 0) {
      clearDesktopUnreachableIfHealthy();
    }
  }, [clearDesktopUnreachableIfHealthy, hasSession, remoteDevicesCount]);

  const loadTasks = useCallback(async () => {
    if (!hasSession || !remoteAuthBootstrapReady) {
      if (__DEV__) {
        console.log('[mobile tasks] loadTasks:skip:not-ready', {
          hasSession,
          remoteAuthBootstrapReady,
        });
      }
      setTasks([]);
      setTasksLoading(false);
      return;
    }
    if (showAnywhereAccessDialog) {
      if (__DEV__) {
        console.log('[mobile tasks] loadTasks:skip:anywhere-access-dialog');
      }
      return;
    }
    setTasksLoading(true);
    try {
      const resolvedWorkspaceId =
        typeof selectedRemoteWorkspaceId === 'string' &&
        selectedRemoteWorkspaceId.trim().length > 0 &&
        selectedRemoteWorkspaceId.trim() !== DEFAULT_CHAT_LANDING_AGLIT_ID
          ? selectedRemoteWorkspaceId.trim()
          : null;
      if (__DEV__) {
        console.log('[mobile tasks] loadTasks:start', {
          selectedRemoteWorkspaceId,
          resolvedWorkspaceId,
          hasActiveRemoteSessionContext,
          activeRemoteDeviceId: activeRemoteDeviceIdRef.current,
        });
      }
      const result = await executeTaskTool(
        {
          action: 'list',
        },
        'UI: List mobile home tasks'
      );
      const nextTasks = Array.isArray(result.tasks) ? result.tasks : [];
      if (__DEV__) {
        console.log('[mobile tasks] loadTasks:result', {
          resolvedWorkspaceId,
          count: nextTasks.length,
          sample: nextTasks.slice(0, 10).map((task: any) => ({
            id: task?.id ?? null,
            name: task?.name ?? null,
            agentId: task?.agentId ?? null,
            managedSource: task?.managedSource ?? null,
            source: task?.source ?? null,
          })),
        });
      }
      setTasks(nextTasks);
    } catch (error) {
      console.warn('Failed to load tasks', error);
      if (__DEV__) {
        console.log('[mobile tasks] loadTasks:error', {
          message: error instanceof Error ? error.message : String(error),
        });
      }
      const reason = getRemoteSessionErrorReason(error);
      const needsKeyReset =
        (typeof reason === 'string' && remoteCredentialResetReasons.has(reason)) ||
        isEncryptionKeyMismatchError(error);
      if (needsKeyReset) {
        resetRemoteAccessCredentials?.(reason ?? 'remote_session_required');
      }
      setTasks([]);
    } finally {
      setTasksLoading(false);
    }
  }, [
    executeTaskTool,
    getRemoteSessionErrorReason,
    hasSession,
    remoteAuthBootstrapReady,
    hasActiveRemoteSessionContext,
    isEncryptionKeyMismatchError,
    remoteCredentialResetReasons,
    resetRemoteAccessCredentials,
    selectedRemoteWorkspaceId,
    setTasks,
    setTasksLoading,
    showAnywhereAccessDialog,
  ]);

  const loadHomeReferences = useCallback(async () => {
    if (!hasSession || !remoteAuthBootstrapReady) {
      setAvailableHomeReferences([]);
      return;
    }
    if (showAnywhereAccessDialog) {
      return;
    }

    try {
      const referencesUrl = remoteRuntimeClient.url(
        RuntimeApiEndpoint.LIST_WORKSPACE_PACKAGE_REFERENCES,
        {},
        {
          query: activeRemoteDeviceIdRef.current
            ? { deviceId: activeRemoteDeviceIdRef.current }
            : undefined,
        }
      );
      const response = await remoteRequester.request(referencesUrl, {
        method: 'GET',
        extraHeaders: {
          'Cache-Control': 'no-cache',
        },
      });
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

      const data = (await parseRemoteJsonResponse(
        response
      )) as RemotePackageReferencesResponse | null;
      const resolvedReferences = Array.isArray(data?.effectiveReferences)
        ? data.effectiveReferences
        : data && 'references' in data && Array.isArray(data.references)
          ? data.references
          : [];
      const normalized = resolvedReferences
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
        resetRemoteAccessCredentials?.(reason ?? 'remote_session_required');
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
    clearDesktopUnreachableIfHealthy,
    getRemoteSessionErrorReason,
    hasSession,
    remoteAuthBootstrapReady,
    hasActiveRemoteSessionContext,
    isEncryptionKeyMismatchError,
    parseRemoteJsonResponse,
    remoteRequester,
    remoteRuntimeClient,
    remoteCredentialResetReasons,
    resetRemoteAccessCredentials,
    setAvailableHomeReferences,
    showAnywhereAccessDialog,
    rootAgentId,
  ]);

  const refreshChatLandingAglits = useCallback(async () => {
    if (!hasSession || !remoteAuthBootstrapReady || chatLandingAglitRefreshing) {
      return;
    }

    setChatLandingAglitRefreshing(true);

    try {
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
        resetRemoteAccessCredentials?.(reason ?? 'remote_session_required');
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
    chatLandingAglitRefreshing,
    getRemoteSessionErrorReason,
    hasSession,
    remoteAuthBootstrapReady,
    isEncryptionKeyMismatchError,
    loadAgents,
    loadHomeReferences,
    remoteCredentialResetReasons,
    resetRemoteAccessCredentials,
    setChatLandingAglitRefreshing,
  ]);

  const loadHomeWidgets = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!hasSession || !remoteAuthBootstrapReady) {
        setHomeWidgets([]);
        setHomeWidgetsLoading(false);
        return;
      }
      if (showAnywhereAccessDialog) {
        return;
      }
      const silent = options?.silent === true;
      if (activeRemoteDeviceIdRef.current && !hasActiveRemoteSessionContext) {
        if (!silent) {
          setHomeWidgetsLoading(false);
        }
        return;
      }
      if (homeWidgetsRefreshInFlightRef.current) {
        return;
      }

      homeWidgetsRefreshInFlightRef.current = true;

      if (!silent) {
        setHomeWidgetsLoading(true);
      }
      try {
        const resolvedAgent = resolveAgentTarget(rootAgentId, activeRemoteDeviceIdRef.current);
        const widgetsUrl = remoteRuntimeClient.url(
          RuntimeApiEndpoint.LIST_WORKSPACE_HOME_WIDGETS,
          {},
          {
            query: {
              agentId: resolvedAgent.baseAgentId,
              ...(resolvedAgent.deviceId ? { deviceId: resolvedAgent.deviceId } : {}),
            },
          }
        );
        const response = await remoteRequester.request(widgetsUrl, {
          method: 'GET',
          extraHeaders: {
            'Cache-Control': 'no-cache',
          },
        });

        if (!response.ok) {
          const errorPayload = (await parseRemoteJsonResponse(response.clone()).catch(
            () => null
          )) as Record<string, unknown> | null;
          const error = new Error(
            (typeof errorPayload?.message === 'string' ? errorPayload.message : null) ||
              (typeof errorPayload?.error === 'string' ? errorPayload.error : null) ||
              `Widget request failed (${response.status})`
          ) as Error & { status?: number; body?: unknown };
          error.status = response.status;
          error.body = errorPayload;
          throw error;
        }

        const data = await parseRemoteJsonResponse(response);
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
        if (__DEV__ && !isExpectedHomeWidgetBootstrapError(error)) {
          console.warn('Failed to load home widgets', error);
        }
        const reason = getRemoteSessionErrorReason(error);
        const needsKeyReset =
          (typeof reason === 'string' && remoteCredentialResetReasons.has(reason)) ||
          isEncryptionKeyMismatchError(error);
        if (needsKeyReset) {
          resetRemoteAccessCredentials?.(reason ?? 'remote_session_required');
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
      parseRemoteJsonResponse,
      clearDesktopUnreachableIfHealthy,
      getRemoteSessionErrorReason,
      hasSession,
      remoteAuthBootstrapReady,
      hasActiveRemoteSessionContext,
      homeWidgetsRefreshInFlightRef,
      isEncryptionKeyMismatchError,
      remoteRequester,
      remoteRuntimeClient,
      remoteCredentialResetReasons,
      resetRemoteAccessCredentials,
      resolveAgentTarget,
      rootAgentId,
      setHomeWidgets,
      setHomeWidgetsLoading,
      showAnywhereAccessDialog,
    ]
  );

  return {
    loadTasks,
    loadHomeReferences,
    refreshChatLandingAglits,
    loadHomeWidgets,
  };
}
