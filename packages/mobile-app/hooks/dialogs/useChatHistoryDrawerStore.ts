import { useEffect } from 'react';

import type { ActiveSessionSnapshot } from '@aglit-ai/types';

import type { TypedTFunction } from '../../i18n';
import type { ConversationSummary, RecentConversationPreviewParts } from '../../types/mobileApp';
import { useMobileChatHistoryDrawerInputStore } from '../../stores/mobile-chat-history-drawer-input-store';

export type UseChatHistoryDrawerStoreProps = {
  drawer: {
    showNavDrawer: boolean;
    closeNavDrawer: () => void;
    windowWidth: number;
    isTablet: () => boolean;
    styles: unknown;
    selectedMainSection: 'chat' | 'dashboard';
    handleSelectMainSection: (section: 'chat' | 'dashboard') => void;
  };
  chatData: {
    chatsLoading: boolean;
    chatsError: string | null;
    chats: unknown[];
    totalChatCount: number;
    chatFetchLimit: number;
    chatFetchInFlightRef: { current: unknown };
    isLoadingMoreChats: boolean;
    chatPageSize: number;
    chatFetchStep: number;
    chatFetchLimitDefault: number;
    loadChats: (
      limit?: number,
      options?: { incremental?: boolean; reset?: boolean }
    ) => Promise<void>;
    logAppEvent: (
      eventName: string,
      params?: Record<string, string | number | boolean | null | undefined>
    ) => void;
    accessTokenVersion: number;
    remoteSessionCookieResetKey: number;
    activeRemoteDeviceId: string | null;
  };
  search: {
    t: TypedTFunction;
    handleSearchChange: (value: string) => void;
    clearSearch: () => void;
    activeSessions: Map<string, ActiveSessionSnapshot>;
    openConversationChat: (conversation: ConversationSummary) => Promise<void> | void;
    openTwoFactorDialogForDevice: (
      deviceId: string | null,
      options?: { allowAnyDevice?: boolean }
    ) => void;
    DEVICE_SETUP_REQUIRED: string;
    DESKTOP_UNREACHABLE: string;
    CONNECTION_LOST: string;
  };
  preview: {
    isRenderableRecentPreviewFramePath: (value?: string | null) => boolean;
    toMobileSessionPreviewUrl: (value?: string | null) => string | null;
    fetchChatPreviewDataUrl: (value: string) => Promise<string | null>;
    resolveConversationPreviewFramePath: (conversation?: ConversationSummary | null) => string | null;
    resolveConversationPreviewParts: (
      conversation?: ConversationSummary | null
    ) => RecentConversationPreviewParts;
    previewDebug: (message: string, details?: Record<string, unknown>) => void;
  };
  formatters: {
    stripPastedTags: (value: string) => string;
    firstNonEmptyString: (...values: unknown[]) => string | null;
    formatToolExecutionCount: (count: number) => string;
    resolveConversationToolExecutionCount: (conversation?: ConversationSummary | null) => number;
    formatRelativeTime: (value: string) => string;
  };
};

export type ChatHistoryDrawerInputState = {
  showNavDrawer: boolean;
  closeNavDrawer: () => void;
  windowWidth: number;
  isTablet: () => boolean;
  styles: unknown;
  chatsLoading: boolean;
  chatsError: string | null;
  chats: unknown[];
  totalChatCount: number;
  chatFetchLimit: number;
  chatFetchInFlightRef: { current: unknown };
  isLoadingMoreChats: boolean;
  chatPageSize: number;
  chatFetchStep: number;
  chatFetchLimitDefault: number;
  loadChats: (
    limit?: number,
    options?: { incremental?: boolean; reset?: boolean }
  ) => Promise<void>;
  logAppEvent: (
    eventName: string,
    params?: Record<string, string | number | boolean | null | undefined>
  ) => void;
  accessTokenVersion: number;
  remoteSessionCookieResetKey: number;
  activeRemoteDeviceId: string | null;
  isRenderableRecentPreviewFramePath: (value?: string | null) => boolean;
  toMobileSessionPreviewUrl: (value?: string | null) => string | null;
  fetchChatPreviewDataUrl: (value: string) => Promise<string | null>;
  selectedMainSection: 'chat' | 'dashboard';
  handleSelectMainSection: (section: 'chat' | 'dashboard') => void;
  t: TypedTFunction;
  handleSearchChange: (value: string) => void;
  clearSearch: () => void;
  activeSessions: Map<string, ActiveSessionSnapshot>;
  resolveConversationPreviewFramePath: (conversation?: ConversationSummary | null) => string | null;
  resolveConversationPreviewParts: (
    conversation?: ConversationSummary | null
  ) => RecentConversationPreviewParts;
  stripPastedTags: (value: string) => string;
  firstNonEmptyString: (...values: unknown[]) => string | null;
  formatToolExecutionCount: (count: number) => string;
  resolveConversationToolExecutionCount: (conversation?: ConversationSummary | null) => number;
  formatRelativeTime: (value: string) => string;
  previewDebug: (message: string, details?: Record<string, unknown>) => void;
  openConversationChat: (conversation: ConversationSummary) => Promise<void> | void;
  openTwoFactorDialogForDevice: (
    deviceId: string | null,
    options?: { allowAnyDevice?: boolean }
  ) => void;
  DEVICE_SETUP_REQUIRED: string;
  DESKTOP_UNREACHABLE: string;
  CONNECTION_LOST: string;
};

export function useChatHistoryDrawerStore(props: UseChatHistoryDrawerStoreProps): void {
  const { drawer, chatData, search, preview, formatters } = props;
  const setInputState = useMobileChatHistoryDrawerInputStore(state => state.setInputState);

  useEffect(() => {
    const nextState: ChatHistoryDrawerInputState = {
      showNavDrawer: drawer.showNavDrawer,
      closeNavDrawer: drawer.closeNavDrawer,
      windowWidth: drawer.windowWidth,
      isTablet: drawer.isTablet,
      styles: drawer.styles,
      chatsLoading: chatData.chatsLoading,
      chatsError: chatData.chatsError,
      chats: chatData.chats,
      totalChatCount: chatData.totalChatCount,
      chatFetchLimit: chatData.chatFetchLimit,
      chatFetchInFlightRef: chatData.chatFetchInFlightRef,
      isLoadingMoreChats: chatData.isLoadingMoreChats,
      chatPageSize: chatData.chatPageSize,
      chatFetchStep: chatData.chatFetchStep,
      chatFetchLimitDefault: chatData.chatFetchLimitDefault,
      loadChats: chatData.loadChats,
      logAppEvent: chatData.logAppEvent,
      accessTokenVersion: chatData.accessTokenVersion,
      remoteSessionCookieResetKey: chatData.remoteSessionCookieResetKey,
      activeRemoteDeviceId: chatData.activeRemoteDeviceId,
      isRenderableRecentPreviewFramePath: preview.isRenderableRecentPreviewFramePath,
      toMobileSessionPreviewUrl: preview.toMobileSessionPreviewUrl,
      fetchChatPreviewDataUrl: preview.fetchChatPreviewDataUrl,
      selectedMainSection: drawer.selectedMainSection,
      handleSelectMainSection: drawer.handleSelectMainSection,
      t: search.t,
      handleSearchChange: search.handleSearchChange,
      clearSearch: search.clearSearch,
      activeSessions: search.activeSessions,
      resolveConversationPreviewFramePath: preview.resolveConversationPreviewFramePath,
      resolveConversationPreviewParts: preview.resolveConversationPreviewParts,
      stripPastedTags: formatters.stripPastedTags,
      firstNonEmptyString: formatters.firstNonEmptyString,
      formatToolExecutionCount: formatters.formatToolExecutionCount,
      resolveConversationToolExecutionCount: formatters.resolveConversationToolExecutionCount,
      formatRelativeTime: formatters.formatRelativeTime,
      previewDebug: preview.previewDebug,
      openConversationChat: search.openConversationChat,
      openTwoFactorDialogForDevice: search.openTwoFactorDialogForDevice,
      DEVICE_SETUP_REQUIRED: search.DEVICE_SETUP_REQUIRED,
      DESKTOP_UNREACHABLE: search.DESKTOP_UNREACHABLE,
      CONNECTION_LOST: search.CONNECTION_LOST,
    };
    setInputState(nextState);
  }, [chatData, drawer, formatters, preview, search, setInputState]);
}
