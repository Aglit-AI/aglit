import { InteractionManager } from 'react-native';
import { useCallback, useEffect } from 'react';

import { useChatLandingPickerStateStore } from '../stores/chat-landing-picker-state-store';
import { useRemoteDevicePickerStateStore } from '../stores/remote-device-picker-state-store';

const DEVICE_SELECTION_REFRESH_TIMEOUT_MS = 20000;

export function useMobileRemoteDevicePickerHandlers(props: any) {
  const {
    logAppEvent,
    suppressAutoTwoFactorDialogRef,
    tryReuseServerSessionForDevice,
    setAgentsError,
    setChatsError,
    openTwoFactorDialogForDevice,
    pinnedRemoteDeviceIdRef,
    applyRemoteSessionForDevice,
    deleteRemoteDevice,
    loadAgents,
    loadChats,
    loadTasks,
    loadHomeReferences,
    loadHomeWidgets,
    chatFetchLimit,
    styles,
    devices,
    remoteDevicesLoading,
    linkedDeviceIds,
  } = props;
  const setShowDevicePicker = useRemoteDevicePickerStateStore(state => state.setShowDevicePicker);
  const devicePickerMode = useRemoteDevicePickerStateStore(state => state.devicePickerMode);
  const setDialogData = useRemoteDevicePickerStateStore(state => state.setDialogData);
  const setUnavailableDeviceDialog = useRemoteDevicePickerStateStore(
    state => state.setUnavailableDeviceDialog
  );
  const setShowChatLandingAglitPicker = useChatLandingPickerStateStore(
    state => state.setShowChatLandingAglitPicker
  );
  const setChatLandingPickerDialogData = useChatLandingPickerStateStore(
    state => state.setDialogData
  );

  const handleDevicePickerPress = useCallback(
    async (device: any, isLinked: boolean): Promise<boolean> => {
      setShowDevicePicker(false);
      logAppEvent('remote_device_selected', {
        picker_mode: devicePickerMode,
        was_linked: isLinked,
      });
      const deviceName =
        typeof device?.deviceName === 'string' && device.deviceName.trim().length > 0
          ? device.deviceName.trim()
          : 'Desktop';
      const isUnavailable = device?.enabled === false || device?.isHealthy === false;
      if (isUnavailable) {
        setShowChatLandingAglitPicker(false);
        setUnavailableDeviceDialog({
          visible: true,
          deviceName,
          message:
            'This desktop is unavailable right now. Open Aglit AI on that device and make sure Anywhere Access is enabled, then try again.',
        });
        logAppEvent('remote_device_unavailable_dialog_opened', {
          picker_mode: devicePickerMode,
          was_linked: isLinked,
        });
        return false;
      }
      const reloadHomeForDevice = async () => {
        setAgentsError(null);
        setChatsError(null);
        const refreshSteps = [
          ['agents', () => loadAgents?.()],
          ['chats', () => loadChats?.(chatFetchLimit, { reset: true })],
          ['tasks', () => loadTasks?.()],
          ['references', () => loadHomeReferences?.()],
          ['widgets', () => loadHomeWidgets?.()],
        ] as const;
        const runRefreshStep = async (
          name: string,
          refresh: () => Promise<unknown> | undefined
        ) => {
          let timeoutId: ReturnType<typeof setTimeout> | null = null;
          try {
            await Promise.race([
              Promise.resolve(refresh()),
              new Promise<never>((_, reject) => {
                timeoutId = setTimeout(
                  () => reject(new Error(`${name} refresh timed out`)),
                  DEVICE_SELECTION_REFRESH_TIMEOUT_MS
                );
              }),
            ]);
          } finally {
            if (timeoutId) {
              clearTimeout(timeoutId);
            }
          }
        };
        const results = await Promise.allSettled(
          refreshSteps.map(([name, refresh]) => runRefreshStep(name, refresh))
        );
        results.forEach((result, index) => {
          if (result.status === 'rejected') {
            console.warn('[remoteDevicePicker] device refresh step failed', {
              step: refreshSteps[index]?.[0],
              message:
                result.reason instanceof Error ? result.reason.message : String(result.reason),
            });
          }
        });
      };
      if (devicePickerMode === 'add' || !isLinked) {
        suppressAutoTwoFactorDialogRef.current = true;
        try {
          const reuseResult = await tryReuseServerSessionForDevice(device.deviceId);
          if (reuseResult.ok) {
            await reloadHomeForDevice();
            return true;
          }
          suppressAutoTwoFactorDialogRef.current = false;
          InteractionManager.runAfterInteractions(() => {
            openTwoFactorDialogForDevice(device.deviceId, { mode: 'add' });
          });
          return false;
        } finally {
          if (suppressAutoTwoFactorDialogRef.current) {
            suppressAutoTwoFactorDialogRef.current = false;
          }
        }
      }
      suppressAutoTwoFactorDialogRef.current = true;
      try {
        pinnedRemoteDeviceIdRef.current = device.deviceId;
        const reuseResult = await tryReuseServerSessionForDevice(device.deviceId);
        if (reuseResult.ok) {
          await reloadHomeForDevice();
          return true;
        }
        suppressAutoTwoFactorDialogRef.current = false;
        InteractionManager.runAfterInteractions(() => {
          openTwoFactorDialogForDevice(device.deviceId);
        });
        return false;
      } finally {
        if (suppressAutoTwoFactorDialogRef.current) {
          suppressAutoTwoFactorDialogRef.current = false;
        }
      }
    },
    [
      chatFetchLimit,
      devicePickerMode,
      loadAgents,
      loadChats,
      loadHomeReferences,
      loadHomeWidgets,
      loadTasks,
      logAppEvent,
      openTwoFactorDialogForDevice,
      pinnedRemoteDeviceIdRef,
      setAgentsError,
      setChatsError,
      setShowChatLandingAglitPicker,
      setShowDevicePicker,
      setUnavailableDeviceDialog,
      suppressAutoTwoFactorDialogRef,
      tryReuseServerSessionForDevice,
    ]
  );

  const handleDevicePickerDelete = useCallback(
    (deviceId: string) => {
      const device = devices.find((candidate: any) => candidate?.deviceId === deviceId);
      const isPersonalDevice =
        device?.registrationType === 'personal' ||
        (!device?.registrationType && device?.shared !== true);
      if (!isPersonalDevice) {
        return;
      }
      logAppEvent('remote_device_delete_tapped', { has_device_id: Boolean(deviceId) });
      void deleteRemoteDevice(deviceId);
    },
    [deleteRemoteDevice, devices, logAppEvent]
  );

  useEffect(() => {
    setDialogData({
      styles,
      devices,
      remoteDevicesLoading,
      linkedDeviceIds,
      onPressDevice: handleDevicePickerPress,
      onDeleteDevice: handleDevicePickerDelete,
      onOpenComputerSetup: () => {
        setShowDevicePicker(false);
        InteractionManager.runAfterInteractions(() => {
          openTwoFactorDialogForDevice(null, { allowAnyDevice: true });
        });
      },
    });
  }, [
    devices,
    handleDevicePickerDelete,
    handleDevicePickerPress,
    linkedDeviceIds,
    openTwoFactorDialogForDevice,
    remoteDevicesLoading,
    setDialogData,
    setShowDevicePicker,
    styles,
  ]);

  useEffect(() => {
    setChatLandingPickerDialogData({
      selectDevice: handleDevicePickerPress,
    });
  }, [handleDevicePickerPress, setChatLandingPickerDialogData]);

  return {
    handleDevicePickerPress,
  };
}
