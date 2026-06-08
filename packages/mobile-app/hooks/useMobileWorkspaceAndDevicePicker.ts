import { useCallback, useEffect, useMemo } from 'react';
import { InteractionManager, type ImageSourcePropType } from 'react-native';
import { buildWorkspaceReferenceAssetPath, buildWorkspaceReferenceIconPath } from '@aglit-ai/types';
import type { ChatLandingAglitOption } from '../types/mobileApp';
import { useAnywhereAccessStore } from '../stores/anywhere-access-store';
import { useChatLandingPickerStateStore } from '../stores/chat-landing-picker-state-store';
import { useRemoteDevicePickerStateStore } from '../stores/remote-device-picker-state-store';
import {
  hasStoredRemoteSessionForDevice,
  type RemoteDesktopDevice,
} from '../remote-access/deviceSessionSelection';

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

const normalizeWorkspaceBrandingAssetPath = (value: string): string | null => {
  const normalized = value
    .trim()
    .replace(/^\/+/, '')
    .replace(/^assets[/\\]+/i, '')
    .trim();
  return normalized.length > 0 ? normalized : null;
};

const resolveChatLandingWorkspaceLogoUri = (
  option: ChatLandingAglitOption,
  remoteAccessApiUrl: string,
  activeRemoteDeviceId: string | null,
  appendRemoteAccessDeviceId: (url: string, deviceId?: string | null) => string,
  rootAgentId?: string | null
): { uri: string; requiresAuthHeaders: boolean } | null => {
  if (option.kind !== 'reference') {
    return null;
  }

  const rawLogo = option.companyLogoUrl?.trim() || '';
  const remoteAccessOrigin = remoteAccessApiUrl.replace(/\/remote-access\/api\/?$/i, '');
  if (rawLogo) {
    if (/^https?:\/\//i.test(rawLogo) || rawLogo.startsWith('/')) {
      try {
        const resolvedLogoUrl = new URL(rawLogo, remoteAccessOrigin).toString();
        const resolved = new URL(resolvedLogoUrl);
        const remoteOrigin = new URL(remoteAccessOrigin).origin;
        const isProtectedRemoteLogo =
          resolved.origin === remoteOrigin &&
          /\/(?:remote-access\/api\/)?workspaces\/[^/]+\/icon$/i.test(resolved.pathname);
        return {
          uri: isProtectedRemoteLogo
            ? appendRemoteAccessDeviceId(resolvedLogoUrl, activeRemoteDeviceId)
            : resolvedLogoUrl,
          requiresAuthHeaders: isProtectedRemoteLogo,
        };
      } catch {
        // Fall through to the generated workspace icon URL.
      }
    }
    const normalizedAssetPath = normalizeWorkspaceBrandingAssetPath(rawLogo);
    if (normalizedAssetPath) {
      try {
        const assetPath = buildWorkspaceReferenceAssetPath(option.id, normalizedAssetPath, {
          ...(rootAgentId?.trim() ? { agentId: rootAgentId.trim() } : {}),
        });
        return {
          uri: appendRemoteAccessDeviceId(
            new URL(assetPath, remoteAccessOrigin).toString(),
            activeRemoteDeviceId
          ),
          requiresAuthHeaders: true,
        };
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

  return {
    uri: appendRemoteAccessDeviceId(iconUrl, activeRemoteDeviceId),
    requiresAuthHeaders: true,
  };
};

const resolveManagedWorkspaceIds = (device: RemoteDesktopDevice | null): string[] => {
  if (!Array.isArray(device?.managedWorkspaces)) {
    return [];
  }
  return Array.from(
    new Set(
      device.managedWorkspaces
        .map(workspace =>
          typeof workspace.workspaceId === 'string' ? workspace.workspaceId.trim() : ''
        )
        .filter(workspaceId => workspaceId.length > 0)
    )
  );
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
      if (hasStoredRemoteSessionForDevice(remoteSessionByDevice, deviceId)) {
        linked[deviceId] = true;
      }
    }
    return linked;
  }, [remoteSessionByDevice]);
  const activeRemoteDeviceName = useMemo(() => {
    const activeId = activeRemoteDeviceId?.trim();
    if (!activeId) {
      return null;
    }
    const activeDevice = remoteDevices.find(
      (device: RemoteDesktopDevice) => device.deviceId === activeId
    );
    return normalizeMobileDeviceName(activeDevice?.deviceName);
  }, [activeRemoteDeviceId, remoteDevices]);
  const currentComputerNameLoading = useMemo(() => {
    const activeId = activeRemoteDeviceId?.trim();
    if (!activeId || activeRemoteDeviceName) {
      return false;
    }
    const activeDevice = remoteDevices.find(
      (device: RemoteDesktopDevice) => device.deviceId === activeId
    );
    return remoteDevicesLoading || !activeDevice;
  }, [activeRemoteDeviceId, activeRemoteDeviceName, remoteDevices, remoteDevicesLoading]);
  const unifiedRemoteDevices = useMemo(() => {
    const byId = new Map<string, RemoteDesktopDevice>();

    for (const device of remoteDevices) {
      if (device?.deviceId) {
        byId.set(device.deviceId, {
          ...device,
          deviceName: normalizeMobileDeviceName(device.deviceName) ?? device.deviceId,
        });
      }
    }

    const orderedDevices = Array.from(byId.values());
    return orderedDevices;
  }, [remoteDevices]);
  const unlinkedRemoteDevices = useMemo(
    () =>
      unifiedRemoteDevices.filter(
        device => !hasStoredRemoteSessionForDevice(remoteSessionByDevice, device.deviceId)
      ),
    [remoteSessionByDevice, unifiedRemoteDevices]
  );
  const devicePickerDevices = useMemo(
    () => (devicePickerMode === 'add' ? unlinkedRemoteDevices : unifiedRemoteDevices),
    [devicePickerMode, unifiedRemoteDevices, unlinkedRemoteDevices]
  );
  const currentComputerName = activeRemoteDeviceName;
  const activeRemoteDevice = useMemo(() => {
    const activeId = typeof activeRemoteDeviceId === 'string' ? activeRemoteDeviceId.trim() : '';
    if (!activeId) {
      return null;
    }
    return unifiedRemoteDevices.find(device => device.deviceId === activeId) ?? null;
  }, [activeRemoteDeviceId, unifiedRemoteDevices]);
  const activeManagedWorkspaceIds = useMemo(
    () => resolveManagedWorkspaceIds(activeRemoteDevice),
    [activeRemoteDevice]
  );
  const activeManagedWorkspaceSignature = activeManagedWorkspaceIds.join('|');
  const activeManagedWorkspaceIdSet = useMemo(
    () =>
      activeManagedWorkspaceSignature.length > 0
        ? new Set(activeManagedWorkspaceSignature.split('|').filter(Boolean))
        : null,
    [activeManagedWorkspaceSignature]
  );
  const hasLoadedManagedWorkspaceOption = useMemo(
    () =>
      Boolean(
        activeManagedWorkspaceIdSet &&
        chatLandingAglitOptions.some((option: any) => activeManagedWorkspaceIdSet.has(option.id))
      ),
    [activeManagedWorkspaceIdSet, chatLandingAglitOptions]
  );
  const activeWorkspaceDataLoading = useMemo(() => {
    const activeId = typeof activeRemoteDeviceId === 'string' ? activeRemoteDeviceId.trim() : '';
    if (!activeId) {
      return false;
    }
    if (remoteDevicesLoading || !activeRemoteDevice) {
      return true;
    }
    if (activeManagedWorkspaceIdSet && !hasLoadedManagedWorkspaceOption) {
      return true;
    }
    return false;
  }, [
    activeManagedWorkspaceIdSet,
    activeRemoteDevice,
    activeRemoteDeviceId,
    hasLoadedManagedWorkspaceOption,
    remoteDevicesLoading,
  ]);

  const chatLandingPickerSections = useMemo(
    () =>
      activeWorkspaceDataLoading
        ? []
        : chatLandingAglitSections
            .map((section: any) => ({
              key: section.key,
              label: section.label,
              options: section.options
                .filter((option: any) => {
                  if (!activeManagedWorkspaceIdSet || !hasLoadedManagedWorkspaceOption) {
                    return true;
                  }
                  const optionId = typeof option?.id === 'string' ? option.id.trim() : '';
                  return optionId.length > 0 && activeManagedWorkspaceIdSet.has(optionId);
                })
                .map((option: any) => ({
                  id: option.id,
                  title: option.scopeLabel ?? 'Personal',
                  subtitle: option.primaryLabel ?? option.label,
                  kind: option.kind,
                  logoSource: (() => {
                    if (showAnywhereAccessDialog) {
                      return null;
                    }
                    const logo = resolveChatLandingWorkspaceLogoUri(
                      option,
                      remoteAccessApiUrl,
                      activeRemoteDeviceId,
                      appendRemoteAccessDeviceId,
                      rootAgentId
                    );
                    if (!logo) {
                      return null;
                    }
                    return {
                      uri: logo.uri,
                      ...(logo.requiresAuthHeaders
                        ? { headers: chatLandingPreviewImageHeaders }
                        : {}),
                    } as ImageSourcePropType;
                  })(),
                })),
            }))
            .filter((section: any) => section.options.length > 0),
    [
      activeRemoteDeviceId,
      activeManagedWorkspaceIdSet,
      activeWorkspaceDataLoading,
      appendRemoteAccessDeviceId,
      chatLandingAglitSections,
      chatLandingPreviewImageHeaders,
      hasLoadedManagedWorkspaceOption,
      remoteAccessApiUrl,
      rootAgentId,
      resolveChatLandingWorkspaceLogoUri,
      showAnywhereAccessDialog,
    ]
  );
  const chatLandingTopBarLogo = useMemo(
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
    if (showAnywhereAccessDialog || activeWorkspaceDataLoading) {
      return require('../assets/icon-trimmed.png');
    }
    if (!chatLandingTopBarLogo) {
      return require('../assets/icon-trimmed.png');
    }
    return {
      uri: chatLandingTopBarLogo.uri,
      ...(chatLandingTopBarLogo.requiresAuthHeaders
        ? { headers: chatLandingPreviewImageHeaders }
        : {}),
    };
  }, [
    activeWorkspaceDataLoading,
    chatLandingPreviewImageHeaders,
    chatLandingTopBarLogo,
    showAnywhereAccessDialog,
  ]);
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
    !activeWorkspaceDataLoading &&
    !chatLandingTopBarLogo?.uri &&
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
      if (activeManagedWorkspaceIdSet && !activeManagedWorkspaceIdSet.has(option.id)) {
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
      activeManagedWorkspaceIdSet,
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

  useEffect(() => {
    if (
      !activeManagedWorkspaceIdSet ||
      activeManagedWorkspaceSignature.length === 0 ||
      !hasLoadedManagedWorkspaceOption
    ) {
      return;
    }
    const currentWorkspaceId =
      typeof selectedWorkspaceId === 'string' && selectedWorkspaceId.trim().length > 0
        ? selectedWorkspaceId.trim()
        : selectedWorkspaceIdRef?.current?.trim();
    if (currentWorkspaceId && activeManagedWorkspaceIdSet.has(currentWorkspaceId)) {
      return;
    }

    const nextOption = chatLandingAglitOptions.find((option: any) =>
      activeManagedWorkspaceIdSet.has(option.id)
    );
    if (!nextOption?.id) {
      return;
    }
    const nextWorkspaceId = nextOption.id;
    if (
      selectedWorkspaceId === nextWorkspaceId &&
      selectedWorkspaceIdRef?.current === nextWorkspaceId
    ) {
      return;
    }
    hasUserSelectedWorkspaceRef.current = true;
    if (selectedWorkspaceIdRef) {
      selectedWorkspaceIdRef.current = nextWorkspaceId;
    }
    setSelectedWorkspaceId(nextWorkspaceId);
    setSelectedHomeScopeValue(buildHomeScopeValueForChatLandingAglit(nextOption));
    void loadAgents?.();
    void loadChats?.(chatFetchLimit, { reset: true });
    void loadTasks?.();
    void loadHomeReferences?.();
  }, [
    activeManagedWorkspaceIdSet,
    activeManagedWorkspaceSignature,
    buildHomeScopeValueForChatLandingAglit,
    chatFetchLimit,
    chatLandingAglitOptions,
    hasUserSelectedWorkspaceRef,
    hasLoadedManagedWorkspaceOption,
    loadAgents,
    loadChats,
    loadHomeReferences,
    loadTasks,
    selectedWorkspaceId,
    selectedWorkspaceIdRef,
    setSelectedHomeScopeValue,
    setSelectedWorkspaceId,
  ]);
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
      currentComputerNameLoading: currentComputerNameLoading || activeWorkspaceDataLoading,
      workspacesLoading: activeWorkspaceDataLoading,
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
    activeWorkspaceDataLoading,
    chatLandingPickerSections,
    currentComputerName,
    currentComputerNameLoading,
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
    currentComputerNameLoading,
    chatLandingPickerSections,
    activeWorkspaceDataLoading,
    chatLandingTopBarLogoUri: activeWorkspaceDataLoading
      ? null
      : (chatLandingTopBarLogo?.uri ?? null),
    chatLandingTopBarLogoSource,
    chatLandingTopBarUsesPersonalIcon,
    handleSelectChatLandingAglit,
    openWorkspaceComputerPicker,
  };
}
