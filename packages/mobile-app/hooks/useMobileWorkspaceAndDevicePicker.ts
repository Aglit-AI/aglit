import { useCallback, useEffect, useMemo } from 'react';
import { InteractionManager, type ImageSourcePropType } from 'react-native';
import { buildWorkspaceReferenceIconPath } from '@aglit-ai/types';
import type { ChatLandingAglitOption } from '../types/mobileApp';
import { useAnywhereAccessStore } from '../stores/anywhere-access-store';
import { useChatLandingPickerStateStore } from '../stores/chat-landing-picker-state-store';
import { useRemoteDevicePickerStateStore } from '../stores/remote-device-picker-state-store';
import type { RemoteDesktopDevice } from '../remote-access/deviceSessionSelection';

const normalizeMobileDeviceName = (value: string | null | undefined): string | null => {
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
  option: ChatLandingAglitOption,
  remoteAccessApiUrl: string,
  activeRemoteDeviceId: string | null,
  appendRemoteAccessDeviceId: (url: string, deviceId?: string | null) => string,
  rootAgentId?: string | null
): string | null => {
  if (option.kind !== 'reference') {
    return null;
  }

  const rawLogo = option.companyLogoUrl?.trim() || '';
  const remoteAccessOrigin = remoteAccessApiUrl.replace(/\/remote-access\/api\/?$/i, '');
  if (rawLogo) {
    if (/^https?:\/\//i.test(rawLogo) || rawLogo.startsWith('/')) {
      try {
        const resolvedLogoUrl = new URL(rawLogo, remoteAccessOrigin).toString();
        return appendRemoteAccessDeviceId(resolvedLogoUrl, activeRemoteDeviceId);
      } catch {
        // Fall through to the generated workspace icon URL.
      }
    }
  }

  const trimmedRootAgentId = typeof rootAgentId === 'string' ? rootAgentId.trim() : '';
  const iconPath = buildWorkspaceReferenceIconPath(option.id, {
    ...(trimmedRootAgentId ? { agentId: trimmedRootAgentId } : {}),
  });
  const iconUrl = `${remoteAccessOrigin}${iconPath}`;

  return appendRemoteAccessDeviceId(iconUrl, activeRemoteDeviceId);
};

export function useMobileWorkspaceAndDevicePicker(props: any) {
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
    const linked: Record<string, boolean> = {};
    for (const deviceId of Object.keys(remoteSessionByDevice)) {
      linked[deviceId] = true;
    }
    return linked;
  }, [remoteSessionByDevice]);
  const fallbackActiveDeviceName = useMemo(() => {
    return 'Desktop';
  }, []);
  const activeRemoteDeviceName = useMemo(() => {
    const activeId = activeRemoteDeviceId?.trim();
    if (!activeId) {
      return null;
    }
    const activeDevice = remoteDevices.find(
      (device: RemoteDesktopDevice) => device.deviceId === activeId
    );
    return normalizeMobileDeviceName(activeDevice?.deviceName) ?? fallbackActiveDeviceName;
  }, [activeRemoteDeviceId, fallbackActiveDeviceName, remoteDevices]);
  const unifiedRemoteDevices = useMemo(() => {
    const byId = new Map<string, RemoteDesktopDevice>();

    for (const device of remoteDevices) {
      if (device?.deviceId) {
        byId.set(device.deviceId, {
          ...device,
          deviceName: normalizeMobileDeviceName(device.deviceName) ?? 'Desktop',
        });
      }
    }

    const activeId = activeRemoteDeviceId?.trim();
    const orderedDevices = Array.from(byId.values());
    if (!activeId) {
      return orderedDevices;
    }

    return orderedDevices.sort((left, right) => {
      if (left.deviceId === activeId) return -1;
      if (right.deviceId === activeId) return 1;
      return 0;
    });
  }, [activeRemoteDeviceId, remoteDevices]);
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
      chatLandingAglitSections.map((section: any) => ({
        key: section.key,
        label: section.label,
        options: section.options.map((option: any) => ({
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
  const chatLandingTopBarLogoSource = useMemo<ImageSourcePropType>(() => {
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
  const selectedWorkspaceScopeLabel =
    typeof selectedChatLandingAglit?.scopeLabel === 'string'
      ? selectedChatLandingAglit.scopeLabel.trim().toLowerCase()
      : '';
  const selectedWorkspaceLabel =
    typeof selectedChatLandingAglit?.label === 'string'
      ? selectedChatLandingAglit.label.trim().toLowerCase()
      : '';
  const selectedWorkspacePrimaryLabel =
    typeof selectedChatLandingAglit?.primaryLabel === 'string'
      ? selectedChatLandingAglit.primaryLabel.trim().toLowerCase()
      : '';
  const chatLandingTopBarUsesPersonalIcon =
    !showAnywhereAccessDialog &&
    !chatLandingTopBarLogoUri &&
    (selectedChatLandingAglit?.kind === 'default' ||
      selectedWorkspaceScopeLabel === 'personal' ||
      selectedWorkspaceLabel === 'personal workspace' ||
      selectedWorkspacePrimaryLabel === 'personal workspace');
  const handleSelectChatLandingAglit = useCallback(
    (id: string) => {
      const option = chatLandingAglitOptions.find((candidate: any) => candidate.id === id);
      if (!option) {
        return;
      }
      console.log('[mobile workspace picker] selecting workspace', {
        requestedWorkspaceId: id,
        currentWorkspaceId: selectedWorkspaceIdRef?.current ?? null,
        nextWorkspaceId: option.id,
        nextWorkspaceKind: option.kind,
        nextScopeLabel: option.scopeLabel ?? null,
      });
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
      loadTasks,
      setSelectedWorkspaceId,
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
      if (tab === 'workspaces') {
        void refreshChatLandingAglits?.();
      }
    },
    [
      refreshChatLandingAglits,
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
    chatLandingTopBarUsesPersonalIcon,
    handleSelectChatLandingAglit,
    openWorkspaceComputerPicker,
  };
}
