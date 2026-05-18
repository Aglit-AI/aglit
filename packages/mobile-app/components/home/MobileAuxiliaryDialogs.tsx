import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  SafeAreaView,
  ScrollView,
  Text,
  TouchableOpacity,
  TouchableWithoutFeedback,
  View,
} from 'react-native';
import { WebView } from 'react-native-webview';

import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  User,
  X,
} from 'lucide-react-native';

import { MobileAppModal } from '../common/MobileAppModal';
import { DevicePlatformBrandIcon } from '../icons/DevicePlatformBrandIcon';

type PickerSection = {
  key: string;
  label: string;
  options: Array<{
    id: string;
    title: string;
    subtitle: string;
    kind?: 'default' | 'reference';
    logoSource?: any;
  }>;
};

type ChatLandingPickerTab = 'workspaces' | 'computers';

type PickerDevice = {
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

const DEVICE_OFFLINE_AFTER_MS = 5 * 60 * 1000;

const renderDevicePlatformIcon = (platform: PickerDevice['platform'], color: string) => {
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
  if (diffMinutes < 2) return 'Seen just now';
  if (diffMinutes < 60) return `Seen ${diffMinutes}m ago`;
  const diffHours = Math.round(diffMinutes / 60);
  if (diffHours < 24) return `Seen ${diffHours}h ago`;
  return `Seen ${new Date(timestamp).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  })}`;
};

const formatDeviceSpecsLine = (device: PickerDevice): string | null => {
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

const formatDeviceHardwareLine = (device: PickerDevice): string | null => {
  const parts: string[] = [];
  if (typeof device.specs?.memoryGb === 'number' && device.specs.memoryGb > 0) {
    parts.push(`${device.specs.memoryGb} GB RAM`);
  }
  if (typeof device.specs?.storageGb === 'number' && device.specs.storageGb > 0) {
    parts.push(`${device.specs.storageGb} GB storage`);
  }
  return parts.length > 0 ? parts.join(' • ') : null;
};

const isDeviceOffline = (device: PickerDevice): boolean => {
  if (device.enabled === false || device.isHealthy === false) {
    return true;
  }
  if (
    device.isHealthy === true ||
    device.registrationType === 'managed' ||
    device.tags?.includes('device:managed') === true ||
    typeof device.lastSeen !== 'string'
  ) {
    return false;
  }
  const timestamp = Date.parse(device.lastSeen);
  return Number.isFinite(timestamp) && Date.now() - timestamp > DEVICE_OFFLINE_AFTER_MS;
};

const toDeviceStatusLine = (device: PickerDevice, isLinked: boolean): string => {
  if (isDeviceOffline(device)) {
    const lastSeen = formatDeviceLastSeen(device.lastSeen);
    return lastSeen ? `Offline • ${lastSeen}` : 'Offline';
  }
  return formatDeviceLastSeen(device.lastSeen) || (isLinked ? 'Connected' : 'Not connected yet');
};

type DeviceScopeSectionKey = 'company' | 'organization' | 'team' | 'personal';

const getDeviceScopeSectionKey = (device: PickerDevice): DeviceScopeSectionKey => {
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

type ApprovalItem = {
  sessionId: string;
  agentId: string;
  agentName: string;
  title: string;
};

export function ChatLandingAglitPickerModal({
  visible,
  styles,
  refreshing,
  sections,
  selectedId,
  tab,
  onTabChange,
  devices,
  remoteDevicesLoading,
  activeDeviceId,
  linkedDeviceIds,
  currentComputerName,
  onClose,
  onRefresh,
  onSelect,
  onSelectDevice,
  onOpenComputerSetup,
  landscapeOnly = false,
}: {
  visible: boolean;
  styles: Record<string, any>;
  refreshing: boolean;
  sections: PickerSection[];
  selectedId: string;
  tab: ChatLandingPickerTab;
  onTabChange: (tab: ChatLandingPickerTab) => void;
  devices: PickerDevice[];
  remoteDevicesLoading: boolean;
  activeDeviceId: string | null;
  linkedDeviceIds: Record<string, boolean>;
  currentComputerName: string | null;
  onClose: () => void;
  onRefresh: () => void;
  onSelect: (id: string) => void;
  onSelectDevice: (device: PickerDevice, isLinked: boolean) => void | Promise<boolean>;
  onOpenComputerSetup: () => void;
  landscapeOnly?: boolean;
}) {
  const isWorkspaceTab = tab === 'workspaces';
  const sectionSignature = useMemo(
    () =>
      sections
        .map(section => `${section.key}:${section.options.map(option => option.id).join(',')}`)
        .join('|'),
    [sections]
  );
  const [pendingComputerName, setPendingComputerName] = useState<string | null>(null);
  const [switchingDeviceId, setSwitchingDeviceId] = useState<string | null>(null);
  const [switchingSectionSignature, setSwitchingSectionSignature] = useState<string>('');

  useEffect(() => {
    if (!visible) {
      setPendingComputerName(null);
      setSwitchingDeviceId(null);
      setSwitchingSectionSignature('');
      return;
    }
    if (!switchingDeviceId) {
      setPendingComputerName(null);
    }
  }, [switchingDeviceId, visible]);

  useEffect(() => {
    if (!switchingDeviceId) {
      return;
    }
    if (sectionSignature !== switchingSectionSignature) {
      setSwitchingDeviceId(null);
      setSwitchingSectionSignature('');
      return;
    }
    const timeout = setTimeout(() => {
      setSwitchingDeviceId(null);
      setSwitchingSectionSignature('');
    }, 900);
    return () => clearTimeout(timeout);
  }, [sectionSignature, switchingDeviceId, switchingSectionSignature]);

  const selectedComputerName = pendingComputerName ?? currentComputerName;
  const hasSelectedComputer = Boolean(pendingComputerName || activeDeviceId);
  const workspaceLoading = Boolean(switchingDeviceId && isWorkspaceTab);
  const hasVisibleWorkspaceOptions = sections.some(section => section.options.length > 0);
  const deviceSections = useMemo(() => {
    const definitions: Array<{ key: DeviceScopeSectionKey; label: string }> = [
      { key: 'company', label: 'Company' },
      { key: 'organization', label: 'Org' },
      { key: 'team', label: 'Team ID' },
      { key: 'personal', label: 'Personal' },
    ];
    return definitions
      .map(definition => ({
        ...definition,
        devices: devices.filter(device => getDeviceScopeSectionKey(device) === definition.key),
      }))
      .filter(section => section.devices.length > 0);
  }, [devices]);
  const tabSubtitle = isWorkspaceTab
    ? selectedComputerName
      ? `Choose a workspace on ${selectedComputerName}.`
      : 'Select a computer first to view its workspaces.'
    : 'Choose a computer, then pick one of its workspaces.';

  if (!visible) {
    return null;
  }

  return (
    <MobileAppModal
      transparent
      animationType="fade"
      visible
      onRequestClose={onClose}
      landscapeOnly={landscapeOnly}
    >
      <TouchableWithoutFeedback onPress={onClose}>
        <View style={styles.chatLandingPickerOverlay}>
          <TouchableWithoutFeedback>
            <View style={styles.chatLandingPickerSheet}>
              <View style={styles.chatLandingPickerHeader}>
                <View style={styles.chatLandingPickerHeaderText}>
                  <Text style={styles.chatLandingPickerTitle}>Computer and workspace</Text>
                  <View style={styles.chatLandingPickerBreadcrumbRow}>
                    <TouchableOpacity
                      style={styles.chatLandingPickerBreadcrumbButton}
                      onPress={() => onTabChange('computers')}
                      activeOpacity={0.82}
                      accessibilityRole="button"
                      accessibilityLabel="Show all computers"
                    >
                      <Text
                        style={[
                          styles.chatLandingPickerBreadcrumbText,
                          !isWorkspaceTab && styles.chatLandingPickerBreadcrumbTextActive,
                        ]}
                      >
                        Computer
                      </Text>
                    </TouchableOpacity>
                    <ChevronRight
                      size={14}
                      color="#475569"
                      strokeWidth={2.1}
                      style={styles.chatLandingPickerBreadcrumbSeparator}
                    />
                    <TouchableOpacity
                      style={styles.chatLandingPickerBreadcrumbButton}
                      onPress={() => {
                        if (hasSelectedComputer) {
                          onTabChange('workspaces');
                        }
                      }}
                      disabled={!hasSelectedComputer}
                      activeOpacity={0.82}
                      accessibilityRole="button"
                      accessibilityLabel="Show workspaces for the selected computer"
                    >
                      <Text
                        style={[
                          styles.chatLandingPickerBreadcrumbText,
                          isWorkspaceTab && styles.chatLandingPickerBreadcrumbTextActive,
                          !hasSelectedComputer && styles.chatLandingPickerBreadcrumbTextDisabled,
                        ]}
                      >
                        Workspace
                      </Text>
                    </TouchableOpacity>
                  </View>
                  <Text style={styles.chatLandingPickerSubtitle}>{tabSubtitle}</Text>
                </View>
                {isWorkspaceTab ? (
                  <TouchableOpacity
                    style={[
                      styles.chatLandingPickerRefreshButton,
                      refreshing && styles.chatLandingPickerRefreshButtonDisabled,
                    ]}
                    onPress={onRefresh}
                    disabled={refreshing}
                    activeOpacity={0.82}
                    accessibilityRole="button"
                    accessibilityLabel="Refresh workspaces"
                  >
                    {refreshing ? (
                      <ActivityIndicator size="small" color="#7dd3fc" />
                    ) : (
                      <RefreshCw size={15} color="#7dd3fc" strokeWidth={2.1} />
                    )}
                  </TouchableOpacity>
                ) : null}
              </View>
              <ScrollView
                style={styles.chatLandingPickerList}
                contentContainerStyle={styles.chatLandingPickerListContent}
                showsVerticalScrollIndicator={false}
              >
                {isWorkspaceTab ? (
                  devices.length === 0 && !hasSelectedComputer && !hasVisibleWorkspaceOptions ? (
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
                  ) : !hasSelectedComputer && !hasVisibleWorkspaceOptions ? (
                    <View style={styles.devicePickerEmpty}>
                      <Text style={styles.devicePickerEmptyText}>
                        Select a computer to view its workspaces.
                      </Text>
                    </View>
                  ) : workspaceLoading ? (
                    <View style={styles.devicePickerEmpty}>
                      <ActivityIndicator size="small" color="#38bdf8" />
                      <Text style={styles.devicePickerEmptyText}>
                        Loading workspaces for {selectedComputerName || 'this computer'}…
                      </Text>
                    </View>
                  ) : sections.length === 0 ? (
                    <View style={styles.devicePickerEmpty}>
                      <Text style={styles.devicePickerEmptyText}>
                        No workspaces available for this computer.
                      </Text>
                    </View>
                  ) : (
                    sections.map(section => (
                      <View key={section.key} style={styles.chatLandingPickerSection}>
                        <Text style={styles.chatLandingPickerSectionLabel}>{section.label}</Text>
                        <View style={styles.chatLandingPickerSectionOptions}>
                          {section.options.map(option => {
                            const isSelected = option.id === selectedId;
                            return (
                              <TouchableOpacity
                                key={option.id}
                                style={[
                                  styles.chatLandingPickerOption,
                                  isSelected && styles.chatLandingPickerOptionActive,
                                ]}
                                onPress={() => onSelect(option.id)}
                                activeOpacity={0.88}
                              >
                                <View
                                  style={[
                                    styles.chatLandingPickerOptionBadge,
                                    isSelected && styles.chatLandingPickerOptionBadgeActive,
                                  ]}
                                >
                                  {option.kind === 'default' ? (
                                    <User size={15} color="#e0f2fe" strokeWidth={2.2} />
                                  ) : option.logoSource ? (
                                    <Image
                                      source={option.logoSource}
                                      style={styles.chatLandingPickerOptionBadgeImage}
                                      resizeMode="contain"
                                    />
                                  ) : (
                                    <View style={styles.chatLandingPickerOptionBadgeFallback} />
                                  )}
                                </View>
                                <View style={styles.chatLandingPickerOptionText}>
                                  <Text
                                    style={styles.chatLandingPickerOptionSubtitle}
                                    numberOfLines={1}
                                  >
                                    {option.title}
                                  </Text>
                                  <Text
                                    style={styles.chatLandingPickerOptionTitle}
                                    numberOfLines={1}
                                  >
                                    {option.subtitle}
                                  </Text>
                                </View>
                                {isSelected ? (
                                  <Check size={16} color="#38bdf8" strokeWidth={2.2} />
                                ) : null}
                              </TouchableOpacity>
                            );
                          })}
                        </View>
                      </View>
                    ))
                  )
                ) : null}
                {!isWorkspaceTab ? (
                  remoteDevicesLoading ? (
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
                    deviceSections.map(section => (
                      <View key={section.key} style={styles.chatLandingPickerSection}>
                        <Text style={styles.chatLandingPickerSectionLabel}>{section.label}</Text>
                        <View style={styles.chatLandingPickerSectionOptions}>
                          {section.devices.map(device => {
                            const isSelected =
                              device.deviceId === switchingDeviceId ||
                              device.deviceId === activeDeviceId;
                            const isLinked = !!linkedDeviceIds[device.deviceId];
                            const deviceLabel = device.deviceName?.trim() || 'Computer';
                            const specsLine = formatDeviceSpecsLine(device);
                            const hardwareLine = formatDeviceHardwareLine(device);
                            return (
                              <TouchableOpacity
                                key={device.deviceId}
                                style={[
                                  styles.chatLandingPickerOption,
                                  isSelected && styles.chatLandingPickerOptionActive,
                                ]}
                                onPress={() => {
                                  if (!isLinked) {
                                    onClose();
                                    void onSelectDevice(device, isLinked);
                                    return;
                                  }
                                  if (device.deviceId === activeDeviceId) {
                                    onTabChange('workspaces');
                                    return;
                                  }
                                  setPendingComputerName(deviceLabel);
                                  setSwitchingDeviceId(device.deviceId);
                                  setSwitchingSectionSignature(sectionSignature);
                                  onTabChange('workspaces');
                                  setTimeout(() => {
                                    setSwitchingDeviceId(current =>
                                      current === device.deviceId ? null : current
                                    );
                                    setSwitchingSectionSignature(current =>
                                      current === sectionSignature ? '' : current
                                    );
                                  }, 250);
                                  void Promise.resolve(onSelectDevice(device, isLinked))
                                    .then(didSwitch => {
                                      if (didSwitch === false) {
                                        setPendingComputerName(null);
                                        setSwitchingDeviceId(null);
                                        setSwitchingSectionSignature('');
                                        onTabChange('computers');
                                        return;
                                      }
                                      setSwitchingDeviceId(null);
                                      setSwitchingSectionSignature('');
                                    })
                                    .catch(error => {
                                      console.warn('[mobileWorkspacePicker] device switch failed', {
                                        deviceId: device.deviceId,
                                        message:
                                          error instanceof Error ? error.message : String(error),
                                      });
                                      setPendingComputerName(null);
                                      setSwitchingDeviceId(null);
                                      setSwitchingSectionSignature('');
                                    });
                                }}
                                activeOpacity={0.88}
                              >
                                <View
                                  style={[
                                    styles.chatLandingPickerOptionBadge,
                                    isSelected && styles.chatLandingPickerOptionBadgeActive,
                                  ]}
                                >
                                  {renderDevicePlatformIcon(
                                    device.platform,
                                    isDeviceOffline(device)
                                      ? '#94a3b8'
                                      : isSelected
                                        ? '#e0f2fe'
                                        : '#7dd3fc'
                                  )}
                                </View>
                                <View style={styles.chatLandingPickerOptionText}>
                                  <Text
                                    style={styles.chatLandingPickerOptionTitle}
                                    numberOfLines={1}
                                  >
                                    {deviceLabel}
                                  </Text>
                                  {specsLine ? (
                                    <Text style={styles.devicePickerItemMeta} numberOfLines={1}>
                                      {specsLine}
                                    </Text>
                                  ) : null}
                                  {hardwareLine ? (
                                    <Text style={styles.devicePickerItemMeta} numberOfLines={1}>
                                      {hardwareLine}
                                    </Text>
                                  ) : null}
                                  <Text style={styles.devicePickerItemSubtitle} numberOfLines={1}>
                                    {toDeviceStatusLine(device, isLinked)}
                                  </Text>
                                </View>
                                {device.deviceId === switchingDeviceId ? (
                                  <ActivityIndicator size="small" color="#38bdf8" />
                                ) : isSelected ? (
                                  <Check size={16} color="#38bdf8" strokeWidth={2.2} />
                                ) : null}
                              </TouchableOpacity>
                            );
                          })}
                        </View>
                      </View>
                    ))
                  )
                ) : null}
              </ScrollView>
            </View>
          </TouchableWithoutFeedback>
        </View>
      </TouchableWithoutFeedback>
    </MobileAppModal>
  );
}

export function StopAllConfirmDialog({
  visible,
  styles,
  title,
  message,
  cancelLabel,
  confirmLabel,
  busy,
  onClose,
  onConfirm,
}: {
  visible: boolean;
  styles: Record<string, any>;
  title: string;
  message: string;
  cancelLabel: string;
  confirmLabel: string;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <MobileAppModal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={() => !busy && onClose()}
    >
      <TouchableWithoutFeedback onPress={() => !busy && onClose()}>
        <View style={styles.modalOverlay}>
          <TouchableWithoutFeedback>
            <View style={styles.confirmDialog}>
              <Text style={styles.confirmDialogTitle}>{title}</Text>
              <Text style={styles.confirmDialogMessage}>{message}</Text>
              <View style={styles.confirmDialogActions}>
                <TouchableOpacity
                  style={styles.confirmDialogCancelButton}
                  onPress={onClose}
                  disabled={busy}
                >
                  <Text style={styles.confirmDialogCancelText}>{cancelLabel}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.confirmDialogConfirmButton,
                    busy && styles.confirmDialogButtonDisabled,
                  ]}
                  onPress={onConfirm}
                  disabled={busy}
                >
                  {busy ? (
                    <ActivityIndicator size="small" color="#fff" />
                  ) : (
                    <Text style={styles.confirmDialogConfirmText}>{confirmLabel}</Text>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          </TouchableWithoutFeedback>
        </View>
      </TouchableWithoutFeedback>
    </MobileAppModal>
  );
}

export function ApprovalDialog({
  visible,
  styles,
  title,
  emptyLabel,
  hint,
  approvals,
  page,
  onClose,
  onSelectApproval,
  onPrevPage,
  onNextPage,
}: {
  visible: boolean;
  styles: Record<string, any>;
  title: string;
  emptyLabel: string;
  hint: string;
  approvals: ApprovalItem[];
  page: number;
  onClose: () => void;
  onSelectApproval: (item: ApprovalItem) => void;
  onPrevPage: () => void;
  onNextPage: () => void;
}) {
  const pageSize = 5;
  const totalPages = Math.max(1, Math.ceil(approvals.length / pageSize));
  const currentPage = Math.min(page, totalPages - 1);
  const pageStart = currentPage * pageSize;
  const pageApprovals = approvals.slice(pageStart, pageStart + pageSize);

  return (
    <MobileAppModal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <TouchableWithoutFeedback onPress={onClose}>
        <View style={styles.modalOverlay}>
          <TouchableWithoutFeedback>
            <View style={styles.approvalDialogContainer}>
              <View style={styles.approvalDialogHeader}>
                <Text style={styles.approvalDialogTitle}>{title}</Text>
                <TouchableOpacity style={styles.menuCloseButton} onPress={onClose}>
                  <X size={20} color="#94a3b8" strokeWidth={2.2} />
                </TouchableOpacity>
              </View>
              {approvals.length === 0 ? (
                <View style={styles.approvalEmptyState}>
                  <Text style={styles.approvalEmptyText}>{emptyLabel}</Text>
                </View>
              ) : (
                <>
                  <ScrollView
                    style={styles.approvalList}
                    contentContainerStyle={styles.approvalListContent}
                    showsVerticalScrollIndicator={false}
                  >
                    {pageApprovals.map(approval => (
                      <TouchableOpacity
                        key={approval.sessionId}
                        style={styles.approvalItem}
                        onPress={() => onSelectApproval(approval)}
                      >
                        <View style={styles.approvalItemIcon}>
                          <AlertTriangle size={16} color="#fbbf24" strokeWidth={2.2} />
                        </View>
                        <View style={styles.approvalItemContent}>
                          <Text style={styles.approvalItemTitle} numberOfLines={1}>
                            {approval.title}
                          </Text>
                          <Text style={styles.approvalItemSubtitle} numberOfLines={1}>
                            {approval.agentName}
                          </Text>
                        </View>
                        <ChevronRight size={18} color="#475569" strokeWidth={2.2} />
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                  {totalPages > 1 ? (
                    <View style={styles.approvalPagination}>
                      <Text style={styles.approvalPaginationLabel}>
                        Page {currentPage + 1} of {totalPages}
                      </Text>
                      <View style={styles.approvalPaginationControls}>
                        <TouchableOpacity
                          style={[
                            styles.approvalPaginationButton,
                            currentPage === 0 && styles.approvalPaginationButtonDisabled,
                          ]}
                          onPress={onPrevPage}
                          disabled={currentPage === 0}
                        >
                          <Text
                            style={[
                              styles.approvalPaginationButtonText,
                              currentPage === 0 && styles.approvalPaginationButtonTextDisabled,
                            ]}
                          >
                            Prev
                          </Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[
                            styles.approvalPaginationButton,
                            currentPage >= totalPages - 1 &&
                              styles.approvalPaginationButtonDisabled,
                          ]}
                          onPress={onNextPage}
                          disabled={currentPage >= totalPages - 1}
                        >
                          <Text
                            style={[
                              styles.approvalPaginationButtonText,
                              currentPage >= totalPages - 1 &&
                                styles.approvalPaginationButtonTextDisabled,
                            ]}
                          >
                            Next
                          </Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  ) : null}
                  <Text style={styles.approvalHint}>{hint}</Text>
                </>
              )}
            </View>
          </TouchableWithoutFeedback>
        </View>
      </TouchableWithoutFeedback>
    </MobileAppModal>
  );
}

export function MobileInfoModal({
  visible,
  styles,
  title,
  url,
  backLabel,
  renderLoading,
  onClose,
}: {
  visible: boolean;
  styles: Record<string, any>;
  title: string;
  url: string | null;
  backLabel: string;
  renderLoading: () => React.ReactElement;
  onClose: () => void;
}) {
  return (
    <MobileAppModal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.chatSafeArea}>
        <View style={styles.chatHeader}>
          <TouchableOpacity style={styles.chatBackButton} onPress={onClose}>
            <ChevronLeft size={20} color="#e2e8f0" strokeWidth={2.2} />
            <Text style={styles.chatBackLabel}>{backLabel}</Text>
          </TouchableOpacity>
          <Text style={styles.chatTitle} numberOfLines={1}>
            {title}
          </Text>
          <View style={styles.chatHeaderSpacer} />
        </View>
        {url ? (
          <WebView
            source={{ uri: url }}
            startInLoadingState
            renderLoading={renderLoading}
            style={styles.chatWebView}
            javaScriptEnabled
            domStorageEnabled
            allowsInlineMediaPlayback
            sharedCookiesEnabled
          />
        ) : (
          renderLoading()
        )}
      </SafeAreaView>
    </MobileAppModal>
  );
}
