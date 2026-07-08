import { Platform } from 'react-native';
import { useCallback, useEffect, useRef } from 'react';

import * as Device from 'expo-device';
import { useAnywhereAccessStore } from '../stores/anywhere-access-store';
import { useMobileChatHistoryStateStore } from '../stores/mobile-chat-history-state-store';

export function useAnywhereAccessDialogEntry(props: any) {
  const {
    remoteDevicesRef,
    remoteSessionByDeviceRef,
    pickPreferredRemoteDesktopDeviceId,
    anywhereAccess,
    twoFactorTargetDeviceIdRef,
    pinnedRemoteDeviceIdRef,
    activeRemoteDeviceIdRef,
    applyRemoteSessionForDevice,
    logAppEvent,
    hasSession,
    isRestoringSession,
    remoteAuthBootstrapReady,
    selectedMainSection,
    remoteDevicesLoading,
    remoteDevicesCount,
    suppressAutoTwoFactorDialogRef,
    signingKeysRef,
    encryptionKeysRef,
    remoteSessionTokenRef,
    remoteSessionIdRef,
    derivedAesKeyRef,
    agentsError,
    chatsError,
    deviceSetupRequired,
    desktopUnreachable,
    connectionLost,
    hasOpenChatTarget,
  } = props;
  const {
    allowAnyDeviceForTwoFactorRef,
    twoFactorFlowRef,
    openedAnywhereAccessDialogRef,
    autoTwoFactorRequestedRef,
    pendingSilentTwoFactorRequestRef,
  } = anywhereAccess;
  const setShowAnywhereAccessDialog = useAnywhereAccessStore(
    state => state.setShowAnywhereAccessDialog
  );
  const setTwoFactorChallenge = useAnywhereAccessStore(state => state.setTwoFactorChallenge);
  const setTwoFactorCode = useAnywhereAccessStore(state => state.setTwoFactorCode);
  const setTwoFactorError = useAnywhereAccessStore(state => state.setTwoFactorError);
  const setChatHistoryDrawerInputState = useMobileChatHistoryStateStore(
    state => state.setDrawerInputState
  );
  const autoPromptedForNoDevicesRef = useRef(false);

  const pickPreferredRemoteDeviceId = useCallback(
    (excludeId?: string | null): string | null => {
      return pickPreferredRemoteDesktopDeviceId(
        remoteDevicesRef.current,
        remoteSessionByDeviceRef.current,
        excludeId ?? null
      );
    },
    [pickPreferredRemoteDesktopDeviceId, remoteDevicesRef, remoteSessionByDeviceRef]
  );

  const selectFallbackRemoteDeviceId = useCallback(
    (
      excludeId?: string | null,
      availableDevices?: Array<{ deviceId: string; enabled?: boolean; isHealthy?: boolean }>
    ): string | null => {
      const preferred = pickPreferredRemoteDeviceId(excludeId ?? null);
      if (preferred) {
        return preferred;
      }
      if (Array.isArray(availableDevices) && availableDevices.length > 0) {
        const normalizedExcludeId = typeof excludeId === 'string' ? excludeId.trim() : '';
        const available = availableDevices
          .map(device => ({
            deviceId: typeof device?.deviceId === 'string' ? device.deviceId.trim() : '',
            enabled: device?.enabled,
            isHealthy: device?.isHealthy,
          }))
          .filter(device => {
            return (
              device.deviceId.length > 0 &&
              device.deviceId !== 'legacy' &&
              device.deviceId !== normalizedExcludeId &&
              device.enabled !== false
            );
          });
        const fallbackDeviceId =
          available.find(device => device.isHealthy !== false)?.deviceId ??
          available[0]?.deviceId ??
          '';
        return fallbackDeviceId || null;
      }
      return null;
    },
    [pickPreferredRemoteDeviceId]
  );

  const prepareTwoFactorRequestForDevice = useCallback(
    (deviceId: string | null, options?: { allowAnyDevice?: boolean; mode?: 'connect' | 'add' }) => {
      allowAnyDeviceForTwoFactorRef.current = Boolean(options?.allowAnyDevice);
      twoFactorFlowRef.current = options?.mode ?? 'connect';
      if (deviceId) {
        twoFactorTargetDeviceIdRef.current = deviceId;
        pinnedRemoteDeviceIdRef.current = deviceId;
        if (twoFactorFlowRef.current !== 'add') {
          applyRemoteSessionForDevice(deviceId, null, { reloadWebView: false });
        }
      } else {
        twoFactorTargetDeviceIdRef.current = null;
        if (allowAnyDeviceForTwoFactorRef.current) {
          const fallbackDeviceId = selectFallbackRemoteDeviceId(null, remoteDevicesRef.current);
          if (fallbackDeviceId) {
            twoFactorTargetDeviceIdRef.current = fallbackDeviceId;
          }
        }
      }
      setTwoFactorChallenge(null);
      setTwoFactorCode('');
      setTwoFactorError(null);
      autoTwoFactorRequestedRef.current = false;
    },
    [
      allowAnyDeviceForTwoFactorRef,
      applyRemoteSessionForDevice,
      autoTwoFactorRequestedRef,
      remoteDevicesRef,
      selectFallbackRemoteDeviceId,
      setTwoFactorChallenge,
      setTwoFactorCode,
      setTwoFactorError,
      twoFactorFlowRef,
      twoFactorTargetDeviceIdRef,
    ]
  );

  const openTwoFactorDialogForDevice = useCallback(
    (deviceId: string | null, options?: { allowAnyDevice?: boolean; mode?: 'connect' | 'add' }) => {
      console.log('[2FA] Opening Anywhere Access dialog', {
        source: 'native',
        requestedDeviceId: deviceId,
        allowAnyDevice: Boolean(options?.allowAnyDevice),
        mode: options?.mode ?? 'connect',
        activeRemoteDeviceId: activeRemoteDeviceIdRef.current,
        pinnedRemoteDeviceId: pinnedRemoteDeviceIdRef.current,
        currentTargetDeviceId: twoFactorTargetDeviceIdRef.current,
      });
      pendingSilentTwoFactorRequestRef.current = false;
      prepareTwoFactorRequestForDevice(deviceId, options);
      logAppEvent('two_factor_dialog_opened', {
        flow: twoFactorFlowRef.current,
        has_target_device: Boolean(deviceId),
        allow_any_device: Boolean(options?.allowAnyDevice),
      });
      setShowAnywhereAccessDialog(true);
      openedAnywhereAccessDialogRef.current = true;
    },
    [
      activeRemoteDeviceIdRef,
      logAppEvent,
      openedAnywhereAccessDialogRef,
      pendingSilentTwoFactorRequestRef,
      pinnedRemoteDeviceIdRef,
      prepareTwoFactorRequestForDevice,
      setShowAnywhereAccessDialog,
      twoFactorFlowRef,
      twoFactorTargetDeviceIdRef,
    ]
  );

  const requestTwoFactorChallengeForDevice = useCallback(
    (deviceId: string | null, options?: { allowAnyDevice?: boolean; mode?: 'connect' | 'add' }) => {
      console.log('[2FA] Probing Anywhere Access before showing dialog', {
        source: 'auto-repair',
        requestedDeviceId: deviceId,
        allowAnyDevice: Boolean(options?.allowAnyDevice),
        mode: options?.mode ?? 'connect',
        activeRemoteDeviceId: activeRemoteDeviceIdRef.current,
        pinnedRemoteDeviceId: pinnedRemoteDeviceIdRef.current,
        currentTargetDeviceId: twoFactorTargetDeviceIdRef.current,
      });
      prepareTwoFactorRequestForDevice(deviceId, options);
      pendingSilentTwoFactorRequestRef.current = true;
      openedAnywhereAccessDialogRef.current = true;
    },
    [
      activeRemoteDeviceIdRef,
      openedAnywhereAccessDialogRef,
      pendingSilentTwoFactorRequestRef,
      pinnedRemoteDeviceIdRef,
      prepareTwoFactorRequestForDevice,
      twoFactorTargetDeviceIdRef,
    ]
  );

  const extractChallengeTarget = useCallback((payload: unknown) => {
    if (!payload || typeof payload !== 'object') {
      return null;
    }
    const record = payload as Record<string, unknown>;
    const candidate =
      typeof record._challengeDeviceId === 'string'
        ? record._challengeDeviceId
        : typeof record.challengeDeviceId === 'string'
          ? record.challengeDeviceId
          : null;
    let deviceId = candidate?.trim() ?? '';

    const challenge = record.challenge as Record<string, unknown> | undefined;
    if (!deviceId && challenge && typeof challenge.deviceId === 'string') {
      deviceId = challenge.deviceId.trim();
    }
    if (!deviceId && challenge && typeof challenge._challengeDeviceId === 'string') {
      deviceId = challenge._challengeDeviceId.trim();
    }

    const deviceName =
      typeof record._challengeDeviceName === 'string'
        ? record._challengeDeviceName
        : typeof record.challengeDeviceName === 'string'
          ? record.challengeDeviceName
          : typeof challenge?.deviceName === 'string'
            ? challenge.deviceName
            : undefined;

    if (!deviceId) {
      return null;
    }

    return {
      deviceId,
      deviceName,
    };
  }, []);

  const applyChallengeTargetFromPayload = useCallback(
    (payload: unknown, context: string) => {
      const target = extractChallengeTarget(payload);
      if (!target?.deviceId) {
        return;
      }
      const explicitPinnedTarget =
        twoFactorTargetDeviceIdRef.current ?? pinnedRemoteDeviceIdRef.current ?? null;
      if (explicitPinnedTarget && explicitPinnedTarget !== target.deviceId) {
        const message = `[2FA] Ignoring mismatched challenge device ${target.deviceId} from ${context}; keeping explicit target ${explicitPinnedTarget}`;
        if (context === 'tryReuseServerSessionForDevice') {
          console.info(message);
        } else {
          console.warn(message);
        }
        return;
      }
      if (twoFactorTargetDeviceIdRef.current !== target.deviceId) {
        console.log(`[2FA] Using challenge device ${target.deviceId} from ${context}`);
      }
      twoFactorTargetDeviceIdRef.current = target.deviceId;
      if (twoFactorFlowRef.current !== 'add') {
        pinnedRemoteDeviceIdRef.current = target.deviceId;
        applyRemoteSessionForDevice(target.deviceId, null, { reloadWebView: false });
      }
    },
    [
      applyRemoteSessionForDevice,
      extractChallengeTarget,
      pinnedRemoteDeviceIdRef,
      twoFactorFlowRef,
      twoFactorTargetDeviceIdRef,
    ]
  );

  const buildDefaultDeviceLabel = useCallback((): string => {
    const brand = Device.brand || '';
    const model = Device.modelName || Device.modelId || '';
    const os = Platform.OS === 'ios' ? 'iOS' : 'Android';
    const parts = [brand, model, os].filter(p => p && p.trim().length > 0);
    return parts.length > 0 ? parts.join(' ') : 'Mobile Device';
  }, []);

  const needsSetupDialog =
    agentsError === deviceSetupRequired ||
    agentsError === connectionLost ||
    chatsError === deviceSetupRequired ||
    chatsError === connectionLost;
  const hasDesktopUnavailableError =
    agentsError === desktopUnreachable ||
    chatsError === desktopUnreachable ||
    agentsError === connectionLost ||
    chatsError === connectionLost;
  const hasAnyRemoteAuthArtifact =
    Boolean(remoteSessionTokenRef.current) ||
    Boolean(remoteSessionIdRef.current) ||
    Boolean(signingKeysRef.current) ||
    Boolean(encryptionKeysRef.current) ||
    Boolean(derivedAesKeyRef.current);
  const hasKnownRemoteDeviceContext =
    Boolean(activeRemoteDeviceIdRef.current) ||
    Boolean(pinnedRemoteDeviceIdRef.current) ||
    Object.keys(remoteSessionByDeviceRef.current ?? {}).length > 0;
  const hasCompleteRemoteAuthState =
    Boolean(remoteSessionTokenRef.current) &&
    Boolean(remoteSessionIdRef.current) &&
    Boolean(signingKeysRef.current) &&
    Boolean(encryptionKeysRef.current) &&
    Boolean(derivedAesKeyRef.current);
  const needsRemoteAuthRepair =
    remoteAuthBootstrapReady &&
    hasSession &&
    !isRestoringSession &&
    hasKnownRemoteDeviceContext &&
    !hasDesktopUnavailableError &&
    !hasCompleteRemoteAuthState &&
    selectedMainSection === 'chat';
  const shouldAutoOpenNoDevicesSetup =
    remoteAuthBootstrapReady &&
    hasSession &&
    !isRestoringSession &&
    !remoteDevicesLoading &&
    remoteDevicesCount === 0 &&
    !hasKnownRemoteDeviceContext &&
    selectedMainSection === 'chat';

  useEffect(() => {
    setChatHistoryDrawerInputState({
      openTwoFactorDialogForDevice,
    });
  }, [openTwoFactorDialogForDevice, setChatHistoryDrawerInputState]);

  useEffect(() => {
    if (
      needsSetupDialog &&
      !hasOpenChatTarget &&
      !openedAnywhereAccessDialogRef.current &&
      !suppressAutoTwoFactorDialogRef.current
    ) {
      requestTwoFactorChallengeForDevice(null, { allowAnyDevice: true });
    }
  }, [
    needsSetupDialog,
    hasOpenChatTarget,
    openedAnywhereAccessDialogRef,
    requestTwoFactorChallengeForDevice,
    suppressAutoTwoFactorDialogRef,
  ]);

  useEffect(() => {
    if (!needsSetupDialog && !needsRemoteAuthRepair) {
      suppressAutoTwoFactorDialogRef.current = false;
    }
  }, [needsRemoteAuthRepair, needsSetupDialog, suppressAutoTwoFactorDialogRef]);

  useEffect(() => {
    if (!hasSession || selectedMainSection !== 'chat' || remoteDevicesCount > 0) {
      autoPromptedForNoDevicesRef.current = false;
    }
  }, [hasSession, remoteDevicesCount, selectedMainSection]);

  useEffect(() => {
    if (
      needsRemoteAuthRepair &&
      !hasOpenChatTarget &&
      !openedAnywhereAccessDialogRef.current &&
      !suppressAutoTwoFactorDialogRef.current
    ) {
      requestTwoFactorChallengeForDevice(null, { allowAnyDevice: true });
    }
  }, [
    needsRemoteAuthRepair,
    hasOpenChatTarget,
    openedAnywhereAccessDialogRef,
    requestTwoFactorChallengeForDevice,
    suppressAutoTwoFactorDialogRef,
  ]);

  useEffect(() => {
    if (
      shouldAutoOpenNoDevicesSetup &&
      !hasOpenChatTarget &&
      !autoPromptedForNoDevicesRef.current &&
      !openedAnywhereAccessDialogRef.current &&
      !suppressAutoTwoFactorDialogRef.current
    ) {
      autoPromptedForNoDevicesRef.current = true;
      requestTwoFactorChallengeForDevice(null, { allowAnyDevice: true });
    }
  }, [
    openedAnywhereAccessDialogRef,
    hasOpenChatTarget,
    requestTwoFactorChallengeForDevice,
    shouldAutoOpenNoDevicesSetup,
    suppressAutoTwoFactorDialogRef,
  ]);

  return {
    pickPreferredRemoteDeviceId,
    selectFallbackRemoteDeviceId,
    openTwoFactorDialogForDevice,
    applyChallengeTargetFromPayload,
    buildDefaultDeviceLabel,
    extractChallengeTarget,
  };
}
