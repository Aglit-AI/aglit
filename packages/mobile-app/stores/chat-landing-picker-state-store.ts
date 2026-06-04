import { create } from 'zustand';
import type { ImageSourcePropType } from 'react-native';

import type { RemoteDevicePickerEntry } from '../components/remote-access/RemoteDevicePickerModal';
import { mobileAppStyles } from '../styles/mobileAppStyles';

export type ChatLandingPickerTab = 'workspaces' | 'computers';
type ChatLandingPickerTabUpdater =
  | ChatLandingPickerTab
  | ((current: ChatLandingPickerTab) => ChatLandingPickerTab);

export type ChatLandingPickerSection = {
  key: string;
  label: string;
  options: Array<{
    id: string;
    title: string;
    subtitle: string;
    kind?: 'default' | 'reference';
    logoSource?: ImageSourcePropType | null;
  }>;
};

export type ChatLandingPickerDialogData = {
  styles: typeof mobileAppStyles;
  sections: ChatLandingPickerSection[];
  selectedId: string;
  devices: RemoteDevicePickerEntry[];
  remoteDevicesLoading: boolean;
  activeDeviceId: string | null;
  linkedDeviceIds: Record<string, boolean>;
  currentComputerName: string | null;
  currentComputerNameLoading: boolean;
  workspacesLoading: boolean;
  refresh: () => Promise<void>;
  selectWorkspace: (id: string) => void;
  selectDevice: (device: RemoteDevicePickerEntry, isLinked: boolean) => void | Promise<boolean>;
  openComputerSetup: () => void;
};

type ChatLandingPickerState = {
  showChatLandingAglitPicker: boolean;
  chatLandingPickerTab: ChatLandingPickerTab;
  chatLandingAglitRefreshing: boolean;
  dialogData: ChatLandingPickerDialogData;
  setShowChatLandingAglitPicker: (value: boolean) => void;
  setChatLandingPickerTab: (value: ChatLandingPickerTabUpdater) => void;
  setChatLandingAglitRefreshing: (value: boolean) => void;
  setDialogData: (value: Partial<ChatLandingPickerDialogData>) => void;
};

export const useChatLandingPickerStateStore = create<ChatLandingPickerState>(set => ({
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
    currentComputerNameLoading: false,
    workspacesLoading: false,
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
