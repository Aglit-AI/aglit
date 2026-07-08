import { InteractionManager } from 'react-native';
import { useCallback, useEffect } from 'react';

import { useChatLandingPickerStateStore } from '../stores/chat-landing-picker-state-store';
import { useRemoteDevicePickerStateStore } from '../stores/remote-device-picker-state-store';
import { isRemoteDesktopDeviceUnavailable } from '../remote-access/deviceSessionSelection';

const DEVICE_SELECTION_REUSE_TIMEOUT_MS = 4000;

export function useMobileRemoteDevicePickerHandlers(props: any) {
  const {
    logAppEvent,
    suppressAutoTwoFactorDialogRef,
    tryReuseServerSessionForDevice,
    openTwoFactorDialogForDevice,
    pinnedRemoteDeviceIdRef,
    applyRemoteSessionForDevice,
    deleteRemoteDevice,
    styles,
    devices,
    remoteDevicesLoading,
    linkedDeviceIds,
    loadAgents,
    loadChats,
    loadTasks,
    loadHomeReferences,
    chatFetchLimit,
  } = props;
  const setShowDevicePicker = useRemoteDevicePickerStateStore(state => state.setShowDevicePicker);
  const devicePickerMode = useRemoteDevicePickerStateStore(state => state.devicePickerMode);
  const setDialogData = useRemoteDevicePickerStateStore(state => state.setDialogData);
  const setSelectingRemoteDeviceId = useRemoteDevicePickerStateStore(
    state => state.setSelectingRemoteDeviceId
  );
  const setUnavailableDeviceDialog = useRemoteDevicePickerStateStore(
    state => state.setUnavailableDeviceDialog
  );
  const setShowChatLandingAglitPicker = useChatLandingPickerStateStore(
    state => state.setShowChatLandingAglitPicker
  );
  const setChatLandingPickerDialogData = useChatLandingPickerStateStore(
    state => state.setDialogData
  );

  const refreshResourcesForSelectedDevice = useCallback(() => {
    setTimeout(() => {
      void loadAgents?.();
      void loadChats?.(chatFetchLimit, { reset: true });
      void loadTasks?.();
      void loadHomeReferences?.();
    }, 250);
  }, [chatFetchLimit, loadAgents, loadChats, loadHomeReferences, loadTasks]);

  const handleDevicePickerPress = useCallback(
    async (device: any, isLinked: boolean): Promise<boolean> => {
      const deviceId =
        typeof device?.deviceId === 'string' && device.deviceId.trim().length > 0
          ? device.deviceId.trim()
          : '';
      if (!deviceId) {
        return false;
      }
      if (useRemoteDevicePickerStateStore.getState().selectingRemoteDeviceId) {
        return false;
      }
      setSelectingRemoteDeviceId(deviceId);
      logAppEvent('remote_device_selected', {
        picker_mode: devicePickerMode,
        was_linked: isLinked,
      });
      const deviceName =
        typeof device?.deviceName === 'string' && device.deviceName.trim().length > 0
          ? device.deviceName.trim()
          : typeof device?.deviceId === 'string' && device.deviceId.trim().length > 0
            ? device.deviceId.trim()
            : 'unknown-device';
      const isUnavailable = isRemoteDesktopDeviceUnavailable(device);
      if (isUnavailable) {
        setSelectingRemoteDeviceId(null);
        setShowDevicePicker(false);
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
      const tryReuseWithTimeout = async () =>
        Promise.race([
          tryReuseServerSessionForDevice(device.deviceId),
          new Promise(resolve => {
            setTimeout(
              () =>
                resolve({
                  ok: false,
                  requiresTwoFactor: false,
                  reason: 'reuse_timeout',
                }),
              DEVICE_SELECTION_REUSE_TIMEOUT_MS
            );
          }),
        ]) as ReturnType<typeof tryReuseServerSessionForDevice>;
      if (devicePickerMode === 'add' || !isLinked) {
        suppressAutoTwoFactorDialogRef.current = true;
        try {
          const reuseResult = await tryReuseWithTimeout();
          if (reuseResult.ok) {
            setShowDevicePicker(false);
            refreshResourcesForSelectedDevice();
            return true;
          }
          suppressAutoTwoFactorDialogRef.current = false;
          setShowDevicePicker(false);
          InteractionManager.runAfterInteractions(() => {
            openTwoFactorDialogForDevice(device.deviceId, { mode: 'add' });
          });
          return false;
        } finally {
          setSelectingRemoteDeviceId(null);
          if (suppressAutoTwoFactorDialogRef.current) {
            suppressAutoTwoFactorDialogRef.current = false;
          }
        }
      }
      suppressAutoTwoFactorDialogRef.current = true;
      try {
        pinnedRemoteDeviceIdRef.current = device.deviceId;
        applyRemoteSessionForDevice(device.deviceId, null, { reloadWebView: false });
        const reuseResult = await tryReuseWithTimeout();
        if (reuseResult.ok) {
          setShowDevicePicker(false);
          refreshResourcesForSelectedDevice();
          return true;
        }
        if (reuseResult.reason === 'reuse_timeout') {
          console.info('[remoteDevicePicker] continuing with local session after reuse miss', {
            deviceId: device.deviceId,
            reason: reuseResult.reason,
          });
          setShowDevicePicker(false);
          refreshResourcesForSelectedDevice();
          return true;
        }
        if (reuseResult.reason === 'stale_device') {
          return false;
        }
        suppressAutoTwoFactorDialogRef.current = false;
        setShowDevicePicker(false);
        InteractionManager.runAfterInteractions(() => {
          openTwoFactorDialogForDevice(device.deviceId);
        });
        return false;
      } finally {
        setSelectingRemoteDeviceId(null);
        if (suppressAutoTwoFactorDialogRef.current) {
          suppressAutoTwoFactorDialogRef.current = false;
        }
      }
    },
    [
      devicePickerMode,
      logAppEvent,
      openTwoFactorDialogForDevice,
      pinnedRemoteDeviceIdRef,
      applyRemoteSessionForDevice,
      setShowChatLandingAglitPicker,
      setShowDevicePicker,
      setSelectingRemoteDeviceId,
      setUnavailableDeviceDialog,
      suppressAutoTwoFactorDialogRef,
      refreshResourcesForSelectedDevice,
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
