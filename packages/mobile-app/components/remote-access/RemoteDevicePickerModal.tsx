import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  PanResponder,
  ScrollView,
  Text,
  TouchableOpacity,
  TouchableWithoutFeedback,
  View,
} from 'react-native';

import { ChevronRight, Trash2, WifiOff, X } from 'lucide-react-native';

import { isRemoteDesktopDeviceUnavailable } from '../../remote-access/deviceSessionSelection';
import { MobileAppModal } from '../common/MobileAppModal';
import { DevicePlatformBrandIcon } from '../icons/DevicePlatformBrandIcon';

const DEVICE_SWIPE_ACTION_WIDTH = 86;

export type RemoteDevicePickerEntry = {
  deviceId: string;
  deviceName: string;
  platform?: 'mac' | 'win' | 'linux';
  enabled?: boolean;
  isHealthy?: boolean;
  registrationType?: 'personal' | 'shared' | 'managed';
  shared?: boolean;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  tags?: string[];
  registeredAt?: string;
  lastSeen?: string;
  lastUpdated?: string;
  specs?: {
    architecture?: string;
    osVersion?: string;
    cpuModel?: string;
    cpuCores?: number;
    memoryGb?: number;
    storageGb?: number;
  };
};

const renderDevicePlatformIcon = (platform: RemoteDevicePickerEntry['platform'], color: string) => {
  return <DevicePlatformBrandIcon platform={platform} size={17} color={color} />;
};

const formatDeviceLastSeen = (value: string | undefined): string | null => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return null;
  }
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    return null;
  }
  const diffMinutes = Math.max(0, Math.round((Date.now() - timestamp) / 60000));
  if (diffMinutes < 2) {
    return 'Seen just now';
  }
  if (diffMinutes < 60) {
    return `Seen ${diffMinutes}m ago`;
  }
  const diffHours = Math.round(diffMinutes / 60);
  if (diffHours < 24) {
    return `Seen ${diffHours}h ago`;
  }
  return `Seen ${new Date(timestamp).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  })}`;
};

const toDeviceStatusLine = (device: RemoteDevicePickerEntry, isLinked: boolean): string => {
  if (isRemoteDesktopDeviceUnavailable(device)) {
    const lastSeen = formatDeviceLastSeen(device.lastSeen);
    return lastSeen ? `Unavailable • ${lastSeen}` : 'Unavailable';
  }
  return formatDeviceLastSeen(device.lastSeen) || (isLinked ? 'Connected' : 'Not connected yet');
};

const formatDeviceSpecsLine = (device: RemoteDevicePickerEntry): string | null => {
  const parts: string[] = [];
  const osLabel =
    device.platform === 'mac' ? 'macOS' : device.platform === 'win' ? 'Windows' : 'Linux';
  const osVersion = device.specs?.osVersion?.trim();
  if (device.platform) {
    parts.push(osVersion ? `${osLabel} ${osVersion}` : osLabel);
  }
  if (device.specs?.architecture) {
    parts.push(device.specs.architecture);
  }
  return parts.length > 0 ? parts.join(' • ') : null;
};

const formatDeviceHardwareLine = (device: RemoteDevicePickerEntry): string | null => {
  const parts: string[] = [];
  if (typeof device.specs?.memoryGb === 'number' && device.specs.memoryGb > 0) {
    parts.push(`${device.specs.memoryGb} GB RAM`);
  }
  if (typeof device.specs?.storageGb === 'number' && device.specs.storageGb > 0) {
    parts.push(`${device.specs.storageGb} GB storage`);
  }
  if (typeof device.specs?.cpuCores === 'number' && device.specs.cpuCores > 0) {
    parts.push(`${device.specs.cpuCores} CPU cores`);
  }
  return parts.length > 0 ? parts.join(' • ') : null;
};

type DeviceScopeSectionKey = 'demo' | 'company' | 'organization' | 'team' | 'personal';

const getDeviceScopeSectionKey = (device: RemoteDevicePickerEntry): DeviceScopeSectionKey => {
  const normalizedName = device.deviceName.trim().toLowerCase();
  if (
    normalizedName === 'demo mac' ||
    normalizedName === 'demo windows' ||
    normalizedName === 'demo linux' ||
    normalizedName.startsWith('demo ')
  ) {
    return 'demo';
  }
  if (device.scopeType === 'team' || device.teamId) {
    return 'team';
  }
  if (device.scopeType === 'organization' || device.organizationId) {
    return 'organization';
  }
  if (
    device.scopeType === 'company' ||
    device.companyId ||
    device.registrationType === 'shared' ||
    device.registrationType === 'managed' ||
    device.shared === true
  ) {
    return 'company';
  }
  return 'personal';
};

type DeviceSwipeRowProps = {
  device: RemoteDevicePickerEntry;
  isLinked: boolean;
  onPress: () => void;
  onDelete?: () => void;
  allowSwipe?: boolean;
  isDeleting?: boolean;
  isSelecting?: boolean;
  isSelectionInProgress?: boolean;
  styles: any;
};

const DeviceSwipeRow = ({
  device,
  isLinked,
  onPress,
  onDelete,
  allowSwipe,
  isDeleting,
  isSelecting,
  isSelectionInProgress,
  styles,
}: DeviceSwipeRowProps): React.JSX.Element => {
  const translateX = useRef(new Animated.Value(0)).current;
  const [isOpen, setIsOpen] = useState(false);
  const isPersonalDevice =
    device.registrationType === 'personal' || (!device.registrationType && device.shared !== true);
  const canDelete = !!allowSwipe && !!onDelete && isPersonalDevice;
  const isSwipeEnabled = canDelete && !isSelectionInProgress;
  const isRowDisabled = !!isDeleting || !!isSelectionInProgress;

  const animateTo = useCallback(
    (value: number) => {
      Animated.timing(translateX, {
        toValue: value,
        duration: 180,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start(() => setIsOpen(value !== 0));
    },
    [translateX]
  );

  const closeRow = useCallback(() => {
    animateTo(0);
  }, [animateTo]);

  const openRow = useCallback(() => {
    animateTo(-DEVICE_SWIPE_ACTION_WIDTH);
  }, [animateTo]);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, gesture) =>
          isSwipeEnabled && Math.abs(gesture.dx) > 6 && Math.abs(gesture.dx) > Math.abs(gesture.dy),
        onPanResponderMove: (_, gesture) => {
          if (!isSwipeEnabled) {
            return;
          }
          const nextX = Math.min(0, Math.max(-DEVICE_SWIPE_ACTION_WIDTH, gesture.dx));
          translateX.setValue(nextX);
        },
        onPanResponderRelease: (_, gesture) => {
          if (!isSwipeEnabled) {
            return;
          }
          if (gesture.dx < -DEVICE_SWIPE_ACTION_WIDTH / 2) {
            openRow();
          } else {
            closeRow();
          }
        },
        onPanResponderTerminate: () => {
          if (isSwipeEnabled) {
            closeRow();
          }
        },
      }),
    [closeRow, isSwipeEnabled, openRow, translateX]
  );

  const handlePress = () => {
    if (isOpen) {
      closeRow();
      return;
    }
    onPress();
  };

  const handleDelete = () => {
    closeRow();
    onDelete?.();
  };

  const actionOpacity = translateX.interpolate({
    inputRange: [-DEVICE_SWIPE_ACTION_WIDTH, -8, 0],
    outputRange: [1, 0.2, 0],
    extrapolate: 'clamp',
  });

  return (
    <View style={styles.deviceSwipeRow}>
      {isSwipeEnabled ? (
        <Animated.View style={[styles.deviceSwipeAction, { opacity: actionOpacity }]}>
          <TouchableOpacity
            style={styles.deviceSwipeDeleteButton}
            onPress={handleDelete}
            disabled={isDeleting || isSelectionInProgress}
          >
            {isDeleting ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <Text style={styles.deviceSwipeDeleteText}>Delete</Text>
            )}
          </TouchableOpacity>
        </Animated.View>
      ) : null}
      <Animated.View
        style={[styles.deviceSwipeContent, { transform: [{ translateX }] }]}
        {...(isSwipeEnabled ? panResponder.panHandlers : {})}
      >
        <TouchableOpacity
          style={[styles.devicePickerItem, isRowDisabled && styles.devicePickerItemDisabled]}
          onPress={handlePress}
          disabled={isRowDisabled}
        >
          <View style={styles.devicePickerItemText}>
            <View style={styles.devicePickerItemTitleRow}>
              <View style={styles.devicePickerPlatformIcon}>
                {renderDevicePlatformIcon(
                  device.platform,
                  isRemoteDesktopDeviceUnavailable(device) ? '#94a3b8' : '#7dd3fc'
                )}
              </View>
              <Text style={styles.devicePickerItemTitle}>{device.deviceName}</Text>
            </View>
            {formatDeviceSpecsLine(device) ? (
              <Text style={styles.devicePickerItemMeta} numberOfLines={1}>
                {formatDeviceSpecsLine(device)}
              </Text>
            ) : null}
            {formatDeviceHardwareLine(device) ? (
              <Text style={styles.devicePickerItemMeta} numberOfLines={1}>
                {formatDeviceHardwareLine(device)}
              </Text>
            ) : null}
            <Text style={styles.devicePickerItemSubtitle}>
              {toDeviceStatusLine(device, isLinked)}
            </Text>
          </View>
          <View style={styles.devicePickerItemActions}>
            {isDeleting ? (
              <ActivityIndicator size="small" color="#fca5a5" />
            ) : canDelete ? (
              <TouchableOpacity
                style={[
                  styles.devicePickerDeleteIconButton,
                  isSelectionInProgress && styles.devicePickerDeleteIconButtonDisabled,
                ]}
                onPress={handleDelete}
                disabled={isSelectionInProgress}
                activeOpacity={0.78}
                accessibilityRole="button"
                accessibilityLabel={`Delete ${device.deviceName}`}
              >
                <Trash2
                  size={15}
                  color={isSelectionInProgress ? '#64748b' : '#fca5a5'}
                  strokeWidth={2.1}
                />
              </TouchableOpacity>
            ) : null}
            {isSelecting ? (
              <ActivityIndicator size="small" color="#38bdf8" />
            ) : (
              <ChevronRight size={16} color="#94a3b8" strokeWidth={2.2} />
            )}
          </View>
        </TouchableOpacity>
      </Animated.View>
    </View>
  );
};

type RemoteDevicePickerModalProps = {
  visible: boolean;
  mode: 'add' | 'switch';
  devices: RemoteDevicePickerEntry[];
  remoteDevicesLoading: boolean;
  linkedDeviceIds: Record<string, boolean>;
  deletingRemoteDeviceIds: Record<string, boolean>;
  selectingRemoteDeviceId: string | null;
  onClose: () => void;
  onPressDevice: (device: RemoteDevicePickerEntry, isLinked: boolean) => void;
  onDeleteDevice: (deviceId: string) => void;
  onOpenComputerSetup: () => void;
  styles: any;
  landscapeOnly?: boolean;
};

type UnavailableDeviceDialogProps = {
  visible: boolean;
  deviceName: string | null;
  message: string | null;
  onClose: () => void;
  styles: any;
  landscapeOnly?: boolean;
};

export function UnavailableDeviceDialog({
  visible,
  deviceName,
  message,
  onClose,
  styles,
  landscapeOnly = false,
}: UnavailableDeviceDialogProps): React.JSX.Element | null {
  if (!visible) {
    return null;
  }

  return (
    <MobileAppModal
      visible
      transparent
      animationType="fade"
      onRequestClose={onClose}
      landscapeOnly={landscapeOnly}
    >
      <TouchableWithoutFeedback onPress={onClose}>
        <View style={styles.modalOverlay}>
          <TouchableWithoutFeedback>
            <View style={styles.confirmDialog}>
              <View style={styles.deviceUnavailableIcon}>
                <WifiOff size={18} color="#fbbf24" strokeWidth={2.2} />
              </View>
              <Text style={styles.confirmDialogTitle}>Computer unavailable</Text>
              <Text style={styles.confirmDialogMessage}>
                {deviceName
                  ? `${deviceName} is unavailable right now.`
                  : 'This computer is unavailable right now.'}
                {'\n\n'}
                {message ||
                  'Open Aglit AI on that computer and make sure Anywhere Access is enabled, then try again.'}
              </Text>
              <View style={styles.confirmDialogActions}>
                <TouchableOpacity style={styles.confirmDialogConfirmButton} onPress={onClose}>
                  <Text style={styles.confirmDialogConfirmText}>Got it</Text>
                </TouchableOpacity>
              </View>
            </View>
          </TouchableWithoutFeedback>
        </View>
      </TouchableWithoutFeedback>
    </MobileAppModal>
  );
}

export function RemoteDevicePickerModal({
  visible,
  mode,
  devices,
  remoteDevicesLoading,
  linkedDeviceIds,
  deletingRemoteDeviceIds,
  selectingRemoteDeviceId,
  onClose,
  onPressDevice,
  onDeleteDevice,
  onOpenComputerSetup,
  styles,
  landscapeOnly = false,
}: RemoteDevicePickerModalProps): React.JSX.Element {
  const allowDelete = mode === 'switch' || mode === 'add';
  const deviceSections = useMemo(() => {
    const sections = [
      { key: 'demo', label: 'Demo' },
      { key: 'company', label: 'Company' },
      { key: 'organization', label: 'Org' },
      { key: 'team', label: 'Team ID' },
      { key: 'personal', label: 'Personal' },
    ];
    return sections
      .map(section => ({
        ...section,
        devices: devices.filter(device => getDeviceScopeSectionKey(device) === section.key),
      }))
      .filter(section => section.devices.length > 0);
  }, [devices]);

  return (
    <MobileAppModal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      landscapeOnly={landscapeOnly}
    >
      <TouchableWithoutFeedback onPress={onClose}>
        <View style={styles.modalOverlay}>
          <TouchableWithoutFeedback>
            <View style={styles.devicePickerContainer}>
              <View style={styles.devicePickerHeader}>
                <Text style={styles.devicePickerTitle}>Switch to another computer</Text>
                <TouchableOpacity style={styles.menuCloseButton} onPress={onClose}>
                  <X size={20} color="#94a3b8" strokeWidth={2.2} />
                </TouchableOpacity>
              </View>

              {remoteDevicesLoading ? (
                <View style={styles.devicePickerEmpty}>
                  <ActivityIndicator size="small" color="#38bdf8" />
                  <Text style={styles.devicePickerEmptyText}>Loading computers…</Text>
                </View>
              ) : devices.length === 0 ? (
                <View style={styles.devicePickerEmpty}>
                  <Text style={styles.devicePickerEmptyText}>No computers registered.</Text>
                  <TouchableOpacity
                    style={styles.devicePickerEmptyLinkButton}
                    onPress={onOpenComputerSetup}
                    activeOpacity={0.82}
                  >
                    <Text style={styles.devicePickerEmptyLink}>Tap here to set one up.</Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <ScrollView
                  style={styles.devicePickerList}
                  contentContainerStyle={styles.devicePickerListContent}
                  showsVerticalScrollIndicator={false}
                >
                  {deviceSections.map(section => (
                    <View key={section.key} style={styles.devicePickerSection}>
                      <Text style={styles.devicePickerSectionTitle}>{section.label}</Text>
                      {section.devices.map(device => {
                        const isLinked = !!linkedDeviceIds[device.deviceId];
                        return (
                          <DeviceSwipeRow
                            key={device.deviceId}
                            device={device}
                            isLinked={isLinked}
                            allowSwipe={allowDelete}
                            isDeleting={!!deletingRemoteDeviceIds[device.deviceId]}
                            isSelecting={selectingRemoteDeviceId === device.deviceId}
                            isSelectionInProgress={!!selectingRemoteDeviceId}
                            onPress={() => onPressDevice(device, isLinked)}
                            onDelete={
                              allowDelete
                                ? () => {
                                    onDeleteDevice(device.deviceId);
                                  }
                                : undefined
                            }
                            styles={styles}
                          />
                        );
                      })}
                    </View>
                  ))}
                </ScrollView>
              )}
            </View>
          </TouchableWithoutFeedback>
        </View>
      </TouchableWithoutFeedback>
    </MobileAppModal>
  );
}
