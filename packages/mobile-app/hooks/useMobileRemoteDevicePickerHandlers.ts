import { InteractionManager } from 'react-native';
import { useCallback, useEffect } from 'react';

import { useChatLandingPickerStateStore } from '../stores/chat-landing-picker-state-store';
import { useRemoteDevicePickerStateStore } from '../stores/remote-device-picker-state-store';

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
  const setChatLandingPickerDialogData = useChatLandingPickerStateStore(
    state => state.setDialogData
  );

  const handleDevicePickerPress = useCallback(
    (device: any, isLinked: boolean) => {
      setShowDevicePicker(false);
      logAppEvent('remote_device_selected', {
        picker_mode: devicePickerMode,
        was_linked: isLinked,
      });
      if (devicePickerMode === 'add' || !isLinked) {
        suppressAutoTwoFactorDialogRef.current = true;
        void (async () => {
          try {
            const reuseResult = await tryReuseServerSessionForDevice(device.deviceId);
            if (reuseResult.ok) {
              setAgentsError(null);
              setChatsError(null);
              void loadAgents?.();
              void loadChats?.(chatFetchLimit, { reset: true });
              void loadTasks?.();
              void loadHomeReferences?.();
              void loadHomeWidgets?.();
              return;
            }
            suppressAutoTwoFactorDialogRef.current = false;
            InteractionManager.runAfterInteractions(() => {
              openTwoFactorDialogForDevice(device.deviceId, { mode: 'add' });
            });
          } finally {
            if (suppressAutoTwoFactorDialogRef.current) {
              suppressAutoTwoFactorDialogRef.current = false;
            }
          }
        })();
        return;
      }
      suppressAutoTwoFactorDialogRef.current = true;
      void (async () => {
        try {
          pinnedRemoteDeviceIdRef.current = device.deviceId;
          const reuseResult = await tryReuseServerSessionForDevice(device.deviceId);
          if (reuseResult.ok) {
            setAgentsError(null);
            setChatsError(null);
            void loadAgents?.();
            void loadChats?.(chatFetchLimit, { reset: true });
            void loadTasks?.();
            void loadHomeReferences?.();
            void loadHomeWidgets?.();
            return;
          }
          suppressAutoTwoFactorDialogRef.current = false;
          InteractionManager.runAfterInteractions(() => {
            openTwoFactorDialogForDevice(device.deviceId);
          });
        } finally {
          if (suppressAutoTwoFactorDialogRef.current) {
            suppressAutoTwoFactorDialogRef.current = false;
          }
        }
      })();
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
      setShowDevicePicker,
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
