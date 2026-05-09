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

import { AlertTriangle, Check, ChevronLeft, ChevronRight, RefreshCw, X } from 'lucide-react-native';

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
};

const renderDevicePlatformIcon = (platform: PickerDevice['platform'], color: string) => {
  return <DevicePlatformBrandIcon platform={platform} size={17} color={color} />;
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
  onSelectDevice: (device: PickerDevice, isLinked: boolean) => void;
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
                                  {option.logoSource ? (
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
                      <Text style={styles.devicePickerEmptyText}>Loading devices…</Text>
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
                    <View style={styles.chatLandingPickerSectionOptions}>
                      {devices.map(device => {
                        const isSelected =
                          device.deviceId === switchingDeviceId ||
                          device.deviceId === activeDeviceId;
                        const isLinked = !!linkedDeviceIds[device.deviceId];
                        const deviceLabel = device.deviceName?.trim() || 'Computer';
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
                                onSelectDevice(device, isLinked);
                                return;
                              }
                              if (device.deviceId === activeDeviceId) {
                                onTabChange('workspaces');
                                return;
                              }
                              setPendingComputerName(deviceLabel);
                              setSwitchingDeviceId(device.deviceId);
                              setSwitchingSectionSignature(sectionSignature);
                              onSelectDevice(device, isLinked);
                              onTabChange('workspaces');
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
                                isSelected ? '#e0f2fe' : '#7dd3fc'
                              )}
                            </View>
                            <View style={styles.chatLandingPickerOptionText}>
                              <Text style={styles.chatLandingPickerOptionTitle} numberOfLines={1}>
                                {deviceLabel}
                              </Text>
                              <Text style={styles.devicePickerItemSubtitle} numberOfLines={1}>
                                {isLinked ? 'Connected' : 'Not connected yet'}
                              </Text>
                            </View>
                            {isSelected ? (
                              <Check size={16} color="#38bdf8" strokeWidth={2.2} />
                            ) : null}
                          </TouchableOpacity>
                        );
                      })}
                    </View>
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
    <MobileAppModal
      visible={visible}
      animationType="slide"
      onRequestClose={onClose}
    >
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
