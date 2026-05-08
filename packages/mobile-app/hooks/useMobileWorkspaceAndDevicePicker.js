import { useCallback, useEffect, useMemo } from 'react';
import { InteractionManager } from 'react-native';

import { buildWorkspaceReferenceIconPath } from '@aglit-ai/types';

import { useAnywhereAccessStore } from '../stores/anywhere-access-store';
import { useChatLandingPickerStateStore } from '../stores/chat-landing-picker-state-store';
import { useRemoteDevicePickerStateStore } from '../stores/remote-device-picker-state-store';

const normalizeMobileDeviceName = value => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (/^[a-f0-9]{12,}$/i.test(trimmed)) {
    return null;
  }
  return trimmed;
};
const resolveChatLandingWorkspaceLogoUri = (
  option,
  remoteAccessApiUrl,
  activeRemoteDeviceId,
  appendRemoteAccessDeviceId,
  rootAgentId
) => {
  if (option.kind !== 'reference') {
    return null;
  }
  const rawLogo = option.companyLogoUrl?.trim() || '';
  if (/^https?:\/\//i.test(rawLogo)) {
    return rawLogo;
  }
  const trimmedRootAgentId = typeof rootAgentId === 'string' ? rootAgentId.trim() : '';
  const iconPath = buildWorkspaceReferenceIconPath(option.id, {
    ...(trimmedRootAgentId ? { agentId: trimmedRootAgentId } : {}),
  });
  const remoteAccessOrigin = remoteAccessApiUrl.replace(/\/remote-access\/api\/?$/i, '');
  const iconUrl = `${remoteAccessOrigin}${iconPath}`;
  return appendRemoteAccessDeviceId(iconUrl, activeRemoteDeviceId);
};
export function useMobileWorkspaceAndDevicePicker(props) {
  const {
    remoteDevices,
    remoteSessionByDevice,
    activeRemoteDeviceId,
    chatLandingAglitSections,
    chatLandingAglitOptions,
    selectedChatLandingAglit,
    chatLandingPreviewImageHeaders,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl,
    rootAgentId,
    hasUserSelectedWorkspaceRef,
    selectedWorkspaceIdRef,
    setSelectedWorkspaceId,
    setSelectedHomeScopeValue,
    buildHomeScopeValueForChatLandingAglit,
    styles,
    remoteDevicesLoading,
    selectedWorkspaceId,
    refreshChatLandingAglits,
    openTwoFactorDialogForDevice,
    loadAgents,
    loadChats,
    loadTasks,
    loadHomeReferences,
    loadHomeWidgets,
    chatFetchLimit,
  } = props;
  const devicePickerMode = useRemoteDevicePickerStateStore(state => state.devicePickerMode);
  const setDevicePickerMode = useRemoteDevicePickerStateStore(state => state.setDevicePickerMode);
  const setShowDevicePicker = useRemoteDevicePickerStateStore(state => state.setShowDevicePicker);
  const setShowChatLandingAglitPicker = useChatLandingPickerStateStore(
    state => state.setShowChatLandingAglitPicker
  );
  const showAnywhereAccessDialog = useAnywhereAccessStore(state => state.showAnywhereAccessDialog);
  const setChatLandingPickerTab = useChatLandingPickerStateStore(
    state => state.setChatLandingPickerTab
  );
  const setChatLandingPickerDialogData = useChatLandingPickerStateStore(
    state => state.setDialogData
  );
  const linkedDeviceIds = useMemo(() => {
    const linked = {};
    for (const deviceId of Object.keys(remoteSessionByDevice)) {
      linked[deviceId] = true;
    }
    return linked;
  }, [remoteSessionByDevice]);
  const fallbackLinkedDevices = useMemo(() => {
    return Object.keys(remoteSessionByDevice).map(deviceId => ({
      deviceId,
      deviceName: 'Computer',
    }));
  }, [activeRemoteDeviceId, remoteSessionByDevice]);
  const fallbackActiveDeviceName = useMemo(() => {
    return 'Computer';
  }, []);
  const activeRemoteDeviceName = useMemo(() => {
    const activeId = activeRemoteDeviceId?.trim();
    if (!activeId) {
      return null;
    }
    const activeDevice = remoteDevices.find(device => device.deviceId === activeId);
    return normalizeMobileDeviceName(activeDevice?.deviceName) ?? fallbackActiveDeviceName;
  }, [activeRemoteDeviceId, fallbackActiveDeviceName, remoteDevices]);
  const unifiedRemoteDevices = useMemo(() => {
    const byId = new Map();
    for (const device of remoteDevices) {
      if (device?.deviceId) {
        byId.set(device.deviceId, {
          ...device,
          deviceName: normalizeMobileDeviceName(device.deviceName) ?? 'Computer',
        });
      }
    }
    for (const linkedDevice of fallbackLinkedDevices) {
      if (!byId.has(linkedDevice.deviceId)) {
        byId.set(linkedDevice.deviceId, linkedDevice);
      }
    }
    const activeId = activeRemoteDeviceId?.trim();
    if (activeId && !byId.has(activeId)) {
      byId.set(activeId, {
        deviceId: activeId,
        deviceName: activeRemoteDeviceName ?? 'Computer',
      });
    }
    const orderedDevices = Array.from(byId.values());
    if (!activeId) {
      return orderedDevices;
    }
    return orderedDevices.sort((left, right) => {
      if (left.deviceId === activeId) return -1;
      if (right.deviceId === activeId) return 1;
      return 0;
    });
  }, [activeRemoteDeviceId, activeRemoteDeviceName, fallbackLinkedDevices, remoteDevices]);
  const unlinkedRemoteDevices = useMemo(
    () => unifiedRemoteDevices.filter(device => !remoteSessionByDevice[device.deviceId]),
    [remoteSessionByDevice, unifiedRemoteDevices]
  );
  const devicePickerDevices = useMemo(
    () => (devicePickerMode === 'add' ? unlinkedRemoteDevices : unifiedRemoteDevices),
    [devicePickerMode, unifiedRemoteDevices, unlinkedRemoteDevices]
  );
  const currentComputerName = activeRemoteDeviceName;
  const chatLandingPickerSections = useMemo(
    () =>
      chatLandingAglitSections.map(section => ({
        key: section.key,
        label: section.label,
        options: section.options.map(option => ({
          id: option.id,
          title: option.scopeLabel ?? 'Personal',
          subtitle: option.primaryLabel ?? option.label,
          kind: option.kind,
          logoSource: (() => {
            if (showAnywhereAccessDialog) {
              return null;
            }
            const uri = resolveChatLandingWorkspaceLogoUri(
              option,
              remoteAccessApiUrl,
              activeRemoteDeviceId,
              appendRemoteAccessDeviceId,
              rootAgentId
            );
            if (!uri) {
              return null;
            }
            return {
              uri,
              headers: chatLandingPreviewImageHeaders,
            };
          })(),
        })),
      })),
    [
      activeRemoteDeviceId,
      appendRemoteAccessDeviceId,
      chatLandingAglitSections,
      chatLandingPreviewImageHeaders,
      remoteAccessApiUrl,
      rootAgentId,
      resolveChatLandingWorkspaceLogoUri,
      showAnywhereAccessDialog,
    ]
  );
  const chatLandingTopBarLogoUri = useMemo(
    () =>
      resolveChatLandingWorkspaceLogoUri(
        selectedChatLandingAglit,
        remoteAccessApiUrl,
        activeRemoteDeviceId,
        appendRemoteAccessDeviceId,
        rootAgentId
      ),
    [
      activeRemoteDeviceId,
      appendRemoteAccessDeviceId,
      remoteAccessApiUrl,
      rootAgentId,
      resolveChatLandingWorkspaceLogoUri,
      selectedChatLandingAglit,
    ]
  );
  const chatLandingTopBarLogoSource = useMemo(() => {
    if (showAnywhereAccessDialog) {
      return require('../assets/icon-trimmed.png');
    }
    if (!chatLandingTopBarLogoUri) {
      return require('../assets/icon-trimmed.png');
    }
    return {
      uri: chatLandingTopBarLogoUri,
      headers: chatLandingPreviewImageHeaders,
    };
  }, [chatLandingPreviewImageHeaders, chatLandingTopBarLogoUri, showAnywhereAccessDialog]);
  const handleSelectChatLandingAglit = useCallback(
    id => {
      const option = chatLandingAglitOptions.find(candidate => candidate.id === id);
      if (!option) {
        return;
      }
      hasUserSelectedWorkspaceRef.current = true;
      if (selectedWorkspaceIdRef) {
        selectedWorkspaceIdRef.current = option.id;
      }
      setSelectedWorkspaceId(option.id);
      setSelectedHomeScopeValue(buildHomeScopeValueForChatLandingAglit(option));
      setShowChatLandingAglitPicker(false);
      void loadAgents?.();
      void loadChats?.(chatFetchLimit, { reset: true });
      void loadTasks?.();
      void loadHomeReferences?.();
      void loadHomeWidgets?.();
    },
    [
      buildHomeScopeValueForChatLandingAglit,
      chatLandingAglitOptions,
      chatFetchLimit,
      hasUserSelectedWorkspaceRef,
      selectedWorkspaceIdRef,
      loadAgents,
      loadChats,
      loadHomeReferences,
      loadHomeWidgets,
      loadTasks,
      setSelectedWorkspaceId,
      setSelectedHomeScopeValue,
      setShowChatLandingAglitPicker,
    ]
  );
  const openWorkspaceComputerPicker = useCallback(
    tab => {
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
      selectedId: selectedWorkspaceId,
      devices: unifiedRemoteDevices,
      remoteDevicesLoading,
      activeDeviceId: activeRemoteDeviceId ?? null,
      linkedDeviceIds,
      currentComputerName,
      refresh: refreshChatLandingAglits,
      selectWorkspace: handleSelectChatLandingAglit,
      openComputerSetup: () => {
        setShowChatLandingAglitPicker(false);
        InteractionManager.runAfterInteractions(() => {
          openTwoFactorDialogForDevice(null, { allowAnyDevice: true });
        });
      },
    });
  }, [
    activeRemoteDeviceId,
    chatLandingPickerSections,
    currentComputerName,
    handleSelectChatLandingAglit,
    linkedDeviceIds,
    openTwoFactorDialogForDevice,
    unifiedRemoteDevices,
    refreshChatLandingAglits,
    remoteDevicesLoading,
    selectedWorkspaceId,
    setChatLandingPickerDialogData,
    styles,
  ]);
  return {
    devicePickerDevices,
    unifiedRemoteDevices,
    linkedDeviceIds,
    currentComputerName,
    chatLandingPickerSections,
    chatLandingTopBarLogoUri,
    chatLandingTopBarLogoSource,
    handleSelectChatLandingAglit,
    openWorkspaceComputerPicker,
  };
}
