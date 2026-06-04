import { create } from 'zustand';

type ChatPageUpdater = number | ((current: number) => number);

export type ChatHistoryDrawerInputState = {
  closeNavDrawer: () => void;
  onOpenComputer: () => void;
  onOpenTerminal: () => void;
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
  activeRemoteWorkspaceId: string | null;
  activeRemoteDeviceShared: boolean;
  remoteControlsDisabled: boolean;
  fetchChatPreviewDataUrl: (value: string) => Promise<string | null>;
  resolveConversationPreviewFramePath: (conversation: any) => string | null;
  handleSelectMainSection: (section: 'chat' | 'dashboard') => void;
  handleSearchChange: (value: string) => void;
  clearSearch: () => void;
  previewDebug: (message: string, details?: Record<string, unknown>) => void;
  openConversationChat: (conversation: unknown) => Promise<void> | void;
  openTwoFactorDialogForDevice: (
    deviceId: string | null,
    options?: { allowAnyDevice?: boolean }
  ) => void;
};

type MobileChatHistoryStateStore = {
  chatPage: number;
  drawerInputState: Partial<ChatHistoryDrawerInputState> | null;
  setChatPage: (value: ChatPageUpdater) => void;
  setDrawerInputState: (value: Partial<ChatHistoryDrawerInputState>) => void;
  resetChatPage: () => void;
};

export const useMobileChatHistoryStateStore = create<MobileChatHistoryStateStore>(set => ({
  chatPage: 0,
  drawerInputState: null,
  setChatPage: value =>
    set(state => ({
      chatPage:
        typeof value === 'function'
          ? (value as (current: number) => number)(state.chatPage)
          : value,
    })),
  setDrawerInputState: value =>
    set(state => ({
      drawerInputState: {
        ...(state.drawerInputState ?? {}),
        ...value,
      },
    })),
  resetChatPage: () => set({ chatPage: 0 }),
}));
