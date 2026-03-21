import { create } from 'zustand';

type ChatLandingPickerTab = 'workspaces' | 'computers';
type ChatLandingPickerTabUpdater =
  | ChatLandingPickerTab
  | ((current: ChatLandingPickerTab) => ChatLandingPickerTab);

type ChatLandingPickerState = {
  showChatLandingAglitPicker: boolean;
  chatLandingPickerTab: ChatLandingPickerTab;
  chatLandingAglitRefreshing: boolean;
  setShowChatLandingAglitPicker: (value: boolean) => void;
  setChatLandingPickerTab: (value: ChatLandingPickerTabUpdater) => void;
  setChatLandingAglitRefreshing: (value: boolean) => void;
};

export const useChatLandingPickerStateStore = create<ChatLandingPickerState>(set => ({
  showChatLandingAglitPicker: false,
  chatLandingPickerTab: 'workspaces',
  chatLandingAglitRefreshing: false,
  setShowChatLandingAglitPicker: value => set({ showChatLandingAglitPicker: value }),
  setChatLandingPickerTab: value =>
    set(state => ({
      chatLandingPickerTab:
        typeof value === 'function' ? value(state.chatLandingPickerTab) : value,
    })),
  setChatLandingAglitRefreshing: value => set({ chatLandingAglitRefreshing: value }),
}));
