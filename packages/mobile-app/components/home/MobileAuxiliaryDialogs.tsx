import {
  ActivityIndicator,
  Image,
  Modal,
  SafeAreaView,
  ScrollView,
  Text,
  TouchableOpacity,
  TouchableWithoutFeedback,
  View,
} from 'react-native';
import { WebView } from 'react-native-webview';

import { AlertTriangle, Check, ChevronLeft, ChevronRight, RefreshCw, X } from 'lucide-react-native';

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
  onClose,
  onRefresh,
  onSelect,
}: {
  visible: boolean;
  styles: Record<string, any>;
  refreshing: boolean;
  sections: PickerSection[];
  selectedId: string;
  onClose: () => void;
  onRefresh: () => void;
  onSelect: (id: string) => void;
}) {
  const getWorkspaceGlyph = (option: PickerSection['options'][number]): string => {
    if (option.kind === 'default') {
      return 'A';
    }
    const letters = option.title
      .split(/\s+/)
      .map(part => part.trim()[0] ?? '')
      .join('')
      .slice(0, 2)
      .toUpperCase();
    return letters || 'A';
  };

  if (!visible) {
    return null;
  }

  return (
    <Modal transparent animationType="fade" visible onRequestClose={onClose}>
      <TouchableWithoutFeedback onPress={onClose}>
        <View style={styles.chatLandingPickerOverlay}>
          <TouchableWithoutFeedback>
            <View style={styles.chatLandingPickerSheet}>
              <View style={styles.chatLandingPickerHeader}>
                <View style={styles.chatLandingPickerHeaderText}>
                  <Text style={styles.chatLandingPickerTitle}>Workspaces</Text>
                  <Text style={styles.chatLandingPickerSubtitle}>
                    Choose a workspace. Chat still opens with its primary assistant.
                  </Text>
                </View>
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
              </View>
              <ScrollView
                style={styles.chatLandingPickerList}
                contentContainerStyle={styles.chatLandingPickerListContent}
                showsVerticalScrollIndicator={false}
              >
                {sections.map(section => (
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
                                <Text style={styles.chatLandingPickerOptionBadgeText}>
                                  {getWorkspaceGlyph(option)}
                                </Text>
                              )}
                            </View>
                            <View style={styles.chatLandingPickerOptionText}>
                              <Text
                                style={styles.chatLandingPickerOptionSubtitle}
                                numberOfLines={1}
                              >
                                {option.subtitle}
                              </Text>
                              <Text style={styles.chatLandingPickerOptionTitle} numberOfLines={1}>
                                {option.title}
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
                ))}
              </ScrollView>
            </View>
          </TouchableWithoutFeedback>
        </View>
      </TouchableWithoutFeedback>
    </Modal>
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
    <Modal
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
    </Modal>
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
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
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
    </Modal>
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
    <Modal
      visible={visible}
      animationType="slide"
      onRequestClose={onClose}
      supportedOrientations={[
        'portrait',
        'portrait-upside-down',
        'landscape',
        'landscape-left',
        'landscape-right',
      ]}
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
    </Modal>
  );
}
