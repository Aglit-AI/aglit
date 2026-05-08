import type { MutableRefObject } from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert } from 'react-native';
import { createRuntimeApiClient, RuntimeApiEndpoint } from '@aglit-ai/types';

import type { TypedTFunction } from '../i18n';
import { useMobileAccountSettingsDrawerStore } from '../stores/mobile-account-settings-drawer-store';
import { useMobileActiveSessionsStore } from '../stores/mobile-active-sessions-store';
import { useApprovalsDialogStateStore } from '../stores/approvals-dialog-state-store';
import { useStopAllDialogStateStore } from '../stores/stop-all-dialog-state-store';

type AnalyticsValue = string | number | boolean | null | undefined;

type FetchRetryOptions = {
  onRetry?: (
    attempt: number,
    response?: Response | null | undefined,
    error?: unknown
  ) => Promise<void> | void;
};

type FetchInit = Parameters<typeof fetch>[1];
type FetchInitFactory = (() => FetchInit) | FetchInit;
type FetchWithRetry = (
  input: Parameters<typeof fetch>[0],
  init?: FetchInitFactory,
  options?: FetchRetryOptions
) => Promise<Response>;

type BuildSignedRequest = (
  method: 'POST' | 'PUT' | 'DELETE' | 'PATCH',
  body: unknown,
  options?: { encrypt?: boolean }
) => {
  headers: Record<string, string>;
  body: string;
};

type UseMobileActiveSessionControlsProps = {
  logAppEvent: (eventName: string, params?: Record<string, AnalyticsValue>) => void;
  appendRemoteAccessDeviceId: (url: string, deviceIdOverride?: string | null) => string;
  remoteAccessApiUrl: string;
  buildAuthHeaders: () => Record<string, string>;
  loadChats: (
    limit?: number,
    options?: {
      incremental?: boolean;
      reset?: boolean;
    }
  ) => Promise<void>;
  chatFetchLimit: number;
  hasSession: boolean;
  accessTokenRef: MutableRefObject<string | null>;
  refreshAccessTokenSafely: () => Promise<void>;
  fetchWithRetry: FetchWithRetry;
  buildSignedRequest: BuildSignedRequest;
  t: TypedTFunction;
};

export function useMobileActiveSessionControls(props: UseMobileActiveSessionControlsProps) {
  const {
    logAppEvent,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl,
    buildAuthHeaders,
    loadChats,
    chatFetchLimit,
    hasSession,
    accessTokenRef,
    refreshAccessTokenSafely,
    fetchWithRetry,
    buildSignedRequest,
    t,
  } = props;
  const activeSessions = useMobileActiveSessionsStore(state => state.activeSessions);
  const setShowStopAllConfirm = useStopAllDialogStateStore(state => state.setShowStopAllConfirm);
  const setIsStoppingAll = useStopAllDialogStateStore(state => state.setIsStoppingAll);
  const setConfirmStopAll = useStopAllDialogStateStore(state => state.setConfirmStopAll);
  const setPendingApprovals = useApprovalsDialogStateStore(state => state.setPendingApprovals);
  const setShowApprovalDialog = useApprovalsDialogStateStore(state => state.setShowApprovalDialog);
  const setAccountSettingsDrawerState = useMobileAccountSettingsDrawerStore(
    state => state.setDrawerState
  );
  const [isEmergencyKillInFlight, setIsEmergencyKillInFlight] = useState(false);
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

  const pendingApprovals = useMemo(() => {
    const approvals: Array<{
      sessionId: string;
      agentId: string;
      agentName: string;
      title: string;
    }> = [];
    for (const [sessionId, session] of activeSessions) {
      if (session.hasPendingApproval) {
        approvals.push({
          sessionId,
          agentId: session.agentId,
          agentName: session.agentName ?? 'Unknown Agent',
          title: session.title || session.agentName || 'Untitled',
        });
      }
    }
    return approvals;
  }, [activeSessions]);

  const handleStopAllSessions = useCallback(async () => {
    if (activeSessions.size === 0) {
      setShowStopAllConfirm(false);
      return;
    }

    logAppEvent('stop_all_sessions_started', {
      active_session_count: activeSessions.size,
    });
    setIsStoppingAll(true);
    try {
      const sessionEntries = Array.from(activeSessions.entries());
      const cancelPromises = sessionEntries.map(async ([sessionId]) => {
        const stopUrl = remoteRuntimeClient.url(RuntimeApiEndpoint.STOP_CHAT, { sessionId });
        await fetch(stopUrl, {
          method: 'POST',
          headers: buildAuthHeaders(),
        });
      });

      await Promise.allSettled(cancelPromises);
      void loadChats(chatFetchLimit);
      logAppEvent('stop_all_sessions_completed', {
        stopped_session_count: activeSessions.size,
      });
    } catch (error) {
      console.warn('Failed to stop all sessions:', error);
      logAppEvent('stop_all_sessions_failed', {
        active_session_count: activeSessions.size,
      });
    } finally {
      setIsStoppingAll(false);
      setShowStopAllConfirm(false);
    }
  }, [
    activeSessions,
    buildAuthHeaders,
    chatFetchLimit,
    loadChats,
    logAppEvent,
    remoteRuntimeClient,
    setIsStoppingAll,
    setShowStopAllConfirm,
  ]);

  const performEmergencyKillSwitch = useCallback(async () => {
    if (!hasSession || isEmergencyKillInFlight) {
      return;
    }

    setIsEmergencyKillInFlight(true);
    logAppEvent('emergency_kill_switch_started');

    try {
      const killUrl = appendRemoteAccessDeviceId(
        remoteRuntimeClient.url(RuntimeApiEndpoint.TRIGGER_EMERGENCY_KILL_SWITCH, {})
      );
      const requestPayload = {
        trigger: 'mobile_emergency_kill_switch',
        requestedAt: new Date().toISOString(),
      };
      if (!accessTokenRef.current) {
        await refreshAccessTokenSafely();
      }
      const response = await fetchWithRetry(
        killUrl,
        () => {
          const signedRequest = buildSignedRequest('POST', requestPayload, {
            encrypt: true,
          });
          const bearerToken = accessTokenRef.current
            ? accessTokenRef.current.startsWith('Bearer ')
              ? accessTokenRef.current
              : `Bearer ${accessTokenRef.current}`
            : null;
          const headers = { ...signedRequest.headers };
          if (bearerToken) {
            if (!headers.Authorization) {
              headers.Authorization = bearerToken;
            }
            if (!headers['X-Aglit-Authorization']) {
              headers['X-Aglit-Authorization'] = bearerToken;
            }
          }
          return {
            method: 'POST',
            headers,
            body: signedRequest.body,
          };
        },
        {
          onRetry: async (_: number, res: Response | null | undefined) => {
            if (res?.status === 401) {
              await refreshAccessTokenSafely();
            }
          },
        }
      );

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      Alert.alert(
        t('mobileApp.emergencyKill.activatedTitle'),
        t('mobileApp.emergencyKill.activatedMessage')
      );
      logAppEvent('emergency_kill_switch_completed');
    } catch (error) {
      console.warn('Failed to activate emergency kill switch:', error);
      Alert.alert(
        t('mobileApp.emergencyKill.failedTitle'),
        t('mobileApp.emergencyKill.failedMessage')
      );
      logAppEvent('emergency_kill_switch_failed', {
        error_name: error instanceof Error ? error.name : 'unknown',
      });
    } finally {
      setIsEmergencyKillInFlight(false);
    }
  }, [
    accessTokenRef,
    appendRemoteAccessDeviceId,
    buildSignedRequest,
    fetchWithRetry,
    hasSession,
    isEmergencyKillInFlight,
    logAppEvent,
    refreshAccessTokenSafely,
    remoteRuntimeClient,
    setIsEmergencyKillInFlight,
    t,
  ]);

  const confirmEmergencyKillSwitch = useCallback(() => {
    Alert.alert(
      t('mobileApp.emergencyKill.confirmTitle'),
      t('mobileApp.emergencyKill.confirmMessage'),
      [
        {
          text: t('common.action.cancel'),
          style: 'cancel',
        },
        {
          text: t('settingsDialog.activateEmergencyKillSwitch'),
          style: 'destructive',
          onPress: () => {
            void performEmergencyKillSwitch();
          },
        },
      ]
    );
  }, [performEmergencyKillSwitch, t]);

  useEffect(() => {
    setConfirmStopAll(handleStopAllSessions);
  }, [handleStopAllSessions, setConfirmStopAll]);

  useEffect(() => {
    setPendingApprovals(pendingApprovals);
  }, [pendingApprovals, setPendingApprovals]);

  useEffect(() => {
    setShowApprovalDialog(pendingApprovals.length > 0);
  }, [pendingApprovals.length, setShowApprovalDialog]);

  useEffect(() => {
    setAccountSettingsDrawerState({
      isEmergencyKillInFlight,
      confirmEmergencyKillSwitch,
    });
  }, [confirmEmergencyKillSwitch, isEmergencyKillInFlight, setAccountSettingsDrawerState]);

  return {
    confirmEmergencyKillSwitch,
  };
}
