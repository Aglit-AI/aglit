import { create } from 'zustand';

import { mobileAppStyles } from '../styles/mobileAppStyles';

export const useChatLandingPickerStateStore = create(set => ({
  showChatLandingAglitPicker: false,
  chatLandingPickerTab: 'computers',
  chatLandingAglitRefreshing: false,
  dialogData: {
    styles: mobileAppStyles,
    sections: [],
    selectedId: '',
    devices: [],
    remoteDevicesLoading: false,
    activeDeviceId: null,
    linkedDeviceIds: {},
    currentComputerName: null,
    refresh: async () => {},
    selectWorkspace: () => {},
    selectDevice: () => {},
    openComputerSetup: () => {},
  },
  setShowChatLandingAglitPicker: value => set({ showChatLandingAglitPicker: value }),
  setChatLandingPickerTab: value =>
    set(state => ({
      chatLandingPickerTab: typeof value === 'function' ? value(state.chatLandingPickerTab) : value,
    })),
  setChatLandingAglitRefreshing: value => set({ chatLandingAglitRefreshing: value }),
  setDialogData: value =>
    set(state => ({
      dialogData: { ...state.dialogData, ...value },
    })),
}));
