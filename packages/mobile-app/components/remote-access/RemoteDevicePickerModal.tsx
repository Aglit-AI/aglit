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

import { ChevronRight, X } from 'lucide-react-native';

import { MobileAppModal } from '../common/MobileAppModal';
import { DevicePlatformBrandIcon } from '../icons/DevicePlatformBrandIcon';

const DEVICE_SWIPE_ACTION_WIDTH = 86;

export type RemoteDevicePickerEntry = {
  deviceId: string;
  deviceName: string;
  platform?: 'mac' | 'win' | 'linux';
  registrationType?: 'personal' | 'shared' | 'managed';
  shared?: boolean;
};

const renderDevicePlatformIcon = (platform: RemoteDevicePickerEntry['platform'], color: string) => {
  return <DevicePlatformBrandIcon platform={platform} size={17} color={color} />;
};

type DeviceSwipeRowProps = {
  device: RemoteDevicePickerEntry;
  isLinked: boolean;
  onPress: () => void;
  onDelete?: () => void;
  allowSwipe?: boolean;
  isDeleting?: boolean;
  styles: any;
};

const DeviceSwipeRow = ({
  device,
  isLinked,
  onPress,
  onDelete,
  allowSwipe,
  isDeleting,
  styles,
}: DeviceSwipeRowProps): React.JSX.Element => {
  const translateX = useRef(new Animated.Value(0)).current;
  const [isOpen, setIsOpen] = useState(false);
  const isPersonalDevice =
    device.registrationType === 'personal' ||
    (!device.registrationType && device.shared !== true);
  const isSwipeEnabled = !!allowSwipe && !!onDelete && isPersonalDevice;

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
            disabled={isDeleting}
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
          style={[styles.devicePickerItem, isDeleting && styles.devicePickerItemDisabled]}
          onPress={handlePress}
          disabled={isDeleting}
        >
          <View style={styles.devicePickerItemText}>
            <View style={styles.devicePickerItemTitleRow}>
              {renderDevicePlatformIcon(device.platform, '#7dd3fc')}
              <Text style={styles.devicePickerItemTitle}>{device.deviceName}</Text>
            </View>
            <Text style={styles.devicePickerItemSubtitle}>
              {isLinked ? 'Connected' : 'Not connected yet'}
            </Text>
          </View>
          <ChevronRight size={16} color="#94a3b8" strokeWidth={2.2} />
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
  onClose: () => void;
  onPressDevice: (device: RemoteDevicePickerEntry, isLinked: boolean) => void;
  onDeleteDevice: (deviceId: string) => void;
  onOpenComputerSetup: () => void;
  styles: any;
  landscapeOnly?: boolean;
};

export function RemoteDevicePickerModal({
  visible,
  mode,
  devices,
  remoteDevicesLoading,
  linkedDeviceIds,
  deletingRemoteDeviceIds,
  onClose,
  onPressDevice,
  onDeleteDevice,
  onOpenComputerSetup,
  styles,
  landscapeOnly = false,
}: RemoteDevicePickerModalProps): React.JSX.Element {
  const allowDelete = mode === 'switch';
  const deviceSections = useMemo(() => {
    const getSectionKey = (device: RemoteDevicePickerEntry) => {
      if (device.registrationType === 'managed') return 'managed';
      if (device.registrationType === 'shared' || device.shared === true) return 'shared';
      return 'personal';
    };
    const sections = [
      { key: 'personal', label: 'Personal Devices' },
      { key: 'shared', label: 'Shared Devices' },
      { key: 'managed', label: 'Managed Devices' },
    ];
    return sections
      .map(section => ({
        ...section,
        devices: devices.filter(device => getSectionKey(device) === section.key),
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
                <Text style={styles.devicePickerTitle}>Switch to another desktop</Text>
                <TouchableOpacity style={styles.menuCloseButton} onPress={onClose}>
                  <X size={20} color="#94a3b8" strokeWidth={2.2} />
                </TouchableOpacity>
              </View>

              {remoteDevicesLoading ? (
                <View style={styles.devicePickerEmpty}>
                  <ActivityIndicator size="small" color="#38bdf8" />
                  <Text style={styles.devicePickerEmptyText}>Loading devices…</Text>
                </View>
              ) : devices.length === 0 ? (
                <View style={styles.devicePickerEmpty}>
                  <Text style={styles.devicePickerEmptyText}>No desktops registered.</Text>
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
