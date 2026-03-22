import { useCallback, useEffect, useMemo } from 'react';
import type { ImageSourcePropType } from 'react-native';
import type { ChatLandingAglitOption } from '../types/mobileApp';
import { useChatLandingPickerStateStore } from '../stores/chat-landing-picker-state-store';
import { useRemoteDevicePickerStateStore } from '../stores/remote-device-picker-state-store';

const resolveChatLandingWorkspaceLogoUri = (
  option: ChatLandingAglitOption,
  remoteAccessApiUrl: string,
  activeRemoteDeviceId: string | null,
  appendRemoteAccessDeviceId: (url: string, deviceId?: string | null) => string
): string | null => {
  if (option.kind !== 'reference') {
    return null;
  }

  const rawLogo = option.companyLogoUrl?.trim() || '';
  if (/^https?:\/\//i.test(rawLogo)) {
    return rawLogo;
  }

  if (rawLogo) {
    const normalizedLogoPath = rawLogo.startsWith('/') ? rawLogo : `/${rawLogo}`;
    return appendRemoteAccessDeviceId(
      `${remoteAccessApiUrl}${normalizedLogoPath}`,
      activeRemoteDeviceId
    );
  }

  return appendRemoteAccessDeviceId(
    `${remoteAccessApiUrl}/system/package-resources/references/${encodeURIComponent(option.id)}/icon`,
    activeRemoteDeviceId
  );
};

export function useMobileWorkspaceAndDevicePicker(props: any) {
  const {
    remoteDevices,
    remoteSessionByDevice,
    activeRemoteDeviceId,
    hasSession,
    chatLandingAglitSections,
    chatLandingAglitOptions,
    selectedChatLandingAglit,
    chatLandingPreviewImageHeaders,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl,
    hasUserSelectedChatLandingAglitRef,
    setSelectedChatLandingAglitId,
    setSelectedHomeScopeValue,
    buildHomeScopeValueForChatLandingAglit,
    styles,
    remoteDevicesLoading,
    selectedChatLandingAglitId,
    refreshChatLandingAglits,
  } = props;
  const devicePickerMode = useRemoteDevicePickerStateStore(state => state.devicePickerMode);
  const setDevicePickerMode = useRemoteDevicePickerStateStore(state => state.setDevicePickerMode);
  const setShowDevicePicker = useRemoteDevicePickerStateStore(state => state.setShowDevicePicker);
  const setShowChatLandingAglitPicker = useChatLandingPickerStateStore(
    state => state.setShowChatLandingAglitPicker
  );
  const setChatLandingPickerTab = useChatLandingPickerStateStore(
    state => state.setChatLandingPickerTab
  );
  const setChatLandingPickerDialogData = useChatLandingPickerStateStore(
    state => state.setDialogData
  );

  const unlinkedRemoteDevices = useMemo(
    () => remoteDevices.filter((device: any) => !remoteSessionByDevice[device.deviceId]),
    [remoteDevices, remoteSessionByDevice]
  );
  const devicePickerDevices = useMemo(
    () => (devicePickerMode === 'add' ? unlinkedRemoteDevices : remoteDevices),
    [devicePickerMode, unlinkedRemoteDevices, remoteDevices]
  );
  const linkedDeviceIds = useMemo(() => {
    const linked: Record<string, boolean> = {};
    for (const deviceId of Object.keys(remoteSessionByDevice)) {
      linked[deviceId] = true;
    }
    return linked;
  }, [remoteSessionByDevice]);
  const canSwitchComputers = remoteDevices.length > 1;
  const activeRemoteDeviceName = useMemo(() => {
    const activeId = activeRemoteDeviceId?.trim();
    if (!activeId) {
      return null;
    }
    const activeDevice = remoteDevices.find((device: any) => device.deviceId === activeId);
    const name = activeDevice?.deviceName?.trim();
    return name && name.length > 0 ? name : null;
  }, [activeRemoteDeviceId, remoteDevices]);
  const currentComputerName = useMemo(() => {
    const fallbackName = remoteDevices[0]?.deviceName?.trim();
    return (
      activeRemoteDeviceName ?? (fallbackName && fallbackName.length > 0 ? fallbackName : null)
    );
  }, [activeRemoteDeviceName, remoteDevices]);
  const hasPersistentComputerFooter =
    hasSession && (Boolean(currentComputerName) || canSwitchComputers);

  const chatLandingPickerSections = useMemo(
    () =>
      chatLandingAglitSections.map((section: any) => ({
        key: section.key,
        label: section.label,
        options: section.options.map((option: any) => ({
          id: option.id,
          title: option.scopeLabel ?? 'Personal',
          subtitle: option.primaryLabel ?? option.label,
          kind: option.kind,
          logoSource: (() => {
            const uri = resolveChatLandingWorkspaceLogoUri(
              option,
              remoteAccessApiUrl,
              activeRemoteDeviceId,
              appendRemoteAccessDeviceId
            );
            if (!uri) {
              return null;
            }
            return {
              uri,
              headers: chatLandingPreviewImageHeaders,
            } as ImageSourcePropType;
          })(),
        })),
      })),
    [
      activeRemoteDeviceId,
      appendRemoteAccessDeviceId,
      chatLandingAglitSections,
      chatLandingPreviewImageHeaders,
      remoteAccessApiUrl,
      resolveChatLandingWorkspaceLogoUri,
    ]
  );
  const chatLandingTopBarLogoUri = useMemo(
    () =>
      resolveChatLandingWorkspaceLogoUri(
        selectedChatLandingAglit,
        remoteAccessApiUrl,
        activeRemoteDeviceId,
        appendRemoteAccessDeviceId
      ),
    [
      activeRemoteDeviceId,
      appendRemoteAccessDeviceId,
      remoteAccessApiUrl,
      resolveChatLandingWorkspaceLogoUri,
      selectedChatLandingAglit,
    ]
  );
  const chatLandingTopBarLogoSource = useMemo<ImageSourcePropType>(() => {
    if (!chatLandingTopBarLogoUri) {
      return require('../assets/icon-trimmed.png');
    }
    return {
      uri: chatLandingTopBarLogoUri,
      headers: chatLandingPreviewImageHeaders,
    };
  }, [chatLandingPreviewImageHeaders, chatLandingTopBarLogoUri]);
  const handleSelectChatLandingAglit = useCallback(
    (id: string) => {
      const option = chatLandingAglitOptions.find((candidate: any) => candidate.id === id);
      if (!option) {
        return;
      }
      hasUserSelectedChatLandingAglitRef.current = true;
      setSelectedChatLandingAglitId(option.id);
      setSelectedHomeScopeValue(buildHomeScopeValueForChatLandingAglit(option));
      setShowChatLandingAglitPicker(false);
    },
    [
      buildHomeScopeValueForChatLandingAglit,
      chatLandingAglitOptions,
      hasUserSelectedChatLandingAglitRef,
      setSelectedChatLandingAglitId,
      setSelectedHomeScopeValue,
      setShowChatLandingAglitPicker,
    ]
  );
  const openWorkspaceComputerPicker = useCallback(
    (tab: 'workspaces' | 'computers') => {
      setDevicePickerMode('switch');
      setShowDevicePicker(false);
      setChatLandingPickerTab(tab);
      setShowChatLandingAglitPicker(true);
    },
    [
      setChatLandingPickerTab,
      setDevicePickerMode,
      setShowChatLandingAglitPicker,
      setShowDevicePicker,
    ]
  );

  useEffect(() => {
    setChatLandingPickerDialogData({
      styles,
      sections: chatLandingPickerSections,
      selectedId: selectedChatLandingAglitId,
      devices: devicePickerDevices,
      remoteDevicesLoading,
      activeDeviceId: activeRemoteDeviceId ?? null,
      linkedDeviceIds,
      currentComputerName,
      refresh: refreshChatLandingAglits,
      selectWorkspace: handleSelectChatLandingAglit,
    });
  }, [
    activeRemoteDeviceId,
    chatLandingPickerSections,
    currentComputerName,
    devicePickerDevices,
    handleSelectChatLandingAglit,
    linkedDeviceIds,
    refreshChatLandingAglits,
    remoteDevicesLoading,
    selectedChatLandingAglitId,
    setChatLandingPickerDialogData,
    styles,
  ]);

  return {
    devicePickerDevices,
    linkedDeviceIds,
    canSwitchComputers,
    currentComputerName,
    hasPersistentComputerFooter,
    chatLandingPickerSections,
    chatLandingTopBarLogoUri,
    chatLandingTopBarLogoSource,
    handleSelectChatLandingAglit,
    openWorkspaceComputerPicker,
  };
}
