import { InteractionManager } from 'react-native';
import { useCallback } from 'react';

export function useMobileRemoteDevicePickerHandlers(props: any) {
  const {
    setShowDevicePicker,
    logAppEvent,
    devicePickerMode,
    suppressAutoTwoFactorDialogRef,
    tryReuseServerSessionForDevice,
    setAgentsError,
    setChatsError,
    openTwoFactorDialogForDevice,
    pinnedRemoteDeviceIdRef,
    applyRemoteSessionForDevice,
    deleteRemoteDevice,
  } = props;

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
            const reused = await tryReuseServerSessionForDevice(device.deviceId);
            if (reused) {
              setAgentsError(null);
              setChatsError(null);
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
          const reused = await tryReuseServerSessionForDevice(device.deviceId);
          if (reused) {
            setAgentsError(null);
            setChatsError(null);
            return;
          }
          applyRemoteSessionForDevice(device.deviceId);
          setAgentsError(null);
          setChatsError(null);
        } finally {
          if (suppressAutoTwoFactorDialogRef.current) {
            suppressAutoTwoFactorDialogRef.current = false;
          }
        }
      })();
    },
    [
      applyRemoteSessionForDevice,
      devicePickerMode,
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
      logAppEvent('remote_device_delete_tapped', { has_device_id: Boolean(deviceId) });
      void deleteRemoteDevice(deviceId);
    },
    [deleteRemoteDevice, logAppEvent]
  );

  return {
    handleDevicePickerPress,
    handleDevicePickerDelete,
  };
}
